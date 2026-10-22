import uuid from "../../platform/uuid";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";
import { logicalBytes } from "./database";
import { getActivityVersions } from "./versions";
import {
  getActivityGeneration,
  getCachedCollectionToken,
  isActivityCollectionEnabled,
  onActivityBoundary,
  queueActivity,
  requestActivity,
} from "./collection";
import type { IActivityContext } from "./collection";
import { probeDecision } from "./trace-contracts";
import type {
  IDecisionContext,
  IDecisionProbe,
  IDecisionReceipt,
  IInferenceTrace,
  ISelectionTrace,
  ITraceAttempt,
  ITraceBinding,
} from "./trace-contracts";
import type {
  IActivityFeatures,
  IActivityReceipt,
  ICollectionToken,
  ICandidateSnapshot,
  IDecisionOutcome,
  IDecisionRecord,
  IDiagnosticLog,
  IInferenceLink,
  IPresentationRecord,
  ProtectedReason,
} from "./contracts";

const MAX_OPENINGS = 64;
const MAX_CANDIDATES = 200;
const JOURNAL_KEY = "activityDecisionJournal";
const ACTIVATION_WINDOW = 8_000;
const ID = /^[a-z0-9_-]{1,128}$/i;
type Sender = chrome.runtime.MessageSender;
interface ITabIdentity {
  id: number;
  tabKey: string;
  pageKey: string | null;
  mruRank: number;
}
interface ISelectionState {
  trace: ISelectionTrace;
  apiResult: { success: boolean; alreadyCurrent: boolean } | null;
  observedAt: number | null;
  apiAt: number | null;
  apiLogId: string;
  activationLogId: string;
  actionSeen: boolean;
}
interface IEntry {
  attempt: ITraceAttempt;
  ownerTabId: number;
  documentId: string | null;
  generation: number;
  token: ICollectionToken | null;
  runtimeSessionId: string | null;
  session: { runtimeSessionId: string; workerRunId: string } | null;
  allowedIds: Set<number>;
  tabs: ITabIdentity[];
  contextFrozen: boolean;
  context: IDecisionContext | null;
  boundReceipt: boolean;
  selection: ISelectionState | null;
  terminal: boolean;
  lastUsedAt: number;
  timer?: ReturnType<typeof setTimeout>;
}
interface IJournalEntry {
  attempt: ITraceAttempt;
  ownerTabId: number;
  documentId: string | null;
  token: ICollectionToken;
  runtimeSessionId: string;
  tabs: ITabIdentity[];
  contextFrozen: boolean;
  selection: ISelectionState | null;
  terminal: boolean;
  lastUsedAt: number;
}
interface IDependencies {
  queue: typeof queueActivity;
  request: typeof requestActivity;
  generation: () => number;
  token: () => ICollectionToken | null;
  enabled: () => boolean;
  extensionId: () => string;
  now: () => number;
  versions: typeof getActivityVersions;
  probe: (tabId: number, documentId: string | null) => Promise<IDecisionProbe>;
  getJournal: () => Promise<unknown>;
  setJournal: (entries: IJournalEntry[]) => Promise<void>;
}

/** The recorder observes actions. It never performs or retries browser actions. */
export class DecisionRecorder {
  private entries = new Map<string, IEntry>();
  private pendingContexts = new Map<
    string,
    { sender: Sender; context: IDecisionContext }
  >();
  private pendingInferences = new Map<
    string,
    {
      trace: IInferenceTrace;
      status: IInferenceLink["status"];
      reason: IInferenceLink["reason"];
    }[]
  >();
  private dependencies: IDependencies;

  constructor(dependencies: Partial<IDependencies> = {}) {
    this.dependencies = {
      queue: queueActivity,
      request: requestActivity,
      generation: getActivityGeneration,
      token: getCachedCollectionToken,
      enabled: isActivityCollectionEnabled,
      extensionId: () => chrome.runtime.id,
      now: Date.now,
      versions: getActivityVersions,
      probe: (tabId, documentId) =>
        sendTabMessageAndGetResponse<IDecisionProbe>(
          tabId,
          probeDecision(),
          { frameId: 0, ...(documentId ? { documentId } : {}) },
          400
        ),
      getJournal: async () =>
        (await chrome.storage.session.get(JOURNAL_KEY))[JOURNAL_KEY],
      setJournal: async (entries) => {
        await chrome.storage.session.set({
          [JOURNAL_KEY]: { recordVersion: 1, entries },
        });
      },
      ...dependencies,
    };
  }

  beginDecision(
    attempt: ITraceAttempt,
    sender: Sender
  ): Promise<ITraceBinding | null> {
    try {
      if (
        !this.dependencies.enabled() ||
        !this.validSender(sender) ||
        !validAttempt(attempt)
      )
        return Promise.resolve(null);
      this.prune();
      let entry = this.entries.get(attempt.decisionId);
      if (entry) {
        if (!this.owns(entry, sender, attempt.producerId))
          return Promise.resolve(null);
        return this.dependencies
          .request(async (ctx) =>
            this.isCurrent(entry!, ctx) && entry!.token
              ? { ...entry!.token, decisionId: entry!.attempt.decisionId }
              : null
          )
          .then((value) => value || null);
      }
      const superseded = [...this.entries.values()].filter(
        (item) =>
          !item.selection &&
          !item.terminal &&
          item.ownerTabId === sender.tab!.id &&
          item.documentId === (sender.documentId || null)
      );
      for (const previous of superseded) {
        previous.terminal = true;
        previous.context = null;
      }
      if (superseded.length)
        this.dependencies.queue(async (ctx) => {
          const ids = superseded
            .filter((item) => this.isCurrent(item, ctx))
            .map((item) => item.attempt.decisionId);
          if (ids.length)
            await ctx.services.repository.interruptPending(ctx.control, {
              decisionIds: ids,
              reason: "opening_superseded",
            });
        });
      this.prune();
      if (this.entries.size >= MAX_OPENINGS) return Promise.resolve(null);
      entry = {
        attempt: cleanAttempt(attempt),
        ownerTabId: sender.tab!.id!,
        documentId: sender.documentId || null,
        generation: this.dependencies.generation(),
        token: null,
        runtimeSessionId: null,
        session: null,
        allowedIds: new Set(),
        tabs: [],
        contextFrozen: false,
        context: null,
        boundReceipt: false,
        selection: null,
        terminal: false,
        lastUsedAt: this.dependencies.now(),
      };
      // Ownership is reserved before the collection queue or any storage wait.
      this.entries.set(attempt.decisionId, entry);
      const orphan = this.pendingContexts.get(attempt.decisionId);
      if (orphan && this.owns(entry, orphan.sender, attempt.producerId)) {
        entry.context = orphan.context;
        this.setAllowed(entry, orphan.context);
        this.pendingContexts.delete(attempt.decisionId);
      }
      const reserved = entry;
      const earlierInferences =
        this.pendingInferences.get(attempt.decisionId) || [];
      this.pendingInferences.delete(attempt.decisionId);
      return this.dependencies
        .request(async (ctx) => {
          if (!this.isCurrent(reserved, ctx)) return null;
          reserved.token = tokenOf(ctx);
          reserved.session = { ...ctx.session };
          reserved.runtimeSessionId = ctx.session.runtimeSessionId;
          const ownerTabKey = await ctx.services.runtime.getTabKey(
            reserved.ownerTabId,
            ctx.control
          );
          if (!ownerTabKey || !this.isCurrent(reserved, ctx)) return null;
          const record = this.attemptRecord(reserved, ctx, ownerTabKey);
          await ctx.services.repository.write(
            ctx.control,
            {
              decisions: [record],
              logs: [
                this.log(
                  reserved,
                  ctx,
                  reserved.attempt.eventId,
                  "presentation",
                  "decision_attempted",
                  reserved.attempt.occurredAt
                ),
              ],
            },
            this.receipt(reserved, ctx, reserved.attempt)
          );
          for (const inference of earlierInferences)
            await this.inferenceLink(
              reserved,
              ctx,
              inference.trace,
              inference.status,
              inference.reason,
              null
            );
          if (reserved.context) await this.freezeContext(reserved, ctx);
          await this.saveJournal();
          return { ...tokenOf(ctx), decisionId: reserved.attempt.decisionId };
        })
        .then((value) => {
          if (
            !value &&
            this.entries.get(reserved.attempt.decisionId) === reserved
          )
            this.entries.delete(reserved.attempt.decisionId);
          return value || null;
        })
        .catch(() => {
          this.entries.delete(reserved.attempt.decisionId);
          return null;
        });
    } catch {
      return Promise.resolve(null);
    }
  }

  captureDecisionContext(
    decisionId: string,
    sender: Sender,
    snapshot: IDecisionContext
  ): void {
    try {
      if (
        !this.dependencies.enabled() ||
        !this.validSender(sender) ||
        !validId(decisionId)
      )
        return;
      const frozen = freezeContextInput(snapshot);
      const entry = this.entries.get(decisionId);
      if (!entry) {
        if (this.pendingContexts.size >= MAX_OPENINGS)
          this.pendingContexts.delete(
            this.pendingContexts.keys().next().value!
          );
        this.pendingContexts.set(decisionId, {
          sender: senderIdentity(sender),
          context: frozen,
        });
        return;
      }
      if (
        !this.owns(entry, sender, entry.attempt.producerId) ||
        entry.contextFrozen ||
        entry.terminal
      )
        return;
      entry.context = frozen;
      this.setAllowed(entry, frozen);
      this.dependencies.queue(async (ctx) => {
        if (this.isCurrent(entry, ctx)) {
          await this.freezeContext(entry, ctx);
          await this.saveJournal();
        }
      });
    } catch {
      /* Telemetry must never break GET_MODEL. */
    }
  }

  receiveDecisionEvent(
    receipt: IDecisionReceipt,
    sender: Sender
  ): Promise<boolean> {
    try {
      if (!validEnvelope(receipt) || !receipt.token)
        return Promise.resolve(false);
      const entry = this.entries.get(receipt.decisionId);
      if (
        !entry ||
        !this.owns(entry, sender, receipt.producerId) ||
        !sameToken(entry.token, receipt.token)
      )
        return Promise.resolve(false);
      const frozen = clone(receipt);
      entry.boundReceipt = true;
      return this.dependencies
        .request(async (ctx) => {
          if (
            !this.isCurrent(entry, ctx) ||
            !sameToken(ctx.control, frozen.token)
          )
            return false;
          if (frozen.kind === "selection") {
            if (
              !validSelection(frozen) ||
              !entry.allowedIds.has(frozen.targetTabId)
            )
              return false;
            if (
              entry.selection &&
              (entry.selection.trace.actionId !== frozen.actionId ||
                entry.selection.trace.targetTabId !== frozen.targetTabId)
            )
              return false;
            if (!entry.selection)
              entry.selection = this.selectionState(frozen, false);
            await this.persistSelection(entry, ctx);
          } else if (frozen.kind === "presentation")
            await this.presentation(entry, ctx, frozen);
          else if (frozen.kind === "lock") await this.lock(entry, ctx, frozen);
          else if (frozen.kind === "ranking_not_applied")
            await this.inferenceLink(
              entry,
              ctx,
              frozen.rankingTrace,
              "not_applied",
              frozen.reason,
              frozen.displayRevision,
              frozen
            );
          else if (frozen.kind === "ended") await this.end(entry, ctx, frozen);
          else if (frozen.kind === "action") {
            if (
              !["grouping", "undo_grouping"].includes(frozen.action) ||
              typeof frozen.succeeded !== "boolean"
            )
              return false;
            await ctx.services.repository.write(
              ctx.control,
              {
                logs: [
                  this.log(
                    entry,
                    ctx,
                    frozen.eventId,
                    "presentation",
                    frozen.succeeded ? "action_completed" : "action_failed",
                    frozen.occurredAt
                  ),
                ],
              },
              this.receipt(entry, ctx, frozen)
            );
          } else return false;
          entry.lastUsedAt = this.dependencies.now();
          await this.saveJournal();
          return true;
        })
        .then(Boolean)
        .catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  armDecisionSelection(
    trace: ISelectionTrace,
    sender: Sender,
    targetTabId: number
  ): { actionId: string; execute: boolean } | null {
    try {
      if (!validSelection(trace) || trace.targetTabId !== targetTabId)
        return null;
      const entry = this.entries.get(trace.decisionId);
      if (
        !entry ||
        !this.owns(entry, sender, trace.producerId) ||
        entry.generation !== this.dependencies.generation() ||
        !entry.allowedIds.has(targetTabId)
      )
        return null;
      const current = this.dependencies.token();
      if (
        trace.token
          ? !sameToken(current, trace.token) ||
            !sameToken(entry.token, trace.token)
          : entry.boundReceipt ||
            (entry.token && !sameToken(current, entry.token))
      )
        return null;
      if (entry.selection) {
        if (
          entry.selection.trace.actionId !== trace.actionId ||
          entry.selection.trace.targetTabId !== targetTabId
        )
          return null;
        const execute = !entry.selection.actionSeen;
        entry.selection.actionSeen = true;
        entry.lastUsedAt = this.dependencies.now();
        return { actionId: trace.actionId, execute };
      }
      if (entry.terminal) return null;
      entry.selection = this.selectionState(trace, true);
      entry.lastUsedAt = this.dependencies.now();
      this.dependencies.queue(async (ctx) => {
        if (this.isCurrent(entry, ctx)) {
          await this.persistSelection(entry, ctx);
          await this.saveJournal();
        }
      });
      return { actionId: trace.actionId, execute: true };
    } catch {
      return null;
    }
  }

  completeDecisionSelection(
    actionId: string,
    result: { success: boolean; alreadyCurrent: boolean }
  ): void {
    try {
      const entry = [...this.entries.values()].find(
        (item) => item.selection?.trace.actionId === actionId
      );
      if (!entry?.selection || entry.selection.apiResult) return;
      entry.selection.apiResult = {
        success: result.success === true,
        alreadyCurrent: result.alreadyCurrent === true,
      };
      entry.selection.apiAt = this.dependencies.now();
      this.dependencies.queue(async (ctx) => {
        if (this.isCurrent(entry, ctx)) {
          await this.persistSelection(entry, ctx);
          await this.saveJournal();
        }
      });
      if (
        result.success &&
        !result.alreadyCurrent &&
        entry.selection.observedAt === null
      ) {
        entry.timer = setTimeout(() => {
          this.dependencies.queue(async (ctx) => {
            if (
              !this.isCurrent(entry, ctx) ||
              !entry.selection ||
              entry.selection.observedAt !== null
            )
              return;
            await ctx.services.repository.interruptPending(ctx.control, {
              decisionIds: [entry.attempt.decisionId],
              reason: "activation_unknown",
            });
            entry.terminal = true;
            await this.saveJournal();
          });
        }, ACTIVATION_WINDOW);
      }
    } catch {
      /* Browser actions have already completed. */
    }
  }

  observeDecisionActivation(
    tabId: number,
    occurredAt: number
  ): { decisionId: string; actionId: string } | null {
    try {
      const entry = [...this.entries.values()]
        .reverse()
        .find(
          (item) =>
            item.selection?.actionSeen &&
            item.selection.trace.targetTabId === tabId &&
            item.selection.observedAt === null &&
            item.selection.apiResult?.success !== false &&
            item.generation === this.dependencies.generation() &&
            this.dependencies.now() - item.lastUsedAt <= ACTIVATION_WINDOW
        );
      if (!entry?.selection) return null;
      entry.selection.observedAt = occurredAt;
      if (entry.timer) clearTimeout(entry.timer);
      this.dependencies.queue(async (ctx) => {
        if (this.isCurrent(entry, ctx)) {
          await this.persistSelection(entry, ctx);
          await this.saveJournal();
        }
      });
      return {
        decisionId: entry.attempt.decisionId,
        actionId: entry.selection.trace.actionId,
      };
    } catch {
      return null;
    }
  }

  recordDecisionInference(
    decisionId: string,
    trace: IInferenceTrace,
    status: IInferenceLink["status"],
    reason: IInferenceLink["reason"] = null
  ): void {
    try {
      const entry = this.entries.get(decisionId);
      if (
        !this.dependencies.enabled() ||
        !validId(decisionId) ||
        !validInference(trace)
      )
        return;
      const frozen = {
        inferenceId: trace.inferenceId,
        source: trace.source,
        cacheAgeMs: trace.cacheAgeMs,
      };
      if (!entry) {
        if (this.pendingInferences.size >= MAX_OPENINGS)
          this.pendingInferences.delete(
            this.pendingInferences.keys().next().value!
          );
        this.pendingInferences.set(
          decisionId,
          [
            ...(this.pendingInferences.get(decisionId) || []),
            { trace: frozen, status, reason },
          ].slice(-8)
        );
        return;
      }
      this.dependencies.queue(async (ctx) => {
        if (this.isCurrent(entry, ctx))
          await this.inferenceLink(entry, ctx, frozen, status, reason, null);
      });
    } catch {}
  }

  interruptDecisionOwner(tabId: number): void {
    try {
      const entries = [...this.entries.values()].filter(
        (entry) =>
          entry.ownerTabId === tabId && !entry.selection && !entry.terminal
      );
      for (const entry of entries) {
        entry.terminal = true;
        entry.context = null;
        if (entry.timer) clearTimeout(entry.timer);
      }
      if (!entries.length) return;
      this.dependencies.queue(async (ctx) => {
        const ids = entries
          .filter((entry) => this.isCurrent(entry, ctx))
          .map((entry) => entry.attempt.decisionId);
        if (ids.length)
          await ctx.services.repository.interruptPending(ctx.control, {
            decisionIds: ids,
            reason: "owner_unavailable",
          });
        await this.saveJournal();
      });
    } catch {}
  }

  async recoverDecisionRecords(ctx: IActivityContext): Promise<void> {
    let journal: IJournalEntry[] = [];
    try {
      const stored = await this.dependencies.getJournal();
      if (
        stored &&
        typeof stored === "object" &&
        (stored as { recordVersion?: number }).recordVersion === 1
      ) {
        const entries = (stored as { entries?: unknown }).entries;
        if (Array.isArray(entries))
          journal = entries
            .slice(-MAX_OPENINGS)
            .filter(validJournalEntry)
            .map(cleanJournalEntry);
      }
    } catch {
      /* Missing continuity is an interruption, not a cancellation. */
    }
    let after: string | undefined;
    do {
      const page = await ctx.services.repository.getPendingPage({
        decisionAfter: after,
        limit: MAX_OPENINGS,
      });
      for (let offset = 0; offset < page.decisions.length; offset += 4) {
        await Promise.all(
          page.decisions.slice(offset, offset + 4).map(async (decision) => {
            const saved = journal.find(
              (entry) => entry.attempt.decisionId === decision.decisionId
            );
            if (
              !saved ||
              saved.runtimeSessionId !== ctx.session.runtimeSessionId ||
              !sameToken(saved.token, ctx.control)
            ) {
              await ctx.services.repository.interruptPending(ctx.control, {
                decisionIds: [decision.decisionId],
                reason: "runtime_replaced",
              });
              return;
            }
            let probe: IDecisionProbe | undefined;
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                probe = await this.dependencies.probe(
                  saved.ownerTabId,
                  saved.documentId
                );
                break;
              } catch {}
            }
            if (
              !probe ||
              !probe.isOpen ||
              probe.decisionId !== decision.decisionId ||
              probe.producerId !== saved.attempt.producerId ||
              !sameToken(probe.token, ctx.control)
            ) {
              await ctx.services.repository.interruptPending(ctx.control, {
                decisionIds: [decision.decisionId],
                reason: "owner_unavailable",
              });
              return;
            }
            if (this.entries.size >= MAX_OPENINGS) return;
            this.entries.set(decision.decisionId, {
              ...clone(saved),
              documentId: saved.documentId,
              generation: ctx.generation,
              token: tokenOf(ctx),
              runtimeSessionId: ctx.session.runtimeSessionId,
              session: { ...ctx.session },
              allowedIds: new Set(saved.tabs.map((tab) => tab.id)),
              tabs: clone(saved.tabs),
              context: null,
              boundReceipt: true,
              contextFrozen: saved.contextFrozen,
              terminal: false,
            });
          })
        );
      }
      after = page.nextDecision || undefined;
    } while (after);
    await this.saveJournal();
  }

  async interruptDecisionRecords(ctx: IActivityContext): Promise<void> {
    for (const entry of this.entries.values()) {
      entry.terminal = true;
      if (entry.timer) clearTimeout(entry.timer);
    }
    let after: string | undefined;
    do {
      const page = await ctx.services.repository.getPendingPage({
        decisionAfter: after,
        limit: MAX_OPENINGS,
      });
      if (page.decisions.length)
        await ctx.services.repository.interruptPending(ctx.control, {
          decisionIds: page.decisions.map((decision) => decision.decisionId),
          reason: "paused",
        });
      after = page.nextDecision || undefined;
    } while (after);
    this.pendingContexts.clear();
    this.pendingInferences.clear();
    this.entries.clear();
    await this.saveJournal();
  }

  private attemptRecord(
    entry: IEntry,
    ctx: IActivityContext,
    ownerTabKey: string
  ): IDecisionRecord {
    return {
      ...recordBase(ctx, this.dependencies.now()),
      decisionId: entry.attempt.decisionId,
      runtimeSessionId: ctx.session.runtimeSessionId,
      ownerTabKey,
      ownerDocumentId: entry.documentId,
      trigger: entry.attempt.trigger,
      attemptedAt: entry.attempt.occurredAt,
      firstRenderedAt: null,
      endedAt: null,
      state: "attempted",
      scope: { allWindows: true, windowId: null },
      currentTabKey: null,
      previousTabKey: null,
      pinnedTabKeys: [],
      contextSnapshot: {
        current: null,
        recentVisits: [],
        localTime: {
          hour: new Date(entry.attempt.occurredAt).getHours(),
          weekday: new Date(entry.attempt.occurredAt).getDay(),
        },
        mruTabKeys: [],
      },
      candidates: [],
      candidateCount: 0,
      snapshotTruncated: false,
      asOfObservationSeq: ctx.control.observationSeq,
      versions: this.dependencies.versions(),
      inferenceLinks: [],
      inferenceIds: [],
      finalDisplayRevision: null,
      completeness: "partial",
      missingReasons: [
        "context_pending",
        "presentation",
        "terminal",
        ...(!entry.documentId ? ["document_identity_degraded"] : []),
      ],
    };
  }

  private async freezeContext(
    entry: IEntry,
    ctx: IActivityContext
  ): Promise<void> {
    if (entry.contextFrozen || !entry.context) return;
    const snapshot = entry.context;
    entry.context = null;
    const ordered = uniqueTabs([
      ...snapshot.input.visibleTabs,
      ...(snapshot.plan?.candidates || []),
      ...snapshot.input.recentTabs,
    ]).slice(0, MAX_CANDIDATES);
    const modelCandidates = asObject(snapshot.plan?.state)?.candidates;
    const modelFeatures = Array.isArray(modelCandidates) ? modelCandidates : [];
    const candidates: ICandidateSnapshot[] = [];
    entry.tabs = [];
    for (const tab of ordered) {
      const tabKey = await ctx.services.runtime.getTabKey(tab.id, ctx.control);
      if (!tabKey) continue;
      const page = await ctx.services.identity.identify(tab, ctx.control);
      const mruRank = snapshot.input.recentTabs.findIndex(
        (item) => item.id === tab.id
      );
      const criterionId =
        snapshot.plan &&
        Object.prototype.hasOwnProperty.call(
          snapshot.plan.criteria,
          `tab_${tab.id}`
        )
          ? `tab_${tab.id}`
          : null;
      const features = modelFeatures.find(
        (item) => asObject(item)?.id === criterionId
      );
      candidates.push({
        tabKey,
        pageKey: page?.pageKey || null,
        title: page?.title || null,
        domain: page?.domain || null,
        mruRank: Math.max(0, mruRank),
        protectedReasons: reasonsFor(tab.id, snapshot),
        eligibleForPrediction: !!page && tab.id !== snapshot.input.activeTabId,
        eligibilityReason:
          page && tab.id !== snapshot.input.activeTabId
            ? "eligible"
            : "excluded",
        includedInModel: criterionId !== null,
        criterionId,
        features: featureSnapshot(features),
      });
      entry.tabs.push({
        id: tab.id,
        tabKey,
        pageKey: page?.pageKey || null,
        mruRank: Math.max(0, mruRank),
      });
    }
    const byId = (id: number | undefined) =>
      entry.tabs.find((tab) => tab.id === id)?.tabKey || null;
    const current = candidates.find(
      (candidate) => candidate.tabKey === byId(snapshot.input.activeTabId)
    );
    const freshControl = await ctx.services.repository.getControl();
    const header = await ctx.services.repository.get(
      "decisions",
      entry.attempt.decisionId
    );
    const links = header?.inferenceLinks.slice() || [];
    if (
      snapshot.rankingTrace.inferenceId &&
      !links.some(
        (link) => link.inferenceId === snapshot.rankingTrace.inferenceId
      )
    )
      links.push(inferenceLink(snapshot.rankingTrace, "delivered", null, null));
    const reasons = [
      "presentation",
      "terminal",
      "legacy_feature_lineage_unavailable",
      ...(!entry.documentId ? ["document_identity_degraded"] : []),
    ];
    if (freshControl.observationSeq !== ctx.control.observationSeq)
      reasons.push("observation_lineage_changed");
    const patch = {
      scope: { allWindows: snapshot.allWindows, windowId: snapshot.windowId },
      currentTabKey: byId(snapshot.input.activeTabId),
      previousTabKey: byId(snapshot.input.previousTabId),
      pinnedTabKeys: snapshot.input.pinnedTabIds
        .map(byId)
        .filter((key): key is string => key !== null),
      contextSnapshot: {
        current: current ? pageSnapshot(current) : null,
        recentVisits: candidates
          .filter((candidate) => candidate.pageKey)
          .slice()
          .sort((a, b) => a.mruRank - b.mruRank)
          .slice(0, 6)
          .map(pageSnapshot),
        localTime: {
          hour: new Date(entry.attempt.occurredAt).getHours(),
          weekday: new Date(entry.attempt.occurredAt).getDay(),
        },
        mruTabKeys: candidates
          .slice()
          .sort((a, b) => a.mruRank - b.mruRank)
          .map((candidate) => candidate.tabKey),
      },
      candidates,
      candidateCount: snapshot.input.recentTabs.length,
      snapshotTruncated: snapshot.input.recentTabs.length > candidates.length,
      asOfObservationSeq: freshControl.observationSeq,
      versions: this.dependencies.versions(),
      inferenceLinks: links.slice(-8),
      completeness: "partial" as const,
      missingReasons: reasons,
    };
    while (logicalBytes(patch) > 116_000 && patch.candidates.length) {
      patch.candidates.pop();
      patch.contextSnapshot.mruTabKeys.pop();
      patch.snapshotTruncated = true;
    }
    if (patch.snapshotTruncated)
      patch.missingReasons.push("snapshot_truncated");
    if (links.length > 8)
      patch.missingReasons.push("inference_links_truncated");
    const saved = await ctx.services.repository.freezeDecisionContext(
      ctx.control,
      entry.attempt.decisionId,
      patch
    );
    if (saved) entry.contextFrozen = true;
  }

  private async presentation(
    entry: IEntry,
    ctx: IActivityContext,
    receipt: Extract<IDecisionReceipt, { kind: "presentation" }>
  ): Promise<void> {
    if (!validPresentation(receipt, entry))
      throw new Error("invalid_presentation");
    const identities = receipt.orderedTabIds.map(
      (id) => entry.tabs.find((tab) => tab.id === id)!
    );
    const record: IPresentationRecord = {
      ...recordBase(ctx, this.dependencies.now()),
      decisionId: entry.attempt.decisionId,
      displayRevision: receipt.displayRevision,
      reason: receipt.reason,
      renderedAt: receipt.occurredAt,
      receivedAt: this.dependencies.now(),
      elapsedMs: receipt.elapsedMs,
      orderedTabKeys: identities.map((tab) => tab.tabKey),
      selectedTabKey:
        entry.tabs.find((tab) => tab.id === receipt.selectedTabId)?.tabKey ||
        null,
      selectedIndex:
        receipt.selectedTabId === null
          ? null
          : receipt.orderedTabIds.indexOf(receipt.selectedTabId),
      protectedReasonsByTab: Object.fromEntries(
        identities.map((tab) => [
          tab.tabKey,
          receipt.protectedReasonsByTab[String(tab.id)] || [],
        ])
      ),
      inferenceId: receipt.rankingTrace.inferenceId,
      rankingSource: receipt.rankingTrace.source,
      cacheAgeMs: receipt.rankingTrace.cacheAgeMs,
      displayProbabilities: Object.fromEntries(
        identities
          .filter(
            (tab) =>
              typeof receipt.displayProbabilities[String(tab.id)] === "number"
          )
          .map((tab) => [
            tab.tabKey,
            receipt.displayProbabilities[String(tab.id)],
          ])
      ),
      lockedAt: null,
      lockReason: null,
      renderedCount: receipt.renderedCount,
      listTruncated: receipt.listTruncated,
      visibilityScope: "rendered_list",
    };
    await ctx.services.repository.write(
      ctx.control,
      {
        presentations: [record],
        logs: [
          this.log(
            entry,
            ctx,
            receipt.eventId,
            "presentation",
            receipt.reason === "ranking_applied"
              ? "ranking_applied"
              : "presentation_rendered",
            receipt.occurredAt,
            receipt.displayRevision,
            receipt.rankingTrace.inferenceId
          ),
        ],
      },
      this.receipt(entry, ctx, receipt)
    );
    const decision = await ctx.services.repository.get(
      "decisions",
      entry.attempt.decisionId
    );
    if (!decision) return;
    await ctx.services.repository.updateDecision(
      ctx.control,
      decision.decisionId,
      {
        ...(decision.state === "attempted" ? { state: "open" as const } : {}),
        firstRenderedAt: decision.firstRenderedAt ?? receipt.occurredAt,
        finalDisplayRevision: Math.max(
          decision.finalDisplayRevision ?? -1,
          receipt.displayRevision
        ),
        missingReasons: decision.missingReasons.filter(
          (reason) => reason !== "presentation"
        ),
      }
    );
    if (receipt.rankingTrace.inferenceId)
      await this.inferenceLink(
        entry,
        ctx,
        receipt.rankingTrace,
        "applied",
        null,
        receipt.displayRevision
      );
  }

  private async lock(
    entry: IEntry,
    ctx: IActivityContext,
    receipt: Extract<IDecisionReceipt, { kind: "lock" }>
  ): Promise<void> {
    if (
      !["keyboard", "pointer", "scroll"].includes(receipt.reason) ||
      !revision(receipt.displayRevision)
    )
      throw new Error("invalid_lock");
    await ctx.services.repository.lockPresentation(
      ctx.control,
      [entry.attempt.decisionId, receipt.displayRevision],
      receipt.occurredAt,
      receipt.reason,
      this.receipt(entry, ctx, receipt)
    );
  }

  private async inferenceLink(
    entry: IEntry,
    ctx: IActivityContext,
    trace: IInferenceTrace,
    status: IInferenceLink["status"],
    reason: IInferenceLink["reason"],
    displayRevision: number | null,
    receipt?: IDecisionReceipt
  ): Promise<void> {
    if (!validInference(trace) || !trace.inferenceId) return;
    const decision = await ctx.services.repository.get(
      "decisions",
      entry.attempt.decisionId
    );
    if (!decision) return;
    const existing = decision.inferenceLinks.find(
      (link) => link.inferenceId === trace.inferenceId
    );
    if (
      (existing?.status === "delivered" ||
        existing?.status === "not_applied") &&
      status === "requested"
    )
      return;
    if (existing?.status === "applied" && status !== "applied") {
      if (status === "not_applied")
        await ctx.services.repository.write(
          ctx.control,
          {
            logs: [
              this.log(
                entry,
                ctx,
                receipt?.eventId || uuid(),
                "prediction",
                "ranking_not_applied",
                receipt?.occurredAt || this.dependencies.now(),
                displayRevision,
                trace.inferenceId,
                reason
              ),
            ],
          },
          receipt ? this.receipt(entry, ctx, receipt) : undefined
        );
      return;
    }
    const links = decision.inferenceLinks.filter(
      (link) => link.inferenceId !== trace.inferenceId
    );
    const recordExists = await ctx.services.repository.get(
      "predictions",
      trace.inferenceId
    );
    links.push(
      inferenceLink(
        trace,
        recordExists ? status : "missing",
        recordExists ? reason : "missing",
        displayRevision
      )
    );
    const missingReasons = [...decision.missingReasons];
    if (!recordExists && !missingReasons.includes("inference_missing"))
      missingReasons.push("inference_missing");
    if (
      links.length > 8 &&
      !missingReasons.includes("inference_links_truncated")
    )
      missingReasons.push("inference_links_truncated");
    const logId = receipt?.eventId || uuid();
    await ctx.services.repository.write(
      ctx.control,
      {
        logs: [
          this.log(
            entry,
            ctx,
            logId,
            "prediction",
            status === "not_applied"
              ? "ranking_not_applied"
              : "prediction_linked",
            receipt?.occurredAt || this.dependencies.now(),
            displayRevision,
            trace.inferenceId,
            reason
          ),
        ],
      },
      receipt ? this.receipt(entry, ctx, receipt) : undefined
    );
    await ctx.services.repository.updateDecision(
      ctx.control,
      decision.decisionId,
      {
        inferenceLinks: links.slice(-8),
        missingReasons,
        completeness: "partial",
      }
    );
  }

  private async end(
    entry: IEntry,
    ctx: IActivityContext,
    receipt: Extract<IDecisionReceipt, { kind: "ended" }>
  ): Promise<void> {
    if (
      !validCounts(receipt) ||
      !["cancelled", "interrupted", "action", "open_failed"].includes(
        receipt.outcome
      ) ||
      !validEndReason(receipt.reason)
    )
      throw new Error("invalid_end");
    if (
      entry.selection ||
      (await ctx.services.repository.get("outcomes", entry.attempt.decisionId))
    )
      return;
    const outcome: IDecisionOutcome = {
      ...recordBase(ctx, this.dependencies.now()),
      decisionId: entry.attempt.decisionId,
      actionId: null,
      kind: receipt.outcome,
      reason: receipt.reason,
      requestedTabKey: null,
      requestedPageKey: null,
      confirmationMethod: null,
      displayRevision: receipt.displayRevision,
      displayedIndex: null,
      baselineIndex: null,
      requestedAt: null,
      elapsedMs: receipt.elapsedMs,
      activationStatus: "not_applicable",
      activatedTabKey: null,
      activatedAt: null,
      failureCode: null,
      keyboardSteps: receipt.keyboardSteps,
      pointerSelections: receipt.pointerSelections,
      scrollEvents: receipt.scrollEvents,
      trainingEligibility: "excluded",
      exclusionReasons: [receipt.outcome],
      endedAt: receipt.occurredAt,
      updatedAt: this.dependencies.now(),
    };
    await ctx.services.repository.write(
      ctx.control,
      {
        outcomes: [outcome],
        logs: [
          this.log(
            entry,
            ctx,
            receipt.eventId,
            "presentation",
            "decision_ended",
            receipt.occurredAt,
            receipt.displayRevision
          ),
        ],
      },
      this.receipt(entry, ctx, receipt)
    );
    const decision = await ctx.services.repository.get(
      "decisions",
      entry.attempt.decisionId
    );
    if (decision)
      await ctx.services.repository.updateDecision(
        ctx.control,
        decision.decisionId,
        {
          state: receipt.outcome === "interrupted" ? "interrupted" : "ended",
          endedAt: decision.endedAt ?? receipt.occurredAt,
          completeness: decision.missingReasons.filter(
            (reason) => reason !== "terminal"
          ).length
            ? "partial"
            : "complete",
          missingReasons: decision.missingReasons.filter(
            (reason) => reason !== "terminal"
          ),
        }
      );
    entry.terminal = true;
  }

  private async persistSelection(
    entry: IEntry,
    ctx: IActivityContext
  ): Promise<void> {
    const selection = entry.selection;
    if (!selection || !validSelection(selection.trace)) return;
    const trace = selection.trace;
    const target = entry.tabs.find((tab) => tab.id === trace.targetTabId);
    if (!target) return;
    const existing = await ctx.services.repository.get(
      "outcomes",
      entry.attempt.decisionId
    );
    if (
      existing &&
      (existing.kind !== "selection" || existing.actionId !== trace.actionId)
    )
      return;
    const presentation =
      trace.displayRevision === null
        ? undefined
        : await ctx.services.repository.get("presentations", [
            entry.attempt.decisionId,
            trace.displayRevision,
          ]);
    const status =
      selection.observedAt !== null
        ? "observed"
        : selection.apiResult?.alreadyCurrent && selection.apiResult.success
        ? "already_current"
        : selection.apiResult?.success === false
        ? "failed"
        : "pending";
    const exclusionReasons = !presentation
      ? ["presentation_missing"]
      : trace.displayedIndex === null ||
        presentation.orderedTabKeys[trace.displayedIndex] !== target.tabKey
      ? ["selection_display_mismatch"]
      : [];
    if (!target.pageKey) exclusionReasons.push("ineligible_target");
    const snapshotRecord = await ctx.services.repository.get(
      "decisions",
      entry.attempt.decisionId
    );
    if (
      !snapshotRecord?.candidates.some(
        (candidate) => candidate.tabKey === target.tabKey
      )
    )
      exclusionReasons.push("candidate_snapshot_missing");
    if (snapshotRecord?.snapshotTruncated)
      exclusionReasons.push("snapshot_truncated");
    if (status === "already_current") exclusionReasons.push("already_current");
    if (selection.observedAt !== null && selection.apiResult?.success === false)
      exclusionReasons.push("api_failed_after_observation");
    const trainingEligibility =
      exclusionReasons.length || status === "failed"
        ? "excluded"
        : status === "pending"
        ? "pending"
        : "eligible";
    const outcome: IDecisionOutcome = {
      ...recordBase(ctx, this.dependencies.now()),
      decisionId: entry.attempt.decisionId,
      actionId: trace.actionId,
      kind: "selection",
      reason: "confirm",
      requestedTabKey: target.tabKey,
      requestedPageKey: target.pageKey,
      confirmationMethod: trace.confirmationMethod,
      displayRevision: trace.displayRevision,
      displayedIndex: trace.displayedIndex,
      baselineIndex: target.mruRank,
      requestedAt: trace.occurredAt,
      elapsedMs: trace.elapsedMs,
      activationStatus: status,
      activatedTabKey:
        status === "observed" || status === "already_current"
          ? target.tabKey
          : null,
      activatedAt: selection.observedAt,
      failureCode: status === "failed" ? "activation_api_failed" : null,
      keyboardSteps: trace.keyboardSteps,
      pointerSelections: trace.pointerSelections,
      scrollEvents: trace.scrollEvents,
      trainingEligibility,
      exclusionReasons,
      endedAt: trace.occurredAt,
      updatedAt: this.dependencies.now(),
    };
    if (!existing)
      await ctx.services.repository.write(
        ctx.control,
        {
          outcomes: [outcome],
          logs: [
            this.log(
              entry,
              ctx,
              trace.eventId,
              "selection",
              "selection_requested",
              trace.occurredAt,
              trace.displayRevision
            ),
          ],
        },
        this.receipt(entry, ctx, trace)
      );
    else if (existing.activationStatus === "pending" && status !== "pending")
      await ctx.services.repository.completeOutcome(
        ctx.control,
        entry.attempt.decisionId,
        {
          activationStatus: status,
          activatedTabKey: outcome.activatedTabKey,
          activatedAt: outcome.activatedAt,
          failureCode: outcome.failureCode,
          trainingEligibility,
          exclusionReasons,
          updatedAt: this.dependencies.now(),
        }
      );
    if (
      existing?.activationStatus === "observed" &&
      trainingEligibility === "excluded" &&
      exclusionReasons.some(
        (reason) => !existing.exclusionReasons.includes(reason)
      )
    )
      await ctx.services.repository.completeOutcome(
        ctx.control,
        entry.attempt.decisionId,
        {
          trainingEligibility: "excluded",
          exclusionReasons: [
            ...new Set([...existing.exclusionReasons, ...exclusionReasons]),
          ],
          updatedAt: this.dependencies.now(),
        }
      );
    if (selection.apiResult)
      await ctx.services.repository.write(ctx.control, {
        logs: [
          this.log(
            entry,
            ctx,
            selection.apiLogId,
            "activation",
            selection.apiResult.success
              ? "activation_api_succeeded"
              : "activation_failed",
            selection.apiAt || this.dependencies.now(),
            trace.displayRevision
          ),
        ],
      });
    if (selection.observedAt !== null)
      await ctx.services.repository.write(ctx.control, {
        logs: [
          this.log(
            entry,
            ctx,
            selection.activationLogId,
            "activation",
            "activation_observed",
            selection.observedAt,
            trace.displayRevision
          ),
        ],
      });
    const decision = await ctx.services.repository.get(
      "decisions",
      entry.attempt.decisionId
    );
    if (decision) {
      const missing = decision.missingReasons.filter(
        (reason) => reason !== "terminal" && reason !== "activation"
      );
      if (status === "pending") missing.push("activation");
      if (status === "failed") missing.push("activation_failed");
      await ctx.services.repository.updateDecision(
        ctx.control,
        decision.decisionId,
        {
          state: status === "pending" ? "finishing" : "ended",
          endedAt: decision.endedAt ?? trace.occurredAt,
          completeness: missing.length ? "partial" : "complete",
          missingReasons: missing,
        }
      );
    }
    entry.terminal = status !== "pending";
  }

  private receipt(
    entry: IEntry,
    ctx: IActivityContext,
    event: Pick<
      ITraceAttempt,
      "eventId" | "producerId" | "producerSeq" | "occurredAt"
    >
  ): IActivityReceipt {
    return {
      eventId: event.eventId,
      runtimeSessionId: ctx.session.runtimeSessionId,
      producerId: event.producerId,
      producerSeq: event.producerSeq,
      decisionId: entry.attempt.decisionId,
      occurredAt: event.occurredAt,
      receivedAt: this.dependencies.now(),
    };
  }
  private log(
    entry: IEntry,
    ctx: IActivityContext,
    logId: string,
    event: IDiagnosticLog["event"],
    code: string,
    occurredAt: number,
    displayRevision: number | null = null,
    inferenceId: string | null = null,
    reason: IInferenceLink["reason"] = null
  ): IDiagnosticLog {
    return {
      ...recordBase(ctx, this.dependencies.now()),
      logId,
      level: "info",
      component: "switcher",
      event,
      occurredAt,
      receivedAt: this.dependencies.now(),
      runtimeSessionId: ctx.session.runtimeSessionId,
      workerRunId: ctx.session.workerRunId,
      decisionId: entry.attempt.decisionId,
      inferenceId,
      displayRevision,
      actionId: entry.selection?.trace.actionId || null,
      code,
      safeDetails: reason && reason !== "missing" ? { reason } : {},
      repeatCount: 1,
      lastOccurredAt: occurredAt,
    };
  }
  private isCurrent(entry: IEntry, ctx: IActivityContext): boolean {
    return (
      entry.generation === ctx.generation &&
      entry.generation === this.dependencies.generation() &&
      (!entry.token || sameToken(entry.token, ctx.control))
    );
  }
  private validSender(sender: Sender): boolean {
    return (
      sender?.id === this.dependencies.extensionId() &&
      sender.frameId === 0 &&
      Number.isSafeInteger(sender.tab?.id) &&
      (sender.tab!.id as number) >= 0 &&
      sender.tab?.incognito !== true
    );
  }
  private owns(entry: IEntry, sender: Sender, producerId: string): boolean {
    return (
      this.validSender(sender) &&
      entry.ownerTabId === sender.tab!.id &&
      entry.attempt.producerId === producerId &&
      (!entry.documentId || sender.documentId === entry.documentId)
    );
  }
  private setAllowed(entry: IEntry, snapshot: IDecisionContext): void {
    entry.allowedIds = new Set(
      uniqueTabs([
        ...snapshot.input.visibleTabs,
        ...(snapshot.plan?.candidates || []),
        ...snapshot.input.recentTabs,
      ])
        .slice(0, MAX_CANDIDATES)
        .map((tab) => tab.id)
    );
  }
  private prune(): void {
    for (const [id, entry] of this.entries)
      if (entry.generation !== this.dependencies.generation()) {
        if (entry.timer) clearTimeout(entry.timer);
        this.entries.delete(id);
      }
    for (const [id, entry] of this.entries)
      if (
        entry.terminal &&
        this.dependencies.now() - entry.lastUsedAt > 60_000
      ) {
        if (entry.timer) clearTimeout(entry.timer);
        this.entries.delete(id);
      }
    if (this.entries.size >= MAX_OPENINGS)
      for (const [id, entry] of this.entries)
        if (entry.terminal) {
          if (entry.timer) clearTimeout(entry.timer);
          this.entries.delete(id);
          if (this.entries.size < MAX_OPENINGS) break;
        }
  }
  invalidateBoundary(): void {
    for (const entry of this.entries.values())
      if (entry.timer) clearTimeout(entry.timer);
    this.entries.clear();
    this.pendingContexts.clear();
    this.pendingInferences.clear();
  }
  private selectionState(
    trace: ISelectionTrace,
    actionSeen: boolean
  ): ISelectionState {
    return {
      trace: cleanSelection(trace),
      apiResult: null,
      observedAt: null,
      apiAt: null,
      apiLogId: uuid(),
      activationLogId: uuid(),
      actionSeen,
    };
  }
  private async saveJournal(): Promise<void> {
    const entries = [...this.entries.values()]
      .filter((entry) => entry.token && entry.runtimeSessionId)
      .slice(-MAX_OPENINGS)
      .map(
        (entry): IJournalEntry => ({
          attempt: clone(entry.attempt),
          ownerTabId: entry.ownerTabId,
          documentId: entry.documentId,
          token: { ...entry.token! },
          runtimeSessionId: entry.runtimeSessionId!,
          tabs: clone(entry.tabs),
          contextFrozen: entry.contextFrozen,
          selection: clone(entry.selection),
          terminal: entry.terminal,
          lastUsedAt: entry.lastUsedAt,
        })
      );
    await this.dependencies.setJournal(entries);
  }
}

function recordBase(ctx: IActivityContext, now: number) {
  return {
    recordVersion: 1 as const,
    dataEpoch: ctx.control.dataEpoch,
    collectionRevision: ctx.control.collectionRevision,
    createdAt: now,
  };
}
function tokenOf(ctx: IActivityContext): ICollectionToken {
  return {
    dataEpoch: ctx.control.dataEpoch,
    collectionRevision: ctx.control.collectionRevision,
  };
}
function sameToken(
  a: ICollectionToken | null | undefined,
  b: ICollectionToken | null | undefined
): boolean {
  return (
    !!a &&
    !!b &&
    a.dataEpoch === b.dataEpoch &&
    a.collectionRevision === b.collectionRevision
  );
}
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function freezeContextInput(snapshot: IDecisionContext): IDecisionContext {
  const tab = (value: IDecisionContext["input"]["recentTabs"][number]) => ({
    id: value.id,
    windowId: value.windowId,
    url: value.url,
    pendingUrl: value.pendingUrl,
    title: value.title,
    incognito: value.incognito,
  });
  return clone({
    input: {
      recentTabs: snapshot.input.recentTabs.map(tab),
      visibleTabs: snapshot.input.visibleTabs.map(tab),
      pinnedTabIds: snapshot.input.pinnedTabIds,
      activeTabId: snapshot.input.activeTabId,
      previousTabId: snapshot.input.previousTabId,
      scope: snapshot.input.scope,
    },
    ...(snapshot.plan
      ? {
          plan: {
            key: snapshot.plan.key,
            signature: snapshot.plan.signature,
            candidates: snapshot.plan.candidates.map(tab),
            criteria: snapshot.plan.criteria,
            state: snapshot.plan.state,
          },
        }
      : {}),
    rankingTrace: {
      inferenceId: snapshot.rankingTrace.inferenceId,
      source: snapshot.rankingTrace.source,
      cacheAgeMs: snapshot.rankingTrace.cacheAgeMs,
    },
    tabProbabilities: snapshot.tabProbabilities,
    tabVisitRanks: snapshot.tabVisitRanks,
    allWindows: snapshot.allWindows,
    windowId: snapshot.windowId,
  }) as IDecisionContext;
}
function validId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function revision(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) < 128
  );
}
function validAttempt(value: ITraceAttempt): boolean {
  return (
    !!value &&
    validId(value.decisionId) &&
    validId(value.producerId) &&
    validId(value.eventId) &&
    Number.isSafeInteger(value.producerSeq) &&
    value.producerSeq >= 0 &&
    finite(value.occurredAt) &&
    ["shortcut", "pinch"].includes(value.trigger)
  );
}
function validEnvelope(value: IDecisionReceipt | ISelectionTrace): boolean {
  return (
    !!value &&
    validId(value.decisionId) &&
    validId(value.producerId) &&
    validId(value.eventId) &&
    Number.isSafeInteger(value.producerSeq) &&
    value.producerSeq >= 0 &&
    finite(value.occurredAt) &&
    finite(value.elapsedMs)
  );
}
function validCounts(value: {
  keyboardSteps: number;
  pointerSelections: number;
  scrollEvents: number;
}): boolean {
  return [
    value.keyboardSteps,
    value.pointerSelections,
    value.scrollEvents,
  ].every(
    (count) => Number.isSafeInteger(count) && count >= 0 && count <= 100_000
  );
}
function validSelection(value: ISelectionTrace): boolean {
  return (
    validEnvelope(value) &&
    validId(value.actionId) &&
    Number.isSafeInteger(value.targetTabId) &&
    value.targetTabId >= 0 &&
    ["enter", "space", "click", "modifier_release"].includes(
      value.confirmationMethod
    ) &&
    (value.displayRevision === null || revision(value.displayRevision)) &&
    (value.displayedIndex === null ||
      (Number.isSafeInteger(value.displayedIndex) &&
        value.displayedIndex >= 0 &&
        value.displayedIndex < MAX_CANDIDATES)) &&
    validCounts(value)
  );
}
function validInference(value: IInferenceTrace): boolean {
  return (
    !!value &&
    (value.inferenceId === null || validId(value.inferenceId)) &&
    ["remote", "local", "heuristic", "none"].includes(value.source) &&
    (value.cacheAgeMs === null || finite(value.cacheAgeMs))
  );
}
function validPresentation(
  value: Extract<IDecisionReceipt, { kind: "presentation" }>,
  entry: IEntry
): boolean {
  return (
    revision(value.displayRevision) &&
    ["initial", "ranking_applied", "tab_removed", "pin_changed"].includes(
      value.reason
    ) &&
    Array.isArray(value.orderedTabIds) &&
    value.orderedTabIds.length <= MAX_CANDIDATES &&
    new Set(value.orderedTabIds).size === value.orderedTabIds.length &&
    value.orderedTabIds.every((id) =>
      entry.tabs.some((tab) => tab.id === id)
    ) &&
    (value.selectedTabId === null ||
      value.orderedTabIds.includes(value.selectedTabId)) &&
    Object.values(value.protectedReasonsByTab).every(
      (reasons) =>
        Array.isArray(reasons) &&
        reasons.length <= 3 &&
        reasons.every((reason) =>
          ["pinned", "current", "previous"].includes(reason)
        )
    ) &&
    Object.entries(value.displayProbabilities).every(
      ([id, probability]) =>
        value.orderedTabIds.includes(Number(id)) &&
        finite(probability) &&
        probability <= 1
    ) &&
    validInference(value.rankingTrace) &&
    Number.isSafeInteger(value.renderedCount) &&
    value.renderedCount >= value.orderedTabIds.length &&
    typeof value.listTruncated === "boolean"
  );
}
function validEndReason(value: unknown): value is IDecisionOutcome["reason"] {
  return (
    typeof value === "string" &&
    [
      "confirm",
      "escape",
      "outside",
      "pointer_leave",
      "timeout",
      "blur",
      "hidden",
      "pagehide",
      "outward_pinch",
      "create_tab",
      "grouping",
      "unknown",
    ].includes(value)
  );
}
function uniqueTabs<T extends { id: number }>(tabs: T[]): T[] {
  return [...new Map(tabs.map((tab) => [tab.id, tab])).values()];
}
function pageSnapshot(value: ICandidateSnapshot) {
  return { pageKey: value.pageKey, title: value.title, domain: value.domain };
}
function reasonsFor(id: number, context: IDecisionContext): ProtectedReason[] {
  return [
    ...(context.input.pinnedTabIds.includes(id) ? ["pinned" as const] : []),
    ...(context.input.activeTabId === id ? ["current" as const] : []),
    ...(context.input.previousTabId === id ? ["previous" as const] : []),
  ];
}
function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function featureSnapshot(value: unknown): IActivityFeatures {
  const feature = asObject(value);
  const number = (name: string) =>
    typeof feature?.[name] === "number" && Number.isFinite(feature[name])
      ? (feature[name] as number)
      : null;
  const relation = feature?.relationshipToCurrent;
  return {
    domainVisits: number("domainVisits"),
    minutesSinceDomainVisit: number("minutesSinceDomainVisit"),
    transitionsFromCurrentDomain: number("transitionsFromCurrentDomain"),
    relationshipToCurrent:
      typeof relation === "string" &&
      [
        "parent",
        "child",
        "ancestor",
        "descendant",
        "sibling",
        "related",
        "unknown",
      ].includes(relation)
        ? (relation as IActivityFeatures["relationshipToCurrent"])
        : "unknown",
    openerDistance: number("openerDistance"),
    tabVisits: number("tabVisits"),
    minutesSinceTabVisit: number("minutesSinceTabVisit"),
    transitionsFromCurrentTab: number("transitionsFromCurrentTab"),
    transitionsToCurrentTab: number("transitionsToCurrentTab"),
  };
}
function inferenceLink(
  trace: IInferenceTrace,
  status: IInferenceLink["status"],
  reason: IInferenceLink["reason"],
  displayRevision: number | null
): IInferenceLink {
  return {
    inferenceId: trace.inferenceId!,
    status,
    reason,
    cacheAgeMs: trace.cacheAgeMs,
    displayRevision,
  };
}
function validJournalEntry(value: unknown): value is IJournalEntry {
  const entry = value as IJournalEntry;
  return (
    !!entry &&
    validAttempt(entry.attempt) &&
    Number.isSafeInteger(entry.ownerTabId) &&
    entry.ownerTabId >= 0 &&
    (entry.documentId === null ||
      (typeof entry.documentId === "string" &&
        entry.documentId.length <= 128)) &&
    typeof entry.runtimeSessionId === "string" &&
    !!entry.token &&
    validId(entry.token.dataEpoch) &&
    Number.isSafeInteger(entry.token.collectionRevision) &&
    Array.isArray(entry.tabs) &&
    entry.tabs.length <= MAX_CANDIDATES &&
    entry.tabs.every(
      (tab) =>
        Number.isSafeInteger(tab.id) &&
        validId(tab.tabKey) &&
        (tab.pageKey === null ||
          (typeof tab.pageKey === "string" &&
            /^1:[a-f0-9]{64}$/i.test(tab.pageKey))) &&
        Number.isSafeInteger(tab.mruRank)
    ) &&
    (entry.selection === null ||
      (validSelection(entry.selection.trace) &&
        validId(entry.selection.apiLogId) &&
        validId(entry.selection.activationLogId) &&
        typeof entry.selection.actionSeen === "boolean" &&
        (entry.selection.observedAt === null ||
          finite(entry.selection.observedAt)) &&
        (entry.selection.apiAt === null || finite(entry.selection.apiAt)) &&
        (entry.selection.apiResult === null ||
          (typeof entry.selection.apiResult.success === "boolean" &&
            typeof entry.selection.apiResult.alreadyCurrent === "boolean")))) &&
    typeof entry.contextFrozen === "boolean" &&
    typeof entry.terminal === "boolean" &&
    finite(entry.lastUsedAt)
  );
}
function senderIdentity(sender: Sender): Sender {
  return {
    id: sender.id,
    frameId: sender.frameId,
    documentId: sender.documentId,
    tab: sender.tab
      ? ({
          id: sender.tab.id,
          incognito: sender.tab.incognito,
        } as chrome.tabs.Tab)
      : undefined,
  };
}
function cleanAttempt(value: ITraceAttempt): ITraceAttempt {
  return {
    decisionId: value.decisionId,
    producerId: value.producerId,
    eventId: value.eventId,
    producerSeq: value.producerSeq,
    occurredAt: value.occurredAt,
    trigger: value.trigger,
  };
}
function cleanSelection(value: ISelectionTrace): ISelectionTrace {
  return {
    decisionId: value.decisionId,
    producerId: value.producerId,
    eventId: value.eventId,
    producerSeq: value.producerSeq,
    occurredAt: value.occurredAt,
    elapsedMs: value.elapsedMs,
    token: value.token
      ? {
          dataEpoch: value.token.dataEpoch,
          collectionRevision: value.token.collectionRevision,
        }
      : null,
    actionId: value.actionId,
    targetTabId: value.targetTabId,
    confirmationMethod: value.confirmationMethod,
    displayRevision: value.displayRevision,
    displayedIndex: value.displayedIndex,
    keyboardSteps: value.keyboardSteps,
    pointerSelections: value.pointerSelections,
    scrollEvents: value.scrollEvents,
  };
}
function cleanJournalEntry(entry: IJournalEntry): IJournalEntry {
  return {
    attempt: cleanAttempt(entry.attempt),
    ownerTabId: entry.ownerTabId,
    documentId: entry.documentId,
    token: {
      dataEpoch: entry.token.dataEpoch,
      collectionRevision: entry.token.collectionRevision,
    },
    runtimeSessionId: entry.runtimeSessionId,
    tabs: entry.tabs.map((tab) => ({
      id: tab.id,
      tabKey: tab.tabKey,
      pageKey: tab.pageKey,
      mruRank: tab.mruRank,
    })),
    contextFrozen: entry.contextFrozen,
    selection: entry.selection
      ? {
          trace: cleanSelection(entry.selection.trace),
          apiResult: entry.selection.apiResult
            ? {
                success: entry.selection.apiResult.success === true,
                alreadyCurrent:
                  entry.selection.apiResult.alreadyCurrent === true,
              }
            : null,
          observedAt: entry.selection.observedAt,
          apiAt: entry.selection.apiAt,
          apiLogId: entry.selection.apiLogId,
          activationLogId: entry.selection.activationLogId,
          actionSeen: entry.selection.actionSeen === true,
        }
      : null,
    terminal: entry.terminal,
    lastUsedAt: entry.lastUsedAt,
  };
}

const recorder = new DecisionRecorder();
onActivityBoundary(() => recorder.invalidateBoundary());
export const beginDecision = recorder.beginDecision.bind(recorder);
export const captureDecisionContext =
  recorder.captureDecisionContext.bind(recorder);
export const receiveDecisionEvent =
  recorder.receiveDecisionEvent.bind(recorder);
export const armDecisionSelection =
  recorder.armDecisionSelection.bind(recorder);
export const completeDecisionSelection =
  recorder.completeDecisionSelection.bind(recorder);
export const observeDecisionActivation =
  recorder.observeDecisionActivation.bind(recorder);
export const recordDecisionInference =
  recorder.recordDecisionInference.bind(recorder);
export const interruptDecisionOwner =
  recorder.interruptDecisionOwner.bind(recorder);
export const recoverDecisionRecords =
  recorder.recoverDecisionRecords.bind(recorder);
export const interruptDecisionRecords =
  recorder.interruptDecisionRecords.bind(recorder);
