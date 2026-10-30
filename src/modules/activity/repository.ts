import * as historyStorage from "./history/storage";
import { advanceFocus, pauseFocus } from "./focus/policy";
import { persistFocusUpdate } from "./focus/storage";
import type {
  IFocusLedger,
  IFocusSession,
  IFocusTarget,
  IFocusTime,
} from "./focus/contracts";
import { readBrowsingStatistics } from "./statistics/storage";
import type {
  IBrowsingStatistics,
  IBrowsingStatisticsRequest,
  IStatisticsHistoryAccess,
  IStatisticsFocusContext,
} from "./statistics/contracts";
import type {
  IHistoryImportState,
  IHistoryPageImport,
} from "./history/contracts";
import uuid from "../../platform/uuid";
import {
  ACTIVITY_STORES,
  ALL_ACTIVITY_STORES,
  ActivityDatabase,
  ActivityStorageError,
  ActivityTransaction,
  IActivityDatabase,
  ISizedRecord,
  logicalBytes,
  openActivityDatabase,
} from "./database";
import type {
  ActivityStore,
  IActivityBatch,
  IActivityControl,
  IActivityLimits,
  IActivityRecords,
  IActivityUsage,
  IBehaviorEvent,
  ICollectionToken,
  IDecisionOutcome,
  IDecisionRecord,
  IDiagnosticLog,
  IIdentityRecord,
  IInferenceRecord,
  IPageRecord,
  IPresentationRecord,
  IProducerState,
  IWriteResult,
  IActivityReceipt,
  IActivityConfigRevision,
} from "./contracts";
import type {
  IDiagnosticListRequest,
  IDiagnosticList,
  IDiagnosticDetail,
  IDiagnosticStatus,
  IDecisionSummary,
} from "./diagnostics/contracts";
import { DEFAULT_ACTIVITY_LIMITS, maintainActivity } from "./retention";

interface IRepositoryOptions {
  name?: string;
  now?: () => number;
  limits?: Partial<IActivityLimits>;
}

const RECORD_FIELDS: Record<ActivityStore, string> = {
  events:
    "eventId kind runtimeSessionId workerRunId producerId producerSeq occurredAt receivedAt timeQuality tabKey pageKey windowId previousTabKey previousPageKey activationCause relatedDecisionId actionId focusedDurationMs durationQuality navigationKind eligibilityVersion",
  pages: "pageKey identityVersion title domain firstSeenAt lastSeenAt",
  decisions:
    "decisionId runtimeSessionId ownerTabKey ownerDocumentId trigger attemptedAt firstRenderedAt endedAt state scope currentTabKey previousTabKey pinnedTabKeys contextSnapshot candidates candidateCount snapshotTruncated asOfObservationSeq versions inferenceLinks inferenceIds finalDisplayRevision completeness missingReasons",
  predictions:
    "inferenceId source trigger provider requestedModel resolvedModel providerRequestId configRevision contextKey signature versions startedAt finishedAt elapsedMs stateSnapshot criteriaSnapshot status errorCode httpStatus rawProbabilities acceptedProbabilities probabilityTransform confidence inputTokens providerLatencyMs",
  presentations:
    "decisionId displayRevision reason renderedAt receivedAt elapsedMs orderedTabKeys selectedTabKey selectedIndex protectedReasonsByTab inferenceId rankingSource cacheAgeMs displayProbabilities lockedAt lockReason renderedCount listTruncated visibilityScope",
  outcomes:
    "decisionId actionId kind reason requestedTabKey requestedPageKey confirmationMethod displayRevision displayedIndex baselineIndex requestedAt elapsedMs activationStatus activatedTabKey activatedAt failureCode keyboardSteps pointerSelections scrollEvents trainingEligibility exclusionReasons endedAt updatedAt",
  historyVisits:
    "visitKey source sourceVisitId pageKey visitTime availableAt transition isLocal",
  historySummaries:
    "pageKey source featureVersion identityVersion title domain dailyVisits firstVisitDay coverageFrom coverageTo availableAt updatedAt",
  logs: "logId level component event occurredAt receivedAt runtimeSessionId workerRunId decisionId inferenceId displayRevision actionId code safeDetails repeatCount lastOccurredAt",
};
const BASE_FIELDS = "recordVersion dataEpoch collectionRevision createdAt";
const FEATURE_FIELDS =
  "domainVisits minutesSinceDomainVisit transitionsFromCurrentDomain relationshipToCurrent openerDistance tabVisits minutesSinceTabVisit transitionsFromCurrentTab transitionsToCurrentTab";

/** Backend-only repository. Callers never wait for this on the UI action path. */
export class ActivityRepository {
  private opening?: Promise<ActivityDatabase>;
  private failure?: ActivityStorageError;
  private database?: ActivityDatabase;
  private maintenanceFailure: ActivityStorageError | null = null;
  readonly limits: IActivityLimits;
  private now: () => number;

  constructor(private options: IRepositoryOptions = {}) {
    this.now = options.now || Date.now;
    this.limits = { ...DEFAULT_ACTIVITY_LIMITS, ...options.limits };
  }

  async initialize(): Promise<IActivityControl> {
    return this.getControl();
  }

  async getBrowsingStatistics(
    request: IBrowsingStatisticsRequest,
    history: IStatisticsHistoryAccess,
    focus?: IStatisticsFocusContext | null
  ): Promise<IBrowsingStatistics> {
    return readBrowsingStatistics(
      await this.connection(),
      request,
      this.now(),
      history,
      focus
    );
  }

  async getFocusState(): Promise<IFocusLedger | null> {
    return (
      ((await (await this.connection()).get("meta", "focusLedger")) as
        | IFocusLedger
        | undefined) || null
    );
  }

  async observeFocus(
    token: ICollectionToken,
    session: IFocusSession,
    target: IFocusTarget | null,
    time: IFocusTime,
    confirmedOnly = false
  ): Promise<IFocusLedger | null> {
    // Detach observations from callers before the first asynchronous boundary.
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    session = {
      runtimeSessionId: session.runtimeSessionId,
      workerRunId: session.workerRunId,
    };
    target = target && { ...target };
    time = { ...time };
    const db = await this.connection();
    const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      if (tokenStatus(control, token)) {
        await tx.done;
        return null;
      }
      const previous =
        ((await tx.objectStore("meta").get("focusLedger")) as
          | IFocusLedger
          | undefined) || null;
      const update =
        confirmedOnly && previous && previous.dataEpoch === token.dataEpoch
          ? pauseFocus(previous, this.now())
          : advanceFocus(
              previous,
              token,
              session,
              target,
              time,
              uuid(),
              this.now()
            );
      if (!update) {
        await tx.done;
        return null;
      }
      const inserted = await persistFocusUpdate(
        tx,
        control,
        previous,
        update,
        this.limits,
        this.now(),
        updateProducer
      );
      await tx.done;
      if (inserted)
        await this.runMaintenance().catch((error) => {
          this.maintenanceFailure = storageError(error);
        });
      return update.ledger;
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  private async connection(): Promise<ActivityDatabase> {
    if (this.failure) throw this.failure;
    if (!this.opening) {
      this.opening = this.openAndSeed().catch((error) => {
        this.failure = storageError(error);
        throw this.failure;
      });
    }
    return this.opening;
  }

  private async openAndSeed(): Promise<ActivityDatabase> {
    const db = await openActivityDatabase(this.options.name, (code) => {
      this.failure = new ActivityStorageError(code);
    });
    let seedTransaction: { abort(): void; done: Promise<unknown> } | undefined;
    try {
      // Crypto is deliberately outside the transaction; it can yield the event loop.
      const secret = await createIdentitySecret();
      const tx = db.transaction("meta", "readwrite");
      seedTransaction = tx;
      void tx.done.catch(() => {});
      const existing = await tx.store.get("control");
      if (!existing) {
        const now = this.now();
        const control: IActivityControl = {
          key: "control",
          schemaVersion: 1,
          dataEpoch: uuid(),
          collectionRevision: 0,
          collectionEnabled: false,
          identityVersion: "1",
          createdAt: now,
          updatedAt: now,
          observationSeq: 0,
        };
        await tx.store.put(control);
        await tx.store.put({
          key: "identity",
          dataEpoch: control.dataEpoch,
          identityVersion: "1",
          secret,
        });
        await tx.store.put(emptyUsage(now));
      } else {
        const identity = (await tx.store.get("identity")) as
          | IIdentityRecord
          | undefined;
        const usage = (await tx.store.get("usage")) as
          | IActivityUsage
          | undefined;
        const control = existing as IActivityControl;
        if (
          control.schemaVersion !== 1 ||
          !identity ||
          identity.dataEpoch !== control.dataEpoch ||
          identity.identityVersion !== control.identityVersion ||
          identity.secret?.type !== "secret" ||
          identity.secret.extractable ||
          !usage ||
          !Number.isFinite(usage.logicalBytes) ||
          !usage.counts ||
          !Array.isArray(usage.decisionSizeSample)
        ) {
          tx.abort();
          await tx.done.catch(() => {});
          throw new ActivityStorageError("unavailable");
        }
      }
      const seededUsage = (await tx.store.get("usage")) as IActivityUsage;
      if (
        seededUsage.counts.historyVisits === undefined ||
        seededUsage.counts.historySummaries === undefined
      ) {
        seededUsage.counts.historyVisits =
          seededUsage.counts.historyVisits || 0;
        seededUsage.counts.historySummaries =
          seededUsage.counts.historySummaries || 0;
        await tx.store.put(seededUsage);
      }
      await tx.done;
      await resetOldFocusedTime(db);
      this.database = db;
      return db;
    } catch (error) {
      if (seedTransaction) await abortTransaction(seedTransaction);
      db.close();
      throw error;
    }
  }

  async getControl(): Promise<IActivityControl> {
    const db = await this.connection();
    return (await db.get("meta", "control")) as IActivityControl;
  }

  async getConfigRevision(): Promise<number> {
    const db = await this.connection();
    const value = (await db.get("meta", "configRevision")) as
      | IActivityConfigRevision
      | undefined;
    return value?.revision || 0;
  }

  async advanceConfigRevision(): Promise<number> {
    const db = await this.connection();
    const tx = db.transaction("meta", "readwrite");
    void tx.done.catch(() => {});
    try {
      const previous = (await tx.store.get("configRevision")) as
        | IActivityConfigRevision
        | undefined;
      const revision = (previous?.revision || 0) + 1;
      await tx.store.put({
        key: "configRevision",
        revision,
        updatedAt: this.now(),
      });
      await tx.done;
      return revision;
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  async getIdentity(): Promise<{
    dataEpoch: string;
    identityVersion: string;
    key: CryptoKey;
  }> {
    const db = await this.connection();
    const tx = db.transaction("meta");
    void tx.done.catch(() => {});
    const control = (await tx.store.get("control")) as IActivityControl;
    const identity = (await tx.store.get("identity")) as IIdentityRecord;
    await tx.done;
    if (!identity || identity.dataEpoch !== control.dataEpoch)
      throw new ActivityStorageError("unavailable");
    return {
      dataEpoch: control.dataEpoch,
      identityVersion: identity.identityVersion,
      key: identity.secret,
    };
  }

  async setCollectionEnabled(enabled: boolean): Promise<IActivityControl> {
    const db = await this.connection();
    const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
    void tx.done.catch(() => {});
    let expected: ICollectionToken | undefined;
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      expected = {
        dataEpoch: control.dataEpoch,
        collectionRevision: control.collectionRevision,
      };
      let inserted = false;
      if (control.collectionEnabled !== enabled) {
        const focus = (await tx.objectStore("meta").get("focusLedger")) as
          | IFocusLedger
          | undefined;
        if (
          !enabled &&
          focus?.dataEpoch === control.dataEpoch &&
          focus.current
        ) {
          inserted = await persistFocusUpdate(
            tx,
            control,
            focus,
            pauseFocus(focus, this.now()),
            this.limits,
            this.now(),
            updateProducer
          );
        }
        control.collectionEnabled = enabled;
        control.collectionRevision++;
        control.updatedAt = this.now();
        await tx.objectStore("meta").put(control);
      }
      await tx.done;
      if (inserted)
        await this.runMaintenance().catch((error) => {
          this.maintenanceFailure = storageError(error);
        });
      return control;
    } catch (error) {
      await abortTransaction(tx);
      const failure = storageError(error);
      if (enabled || failure.code !== "capacity" || !expected) throw failure;
      // A full logical budget must not prevent stopping collection. The failed
      // transaction left the confirmed prefix in its original ledger. Preserve
      // that evidence, revoke its live lease via the revision, and seal it on
      // a later successful observation after collection resumes.
      const stopping = db.transaction("meta", "readwrite");
      void stopping.done.catch(() => {});
      try {
        const control = (await stopping.store.get(
          "control"
        )) as IActivityControl;
        if (
          control.dataEpoch !== expected.dataEpoch ||
          control.collectionRevision !== expected.collectionRevision
        )
          throw new ActivityStorageError("conflict");
        control.collectionEnabled = false;
        control.collectionRevision++;
        control.updatedAt = this.now();
        await stopping.store.put(control);
        await stopping.done;
        return control;
      } catch (stopError) {
        await abortTransaction(stopping);
        throw storageError(stopError);
      }
    }
  }

  async clearLearningData(expectedEpoch?: string): Promise<IActivityControl> {
    if (expectedEpoch !== undefined) diagnosticIdentifier(expectedEpoch);
    const db = await this.connection();
    const secret = await createIdentitySecret();
    const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
    void tx.done.catch(() => {});
    try {
      const previous = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      if (expectedEpoch !== undefined && previous.dataEpoch !== expectedEpoch)
        throw new ActivityStorageError("conflict");
      const now = this.now();
      const control: IActivityControl = {
        ...previous,
        dataEpoch: uuid(),
        collectionRevision: previous.collectionRevision + 1,
        observationSeq: 0,
        createdAt: now,
        updatedAt: now,
      };
      for (const store of ALL_ACTIVITY_STORES)
        await tx.objectStore(store).clear();
      await tx.objectStore("meta").put(control);
      await tx.objectStore("meta").put({
        key: "identity",
        dataEpoch: control.dataEpoch,
        identityVersion: "1",
        secret,
      });
      await tx.objectStore("meta").put(emptyUsage(now));
      await tx.objectStore("meta").put({ key: "activeTimeReset", version: 1 });
      await tx.done;
      return control;
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  async write(
    token: ICollectionToken,
    batch: IActivityBatch,
    receipt?: IActivityReceipt
  ): Promise<IWriteResult> {
    // History summaries must only change atomically with authoritative history windows.
    if (batch.historyVisits || batch.historySummaries)
      throw new ActivityStorageError("invalid_record");
    receipt = receipt && { ...receipt };
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    const records = ACTIVITY_STORES.flatMap((store) =>
      (batch[store] || []).map((record) => {
        const clean = validateRecord(store, record, this.limits);
        return { store, record: clean };
      })
    );
    if (records.length > 100) throw new ActivityStorageError("invalid_record");
    const db = await this.connection();
    const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      const rejected = tokenStatus(control, token);
      if (rejected) {
        await tx.done;
        return {
          status: rejected,
          inserted: 0,
          duplicates: 0,
          observationSeq: control.observationSeq,
        };
      }
      const usage = (await tx
        .objectStore("meta")
        .get("usage")) as IActivityUsage;
      const duplicate = receipt && (await applyReceipt(tx, receipt, usage));
      if (duplicate) {
        await tx.done;
        return {
          status: "written",
          inserted: 0,
          duplicates: 1,
          observationSeq: control.observationSeq,
          receiptDuplicate: true,
        };
      }
      let inserted = 0;
      let duplicates = 0;
      for (const { store, record } of records) {
        if (
          record.dataEpoch !== token.dataEpoch ||
          record.collectionRevision !== token.collectionRevision
        )
          throw new ActivityStorageError("invalid_record");
        const objectStore = tx.objectStore(store);
        const key = recordKey(store, record);
        const existing = await objectStore.get(key);
        if (existing) {
          if (store === "pages") {
            const page = record as IPageRecord;
            const previous = existing as IPageRecord & ISizedRecord;
            if (page.lastSeenAt >= previous.lastSeenAt) {
              const updated = sized({
                ...page,
                firstSeenAt: Math.min(page.firstSeenAt, previous.firstSeenAt),
                createdAt: previous.createdAt,
              });
              usage.logicalBytes += updated.__bytes - previous.__bytes;
              await objectStore.put(updated);
            }
          } else if (store === "events") {
            const event = record as IBehaviorEvent;
            const previous = existing as IBehaviorEvent;
            if (
              event.runtimeSessionId !== previous.runtimeSessionId ||
              event.producerId !== previous.producerId ||
              event.producerSeq !== previous.producerSeq
            )
              throw new ActivityStorageError("conflict");
          }
          duplicates++;
          continue;
        }
        if (store === "events") {
          const event = record as IBehaviorEvent;
          const previous = await tx
            .objectStore("events")
            .index("producer")
            .get([event.runtimeSessionId, event.producerId, event.producerSeq]);
          if (previous) throw new ActivityStorageError("conflict");
          usage.logicalBytes += await updateProducer(tx, event);
          control.observationSeq++;
        }
        if (store === "logs") {
          const log = record as IDiagnosticLog;
          if (
            await tx.objectStore("logs").index("mergedIds").getKey(log.logId)
          ) {
            duplicates++;
            continue;
          }
          const recent = await tx
            .objectStore("logs")
            .index("componentCode")
            .getAll([log.component, log.code], 32);
          const repeated = recent.find(
            (entry) =>
              (entry.__mergedIds?.length || 1) < 128 &&
              entry.runtimeSessionId === log.runtimeSessionId &&
              entry.workerRunId === log.workerRunId &&
              entry.displayRevision === log.displayRevision &&
              entry.level === log.level &&
              entry.event === log.event &&
              entry.decisionId === log.decisionId &&
              entry.inferenceId === log.inferenceId &&
              entry.actionId === log.actionId &&
              log.occurredAt >= entry.lastOccurredAt &&
              log.occurredAt - entry.lastOccurredAt < 60_000 &&
              JSON.stringify(entry.safeDetails) ===
                JSON.stringify(log.safeDetails)
          );
          if (repeated) {
            const { __bytes, __mergedIds, ...original } = repeated;
            const updated = sized(
              {
                ...original,
                repeatCount: original.repeatCount + 1,
                lastOccurredAt: log.occurredAt,
              },
              [...(__mergedIds || [original.logId]), log.logId]
            );
            await tx.objectStore("logs").put(updated);
            usage.logicalBytes += updated.__bytes - __bytes;
            duplicates++;
            continue;
          }
        }
        if (store === "presentations" || store === "outcomes") {
          const recordWithOwner = record as
            | IPresentationRecord
            | IDecisionOutcome;
          if (
            !(await tx.objectStore("decisions").get(recordWithOwner.decisionId))
          )
            throw new ActivityStorageError("conflict");
          if (
            store === "presentations" &&
            (await tx
              .objectStore("presentations")
              .index("decisionId")
              .count(recordWithOwner.decisionId)) >= 128
          )
            throw new ActivityStorageError("invalid_record");
        }
        const stored = sized(
          record,
          store === "logs" ? [(record as IDiagnosticLog).logId] : undefined
        );
        await objectStore.add(stored);
        usage.logicalBytes += stored.__bytes;
        usage.counts[store]++;
        if (store === "decisions") {
          usage.decisionBytesTotal += stored.__bytes;
          usage.decisionSizeSample.push({
            decisionId: (record as IDecisionRecord).decisionId,
            bytes: stored.__bytes,
          });
          usage.decisionSizeSample = usage.decisionSizeSample.slice(-256);
        }
        inserted++;
      }
      usage.updatedAt = this.now();
      usage.cleanupPending = true;
      if (usage.logicalBytes > this.limits.maxBytes)
        throw new ActivityStorageError("capacity");
      await tx.objectStore("meta").put(usage);
      await tx.objectStore("meta").put(control);
      await tx.done;
      // One bounded indexed cleanup per committed batch; no timer or keepalive.
      await this.runMaintenance().catch((error) => {
        this.maintenanceFailure = storageError(error);
      });
      return {
        status: "written",
        inserted,
        duplicates,
        observationSeq: control.observationSeq,
        ...(this.maintenanceFailure
          ? { maintenanceError: this.maintenanceFailure.code }
          : {}),
      };
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* An IDB request may already have aborted it. */
      }
      await tx.done.catch(() => {});
      if (error instanceof ActivityStorageError && error.code === "capacity") {
        const reserve = records.reduce(
          (total, item) => total + logicalBytes(item.record),
          0
        );
        await maintainActivity(
          db,
          {
            ...this.limits,
            maxBytes: Math.max(0, this.limits.maxBytes - reserve),
          },
          this.now()
        ).catch(() => {});
      }
      throw storageError(error);
    }
  }

  /** Snapshots stay immutable. Only documented query projections can be completed. */
  async freezeDecisionContext(
    token: ICollectionToken,
    id: string,
    patch: Pick<
      IDecisionRecord,
      | "scope"
      | "currentTabKey"
      | "previousTabKey"
      | "pinnedTabKeys"
      | "contextSnapshot"
      | "candidates"
      | "candidateCount"
      | "snapshotTruncated"
      | "asOfObservationSeq"
      | "versions"
      | "inferenceLinks"
      | "completeness"
      | "missingReasons"
    >
  ): Promise<boolean> {
    return this.update(
      "decisions",
      id,
      token,
      patch,
      (previous, updated) => {
        if (!previous.missingReasons.includes("context_pending"))
          throw new ActivityStorageError("conflict");
        updated.missingReasons = updated.missingReasons.filter(
          (reason) => reason !== "context_pending"
        );
        updated.inferenceIds = [
          ...new Set(updated.inferenceLinks.map((link) => link.inferenceId)),
        ];
      },
      "scope currentTabKey previousTabKey pinnedTabKeys contextSnapshot candidates candidateCount snapshotTruncated asOfObservationSeq versions inferenceLinks completeness missingReasons"
    );
  }

  async updateDecision(
    token: ICollectionToken,
    id: string,
    patch: Partial<
      Pick<
        IDecisionRecord,
        | "state"
        | "firstRenderedAt"
        | "endedAt"
        | "inferenceLinks"
        | "finalDisplayRevision"
        | "completeness"
        | "missingReasons"
      >
    >,
    receipt?: IActivityReceipt
  ): Promise<boolean> {
    return this.update(
      "decisions",
      id,
      token,
      patch,
      (previous, updated) => {
        const stateOrder = {
          attempted: 0,
          open: 1,
          finishing: 2,
          ended: 3,
          interrupted: 3,
        };
        if (
          (["ended", "interrupted"].includes(previous.state) &&
            previous.state !== updated.state) ||
          stateOrder[updated.state] < stateOrder[previous.state] ||
          (previous.endedAt !== null && updated.endedAt !== previous.endedAt) ||
          (previous.firstRenderedAt !== null &&
            updated.firstRenderedAt !== previous.firstRenderedAt)
        )
          throw new ActivityStorageError("conflict");
        updated.inferenceIds = [
          ...new Set(updated.inferenceLinks.map((link) => link.inferenceId)),
        ];
      },
      "state firstRenderedAt endedAt inferenceLinks finalDisplayRevision completeness missingReasons",
      receipt
    );
  }

  async completeInference(
    token: ICollectionToken,
    id: string,
    patch: Partial<
      Pick<
        IInferenceRecord,
        | "finishedAt"
        | "elapsedMs"
        | "status"
        | "errorCode"
        | "httpStatus"
        | "rawProbabilities"
        | "acceptedProbabilities"
        | "probabilityTransform"
        | "confidence"
        | "inputTokens"
        | "providerLatencyMs"
        | "resolvedModel"
        | "providerRequestId"
      >
    >,
    receipt?: IActivityReceipt
  ): Promise<boolean> {
    return this.update(
      "predictions",
      id,
      token,
      patch,
      (previous, updated) => {
        if (
          previous.status !== "pending" &&
          JSON.stringify(previous) !== JSON.stringify(updated)
        )
          throw new ActivityStorageError("conflict");
      },
      "finishedAt elapsedMs status errorCode httpStatus rawProbabilities acceptedProbabilities probabilityTransform confidence inputTokens providerLatencyMs resolvedModel providerRequestId",
      receipt
    );
  }

  async completeOutcome(
    token: ICollectionToken,
    id: string,
    patch: Partial<
      Pick<
        IDecisionOutcome,
        | "activationStatus"
        | "activatedTabKey"
        | "activatedAt"
        | "failureCode"
        | "trainingEligibility"
        | "exclusionReasons"
        | "updatedAt"
      >
    >,
    receipt?: IActivityReceipt
  ): Promise<boolean> {
    return this.update(
      "outcomes",
      id,
      token,
      patch,
      (previous, updated) => {
        if (previous.activationStatus !== "pending") {
          const changesFact =
            previous.activationStatus !== updated.activationStatus ||
            previous.activatedTabKey !== updated.activatedTabKey ||
            previous.activatedAt !== updated.activatedAt ||
            previous.failureCode !== updated.failureCode;
          const upgradesLabel =
            updated.trainingEligibility !== previous.trainingEligibility &&
            updated.trainingEligibility !== "excluded";
          if (
            changesFact ||
            upgradesLabel ||
            updated.updatedAt < previous.updatedAt ||
            previous.exclusionReasons.some(
              (reason) => !updated.exclusionReasons.includes(reason)
            )
          )
            throw new ActivityStorageError("conflict");
        }
      },
      "activationStatus activatedTabKey activatedAt failureCode trainingEligibility exclusionReasons updatedAt",
      receipt
    );
  }

  async lockPresentation(
    token: ICollectionToken,
    key: [string, number],
    lockedAt: number,
    lockReason: "keyboard" | "pointer" | "scroll",
    receipt?: IActivityReceipt
  ): Promise<boolean> {
    return this.update(
      "presentations",
      key,
      token,
      { lockedAt, lockReason },
      (previous, updated) => {
        if (
          previous.lockedAt !== null &&
          (previous.lockedAt !== updated.lockedAt ||
            previous.lockReason !== updated.lockReason)
        )
          throw new ActivityStorageError("conflict");
      },
      "lockedAt lockReason",
      receipt
    );
  }

  private async update<S extends ActivityStore>(
    store: S,
    key: IActivityDatabase[S]["key"],
    token: ICollectionToken,
    patch: Partial<IActivityRecords[S]>,
    check: (
      previous: IActivityRecords[S],
      updated: IActivityRecords[S]
    ) => void,
    allowed: string,
    receipt?: IActivityReceipt
  ): Promise<boolean> {
    receipt = receipt && { ...receipt };
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    key = (Array.isArray(key) ? [...key] : key) as IActivityDatabase[S]["key"];
    patch = JSON.parse(JSON.stringify(patch)) as Partial<IActivityRecords[S]>;
    assertFields(patch, allowed);
    const db = await this.connection();
    const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      if (tokenStatus(control, token)) {
        await tx.done;
        return false;
      }
      const previous = await tx.objectStore(store).get(key);
      if (!previous) {
        await tx.done;
        return false;
      }
      const { __bytes, __mergedIds, ...original } = previous;
      const updated = {
        ...original,
        ...patch,
      } as unknown as IActivityRecords[S];
      check(original as unknown as IActivityRecords[S], updated);
      const clean = validateRecord(store, updated, this.limits);
      const stored = sized(clean);
      const usage = (await tx
        .objectStore("meta")
        .get("usage")) as IActivityUsage;
      if (receipt && (await applyReceipt(tx, receipt, usage))) {
        await tx.done;
        return false;
      }
      usage.logicalBytes += stored.__bytes - __bytes;
      if (store === "decisions") {
        usage.decisionBytesTotal += stored.__bytes - __bytes;
        const sample = usage.decisionSizeSample.find(
          (item) => item.decisionId === key
        );
        if (sample) sample.bytes = stored.__bytes;
      }
      usage.cleanupPending = true;
      usage.updatedAt = this.now();
      if (usage.logicalBytes > this.limits.maxBytes)
        throw new ActivityStorageError("capacity");
      await tx
        .objectStore(store)
        .put(stored as unknown as IActivityDatabase[S]["value"]);
      await tx.objectStore("meta").put(usage);
      await tx.done;
      await this.runMaintenance().catch((error) => {
        this.maintenanceFailure = storageError(error);
      });
      return true;
    } catch (error) {
      try {
        tx.abort();
      } catch {}
      await tx.done.catch(() => {});
      throw storageError(error);
    }
  }

  async get<S extends ActivityStore>(
    store: S,
    key: IActivityDatabase[S]["key"]
  ): Promise<IActivityRecords[S] | undefined> {
    if (!ACTIVITY_STORES.includes(store))
      throw new ActivityStorageError("invalid_record");
    const db = await this.connection();
    const stored = await db.get(store, key);
    if (!stored) return;
    const { __bytes, __mergedIds, ...record } = stored;
    return record as unknown as IActivityRecords[S];
  }

  /** Bounded decision scan. Cursor advances even when a sparse filter matches nothing. */
  async queryDiagnostics(
    request: IDiagnosticListRequest
  ): Promise<IDiagnosticList> {
    request = validateDiagnosticRequest(request);
    const { query, cursor: after } = request;
    const limit = request.limit || 30;
    const db = await this.connection();
    const tx = db.transaction([
      "meta",
      "decisions",
      "predictions",
      "presentations",
      "outcomes",
      "logs",
    ]);
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      const items: IDecisionSummary[] = [];
      let scanned = 0;
      let nextCursor: IDiagnosticList["nextCursor"] = null;
      const matches = async (record: IDecisionRecord) => {
        if (
          record.dataEpoch !== control.dataEpoch ||
          (query.from !== undefined && record.attemptedAt < query.from) ||
          (query.to !== undefined && record.attemptedAt > query.to) ||
          (after &&
            (record.attemptedAt > after.attemptedAt ||
              (record.attemptedAt === after.attemptedAt &&
                record.decisionId >= after.decisionId)))
        )
          return;
        const references = new Set(record.inferenceIds.slice(0, 8));
        record.inferenceLinks
          .slice(0, 8)
          .forEach((link) => references.add(link.inferenceId));
        if (query.inferenceId || query.code) {
          let reference = await tx
            .objectStore("presentations")
            .index("decisionInference")
            .openKeyCursor(
              IDBKeyRange.bound(
                [record.decisionId, ""],
                [record.decisionId, "\uffff"]
              ),
              "nextunique"
            );
          for (let scanned = 0; reference && scanned < 128; scanned++) {
            references.add((reference.key as [string, string])[1]);
            reference = await reference.continue();
          }
        }
        if (query.inferenceId && !references.has(query.inferenceId)) return;
        if (query.code) {
          const directLog = await tx
            .objectStore("logs")
            .index("decisionCode")
            .get([record.decisionId, query.code]);
          let codeMatches = directLog?.dataEpoch === control.dataEpoch;
          for (const id of references) {
            if (codeMatches) break;
            const prediction = await tx.objectStore("predictions").get(id);
            if (
              prediction?.dataEpoch === control.dataEpoch &&
              prediction.errorCode === query.code
            ) {
              codeMatches = true;
            } else {
              const inferenceLog = await tx
                .objectStore("logs")
                .index("inferenceCode")
                .get([id, query.code]);
              codeMatches = inferenceLog?.dataEpoch === control.dataEpoch;
            }
          }
          if (!codeMatches) return;
        }
        const outcome = await tx.objectStore("outcomes").get(record.decisionId);
        const current = record.contextSnapshot.current;
        items.push({
          decisionId: record.decisionId,
          attemptedAt: record.attemptedAt,
          trigger: record.trigger,
          state: record.state,
          title: typeof current?.title === "string" ? current.title : null,
          domain: typeof current?.domain === "string" ? current.domain : null,
          candidateCount: record.candidateCount,
          completeness: record.completeness,
          missingReasons: record.missingReasons
            .filter((reason) => typeof reason === "string")
            .slice(0, 32),
          outcome:
            outcome?.dataEpoch === control.dataEpoch ? outcome.kind : null,
          activationStatus:
            outcome?.dataEpoch === control.dataEpoch
              ? outcome.activationStatus
              : null,
        });
      };
      if (query.decisionId) {
        const record = await tx.objectStore("decisions").get(query.decisionId);
        if (record) {
          scanned++;
          await matches(record);
        }
      } else {
        const lower: [number, string] = [query.from ?? 0, ""];
        const upper: [number, string] =
          after && (query.to === undefined || after.attemptedAt <= query.to)
            ? [after.attemptedAt, after.decisionId]
            : [query.to ?? Number.MAX_SAFE_INTEGER, "\uffff"];
        if (upper[0] >= lower[0]) {
          const upperOpen =
            !!after &&
            upper[0] === after.attemptedAt &&
            upper[1] === after.decisionId;
          let cursor = await tx
            .objectStore("decisions")
            .index("attemptedId")
            .openCursor(
              IDBKeyRange.bound(lower, upper, false, upperOpen),
              "prev"
            );
          let last: IDiagnosticList["nextCursor"] = null;
          while (cursor && scanned < 200 && items.length < limit) {
            const record = cursor.value;
            scanned++;
            last = {
              attemptedAt: record.attemptedAt,
              decisionId: record.decisionId,
            };
            await matches(record);
            cursor = await cursor.continue();
          }
          nextCursor = cursor ? last : null;
        }
      }
      await tx.done;
      return { dataEpoch: control.dataEpoch, items, nextCursor, scanned };
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  /** One readonly snapshot, including expired references and limited replay evidence. */
  async getDiagnosticDetail(
    decisionId: string,
    dataEpoch: string
  ): Promise<IDiagnosticDetail | null> {
    diagnosticIdentifier(decisionId);
    diagnosticIdentifier(dataEpoch);
    const db = await this.connection();
    const tx = db.transaction([
      "meta",
      "decisions",
      "predictions",
      "presentations",
      "outcomes",
      "logs",
    ]);
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      if (dataEpoch !== control.dataEpoch)
        throw new ActivityStorageError("conflict");
      const stored = await tx.objectStore("decisions").get(decisionId);
      if (!stored || stored.dataEpoch !== dataEpoch) {
        await tx.done;
        return null;
      }
      const decision = diagnosticRecord("decisions", stored);
      const missing = new Set(decision.missingReasons);
      const storedOutcome = await tx.objectStore("outcomes").get(decisionId);
      const outcome =
        storedOutcome?.dataEpoch === dataEpoch
          ? diagnosticRecord("outcomes", storedOutcome)
          : null;
      const presentations: IPresentationRecord[] = [];
      const predictions: IInferenceRecord[] = [];
      const logs: IDiagnosticLog[] = [];
      let truncated = false;
      // Reserve bounded marker space while adding records one at a time. Avoid
      // materializing 128 full presentation snapshots before applying the budget.
      const maximumBytes = 2 * 1024 * 1024;
      let bytes = logicalBytes({
        dataEpoch,
        decision,
        predictions,
        presentations,
        outcome,
        logs,
        missing: [...missing],
        truncated,
      });
      const accept = <T>(items: T[], record: T) => {
        const extra = logicalBytes(record) + (items.length ? 1 : 0);
        if (bytes + extra > maximumBytes - 64 * 1024) {
          truncated = true;
          missing.add("detail_byte_budget");
          return false;
        }
        bytes += extra;
        items.push(record);
        return true;
      };
      const references = new Set(decision.inferenceIds);
      decision.inferenceLinks.forEach((link) =>
        references.add(link.inferenceId)
      );
      let reference = await tx
        .objectStore("presentations")
        .index("decisionInference")
        .openKeyCursor(
          IDBKeyRange.bound([decisionId, ""], [decisionId, "\uffff"]),
          "nextunique"
        );
      for (let scanned = 0; reference && scanned < 128; scanned++) {
        references.add((reference.key as [string, string])[1]);
        reference = await reference.continue();
      }
      for (const id of references) {
        const prediction = await tx.objectStore("predictions").get(id);
        if (prediction?.dataEpoch === dataEpoch) {
          if (
            !accept(predictions, diagnosticRecord("predictions", prediction))
          ) {
            missing.add("predictions_truncated");
            missing.add(`prediction_missing:${id}`);
          }
        } else missing.add(`prediction_missing:${id}`);
      }
      let presentationCursor = await tx
        .objectStore("presentations")
        .index("decisionId")
        .openCursor(decisionId);
      for (let scanned = 0; presentationCursor && scanned < 128; scanned++) {
        if (presentationCursor.value.dataEpoch === dataEpoch) {
          const presentation = diagnosticRecord(
            "presentations",
            presentationCursor.value
          );
          if (!accept(presentations, presentation)) {
            missing.add("presentations_truncated");
            missing.add(`presentation_missing:${presentation.displayRevision}`);
          }
        }
        presentationCursor = await presentationCursor.continue();
      }
      if (presentationCursor) {
        truncated = true;
        missing.add("presentations_truncated");
      }
      if (!outcome) missing.add("outcome_missing");
      if (!presentations.length) missing.add("presentation_missing");
      if (decision.snapshotTruncated)
        missing.add("candidate_snapshot_truncated");
      if (presentations.length) missing.add("rendered_list_only");
      if (presentations.some((p) => p.listTruncated))
        missing.add("rendered_list_truncated");
      for (const revision of [
        decision.finalDisplayRevision,
        outcome?.displayRevision,
      ]) {
        if (
          revision != null &&
          !presentations.some((p) => p.displayRevision === revision)
        )
          missing.add(`presentation_missing:${revision}`);
      }
      const target = outcome?.requestedTabKey;
      if (target) {
        if (!decision.candidates.some((c) => c.tabKey === target))
          missing.add("target_outside_snapshot");
        const knownIncluded = predictions.some((p) =>
          Object.values(p.criteriaSnapshot.tabKeys).includes(target)
        );
        if (!knownIncluded) {
          if (
            !predictions.length ||
            [...references].some(
              (id) => !predictions.some((p) => p.inferenceId === id)
            ) ||
            missing.has("presentations_truncated")
          ) {
            missing.add("target_model_membership_unknown");
          } else missing.add("target_outside_model_candidates");
        }
      }
      const logIds = new Set<string>();
      const addLogs = async (
        index: "decisionId" | "inferenceId",
        key: string
      ) => {
        let cursor = await tx.objectStore("logs").index(index).openCursor(key);
        while (cursor) {
          if (
            cursor.value.dataEpoch === dataEpoch &&
            !logIds.has(cursor.value.logId)
          ) {
            if (logs.length >= 200) {
              truncated = true;
              missing.add("logs_truncated");
              break;
            }
            logIds.add(cursor.value.logId);
            if (!accept(logs, diagnosticRecord("logs", cursor.value))) {
              missing.add("logs_truncated");
              break;
            }
          }
          cursor = await cursor.continue();
        }
      };
      await addLogs("decisionId", decisionId);
      for (const id of references) {
        if (missing.has("logs_truncated")) break;
        await addLogs("inferenceId", id);
      }
      logs.sort(
        (a, b) => a.occurredAt - b.occurredAt || a.logId.localeCompare(b.logId)
      );
      await tx.done;
      const result = {
        dataEpoch,
        decision,
        predictions,
        presentations,
        outcome,
        logs,
        missing: [...missing],
        truncated,
      };
      // The normal admission reserve covers markers. Retain this final guard so
      // larger historical marker sets can never exceed the response budget.
      while (
        logicalBytes(result) > maximumBytes &&
        (logs.length || presentations.length || predictions.length)
      ) {
        result.truncated = true;
        missing.add("detail_byte_budget");
        if (logs.length) {
          logs.pop();
          missing.add("logs_truncated");
        } else if (presentations.length) {
          const presentation = presentations.pop()!;
          missing.add("presentations_truncated");
          missing.add(`presentation_missing:${presentation.displayRevision}`);
        } else {
          const prediction = predictions.pop()!;
          missing.add("predictions_truncated");
          missing.add(`prediction_missing:${prediction.inferenceId}`);
          if (
            target &&
            !predictions.some((p) =>
              Object.values(p.criteriaSnapshot.tabKeys).includes(target)
            )
          ) {
            missing.delete("target_outside_model_candidates");
            missing.add("target_model_membership_unknown");
          }
        }
        result.missing = [...missing];
      }
      return result;
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  /** Logical bytes are approximate serialized record sizes, not physical IndexedDB usage. */
  async getDiagnosticStatus(): Promise<
    Pick<
      IDiagnosticStatus,
      | "control"
      | "usage"
      | "limits"
      | "earliestDecisionAt"
      | "averageDecisionBytes"
      | "p95DecisionBytes"
      | "maintenanceError"
    >
  > {
    const db = await this.connection();
    const tx = db.transaction(["meta", "decisions"]);
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      const usage = (await tx
        .objectStore("meta")
        .get("usage")) as IActivityUsage;
      const earliest = await tx
        .objectStore("decisions")
        .index("attemptedAt")
        .openKeyCursor();
      await tx.done;
      const samples = usage.decisionSizeSample
        .slice(0, 256)
        .map((sample) => sample.bytes)
        .sort((a, b) => a - b);
      return {
        control: pickScalars(
          control,
          "key schemaVersion dataEpoch collectionRevision collectionEnabled identityVersion createdAt updatedAt observationSeq"
        ) as unknown as IActivityControl,
        usage: {
          ...pickScalars(
            usage,
            "key logicalBytes updatedAt cleanupPending decisionBytesTotal producerCleanupCursor"
          ),
          counts: pickScalars(usage.counts, ACTIVITY_STORES.join(" ")),
          evicted: scalarMap(usage.evicted, "number", 64),
          decisionSizeSample: usage.decisionSizeSample
            .slice(0, 256)
            .map((sample) => pickScalars(sample, "decisionId bytes")),
        } as unknown as IActivityUsage,
        limits: { ...this.limits },
        earliestDecisionAt: earliest ? Number(earliest.key) : null,
        averageDecisionBytes: usage.counts.decisions
          ? usage.decisionBytesTotal / usage.counts.decisions
          : null,
        p95DecisionBytes: samples.length
          ? samples[Math.ceil(samples.length * 0.95) - 1]
          : null,
        maintenanceError: this.getMaintenanceError(),
      };
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  /** Primary-key checkpoints bound scans even when most retained records ended. */
  async getPendingPage(
    options: {
      decisionAfter?: string;
      predictionAfter?: string;
      limit?: number;
    } = {}
  ): Promise<{
    decisions: IDecisionRecord[];
    predictions: IInferenceRecord[];
    nextDecision: string | null;
    nextPrediction: string | null;
  }> {
    const db = await this.connection();
    const limit = Number.isFinite(options.limit)
      ? Math.max(1, Math.min(100, Math.floor(options.limit!)))
      : 100;
    const tx = db.transaction(["decisions", "predictions"]);
    void tx.done.catch(() => {});
    const decisions: IDecisionRecord[] = [];
    const predictions: IInferenceRecord[] = [];
    let decisionCursor = await tx
      .objectStore("decisions")
      .openCursor(
        options.decisionAfter
          ? IDBKeyRange.lowerBound(options.decisionAfter, true)
          : undefined
      );
    let decisionAfter: string | null = null;
    for (let scanned = 0; decisionCursor && scanned < limit; scanned++) {
      decisionAfter = decisionCursor.primaryKey;
      const { __bytes, __mergedIds, ...record } = decisionCursor.value;
      if (["attempted", "open", "finishing"].includes(record.state))
        decisions.push(record);
      decisionCursor = await decisionCursor.continue();
    }
    let predictionCursor = await tx
      .objectStore("predictions")
      .openCursor(
        options.predictionAfter
          ? IDBKeyRange.lowerBound(options.predictionAfter, true)
          : undefined
      );
    let predictionAfter: string | null = null;
    for (let scanned = 0; predictionCursor && scanned < limit; scanned++) {
      predictionAfter = predictionCursor.primaryKey;
      const { __bytes, __mergedIds, ...record } = predictionCursor.value;
      if (record.status === "pending") predictions.push(record);
      predictionCursor = await predictionCursor.continue();
    }
    await tx.done;
    return {
      decisions,
      predictions,
      nextDecision: decisionCursor ? decisionAfter : null,
      nextPrediction: predictionCursor ? predictionAfter : null,
    };
  }

  /** Backend management only: stop accepted work without permitting new collection. */
  async interruptPending(
    token: ICollectionToken,
    options: { decisionIds?: string[]; inferenceIds?: string[]; reason: string }
  ): Promise<boolean> {
    token = { ...token };
    const decisionIds = [...new Set(options.decisionIds || [])].slice(0, 100);
    const inferenceIds = [...new Set(options.inferenceIds || [])].slice(0, 100);
    const reason = options.reason;
    if (!/^[a-z][a-z_]{0,63}$/.test(reason))
      throw new ActivityStorageError("invalid_record");
    const db = await this.connection();
    const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
    void tx.done.catch(() => {});
    try {
      const control = (await tx
        .objectStore("meta")
        .get("control")) as IActivityControl;
      if (
        control.dataEpoch !== token.dataEpoch ||
        control.collectionRevision !== token.collectionRevision
      ) {
        await tx.done;
        return false;
      }
      const usage = (await tx
        .objectStore("meta")
        .get("usage")) as IActivityUsage;
      const now = this.now();
      const put = async <S extends "decisions" | "predictions" | "outcomes">(
        store: S,
        record: IActivityRecords[S],
        previous?: IActivityDatabase[S]["value"]
      ) => {
        const next = sized(validateRecord(store, record, this.limits));
        usage.logicalBytes += next.__bytes - (previous?.__bytes || 0);
        if (!previous) usage.counts[store]++;
        if (store === "decisions") {
          usage.decisionBytesTotal += next.__bytes - (previous?.__bytes || 0);
          const sample = usage.decisionSizeSample.find(
            (item) => item.decisionId === (record as IDecisionRecord).decisionId
          );
          if (sample) sample.bytes = next.__bytes;
        }
        await tx
          .objectStore(store)
          .put(next as unknown as IActivityDatabase[S]["value"]);
      };
      for (const id of decisionIds) {
        const previous = await tx.objectStore("decisions").get(id);
        if (!previous || previous.dataEpoch !== control.dataEpoch) continue;
        const outcome = await tx.objectStore("outcomes").get(id);
        if (
          outcome?.kind === "selection" &&
          outcome.activationStatus === "pending"
        ) {
          const { __bytes, __mergedIds, ...original } = outcome;
          await put(
            "outcomes",
            {
              ...original,
              activationStatus: "unknown",
              trainingEligibility: "excluded",
              exclusionReasons: [
                ...new Set([...original.exclusionReasons, reason]),
              ],
              updatedAt: now,
            },
            outcome
          );
        }
        if (!["attempted", "open", "finishing"].includes(previous.state))
          continue;
        const { __bytes, __mergedIds, ...record } = previous;
        await put(
          "decisions",
          {
            ...record,
            state: outcome?.kind === "selection" ? "ended" : "interrupted",
            endedAt: record.endedAt ?? outcome?.endedAt ?? now,
            completeness:
              outcome?.kind === "selection" ? "partial" : "interrupted",
            missingReasons: [
              ...new Set([...record.missingReasons, reason]),
            ].slice(0, 32),
          },
          previous
        );
        if (!outcome) {
          await put("outcomes", {
            recordVersion: 1,
            dataEpoch: control.dataEpoch,
            collectionRevision: control.collectionRevision,
            createdAt: now,
            decisionId: id,
            actionId: null,
            kind: "interrupted",
            reason: "unknown",
            requestedTabKey: null,
            requestedPageKey: null,
            confirmationMethod: null,
            displayRevision: record.finalDisplayRevision,
            displayedIndex: null,
            baselineIndex: null,
            requestedAt: null,
            elapsedMs: null,
            activationStatus: "not_applicable",
            activatedTabKey: null,
            activatedAt: null,
            failureCode: null,
            keyboardSteps: 0,
            pointerSelections: 0,
            scrollEvents: 0,
            trainingEligibility: "excluded",
            exclusionReasons: [reason],
            endedAt: now,
            updatedAt: now,
          });
        }
      }
      for (const id of inferenceIds) {
        const previous = await tx.objectStore("predictions").get(id);
        if (
          !previous ||
          previous.dataEpoch !== control.dataEpoch ||
          previous.status !== "pending"
        )
          continue;
        const { __bytes, __mergedIds, ...record } = previous;
        await put(
          "predictions",
          {
            ...record,
            status: "interrupted",
            errorCode: reason,
            finishedAt: now,
            elapsedMs: null,
          },
          previous
        );
      }
      if (usage.logicalBytes > this.limits.maxBytes)
        throw new ActivityStorageError("capacity");
      usage.updatedAt = now;
      usage.cleanupPending = true;
      await tx.objectStore("meta").put(usage);
      await tx.done;
      return true;
    } catch (error) {
      await abortTransaction(tx);
      throw storageError(error);
    }
  }

  async replaceHistoryPage(
    token: ICollectionToken,
    page: IHistoryPageImport
  ): Promise<boolean> {
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    page = { ...page, visits: page.visits.map((visit) => ({ ...visit })) };
    const written = await historyStorage.replaceHistoryPage(
      await this.connection(),
      this.limits,
      this.now(),
      token,
      page
    );
    if (written) {
      try {
        await this.runMaintenance();
      } catch {
        // The source window already committed; Diagnostics reports cleanup failure.
      }
    }
    return written;
  }

  async getHistoryState() {
    return historyStorage.getHistoryState(await this.connection());
  }

  async setHistoryState(
    token: ICollectionToken,
    state: IHistoryImportState
  ): Promise<boolean> {
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    state = { ...state, processedPageIds: state.processedPageIds.slice() };
    return historyStorage.setHistoryState(
      await this.connection(),
      this.limits,
      this.now(),
      token,
      state
    );
  }

  async deleteHistoryPages(
    token: ICollectionToken,
    pageKeys: string[]
  ): Promise<boolean> {
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    pageKeys = pageKeys.slice();
    return historyStorage.deleteHistoryPages(
      await this.connection(),
      this.limits,
      this.now(),
      token,
      pageKeys
    );
  }

  async clearHistoryData(token: ICollectionToken): Promise<boolean> {
    token = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    return historyStorage.deleteHistoryPages(
      await this.connection(),
      this.limits,
      this.now(),
      token,
      null
    );
  }

  async getHistorySummaries(limit = 20, asOf = this.now()) {
    return historyStorage.getHistorySummaries(
      await this.connection(),
      this.limits,
      limit,
      asOf
    );
  }

  async getHistoryStatus() {
    return historyStorage.getHistoryStatus(
      await this.connection(),
      this.limits
    );
  }

  async runMaintenance() {
    const db = await this.connection();
    try {
      const result = await maintainActivity(db, this.limits, this.now());
      this.maintenanceFailure = null;
      return result;
    } catch (error) {
      this.maintenanceFailure = storageError(error);
      throw this.maintenanceFailure;
    }
  }

  getMaintenanceError(): string | null {
    return this.maintenanceFailure?.code || null;
  }

  close(): void {
    this.database?.close();
    if (!this.database && this.opening)
      void this.opening.then(
        (db) => db.close(),
        () => {}
      );
    this.failure = new ActivityStorageError("unavailable");
  }
}

/** Remove only the previous foreground-time measurements, once per database. */
async function resetOldFocusedTime(db: ActivityDatabase): Promise<void> {
  const tx = db.transaction(["events", "meta"], "readwrite");
  void tx.done.catch(() => {});
  try {
    const meta = tx.objectStore("meta");
    if (await meta.get("activeTimeReset")) {
      await tx.done;
      return;
    }
    const usage = (await meta.get("usage")) as IActivityUsage;
    const ledger = (await meta.get("focusLedger")) as IFocusLedger | undefined;
    if (ledger) {
      usage.logicalBytes -= logicalBytes(ledger);
      await meta.delete("focusLedger");
    }
    let cursor = await tx.objectStore("events").openCursor();
    while (cursor) {
      const stored = cursor.value;
      if (stored.kind === "focus_interval") {
        usage.logicalBytes -= stored.__bytes;
        usage.counts.events--;
        const key = producerKey(stored.runtimeSessionId, stored.producerId);
        const producer = await meta.get(key);
        if (producer) {
          usage.logicalBytes -= logicalBytes(producer);
          await meta.delete(key);
        }
        await cursor.delete();
      } else if (stored.focusedDurationMs !== null) {
        const { __bytes, ...record } = stored;
        const clean = {
          ...record,
          focusedDurationMs: null,
          durationQuality: "unknown" as const,
        };
        const bytes = logicalBytes(clean);
        usage.logicalBytes += bytes - __bytes;
        await cursor.update({ ...clean, __bytes: bytes });
      }
      cursor = await cursor.continue();
    }
    usage.logicalBytes = Math.max(0, usage.logicalBytes);
    await meta.put(usage);
    await meta.put({ key: "activeTimeReset", version: 1 });
    await tx.done;
  } catch (error) {
    await abortTransaction(tx);
    throw error;
  }
}

export function emptyUsage(now: number): IActivityUsage {
  return {
    key: "usage",
    logicalBytes: 0,
    counts: {
      events: 0,
      pages: 0,
      decisions: 0,
      predictions: 0,
      presentations: 0,
      outcomes: 0,
      logs: 0,
      historyVisits: 0,
      historySummaries: 0,
    },
    evicted: {},
    updatedAt: now,
    cleanupPending: false,
    decisionBytesTotal: 0,
    decisionSizeSample: [],
    producerCleanupCursor: null,
  };
}

function createIdentitySecret(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
}

function tokenStatus(
  control: IActivityControl,
  token: ICollectionToken
): "stale" | "disabled" | undefined {
  if (
    control.dataEpoch !== token.dataEpoch ||
    control.collectionRevision !== token.collectionRevision
  )
    return "stale";
  if (!control.collectionEnabled) return "disabled";
}

function producerKey(session: string, producer: string) {
  return `producer:${session}:${producer}`;
}

async function updateProducer(
  tx: ActivityTransaction,
  event: Pick<
    IBehaviorEvent,
    "runtimeSessionId" | "producerId" | "producerSeq" | "receivedAt"
  >
): Promise<number> {
  const key = producerKey(event.runtimeSessionId, event.producerId);
  const previous = (await tx.objectStore("meta").get(key)) as
    | IProducerState
    | undefined;
  const previousBytes = previous ? logicalBytes(previous) : 0;
  const state: IProducerState = previous || {
    key,
    runtimeSessionId: event.runtimeSessionId,
    producerId: event.producerId,
    highestSeq: -1,
    contiguousSeq: -1,
    missingRanges: [],
    gapsTruncated: false,
    updatedAt: event.receivedAt,
  };
  const seq = event.producerSeq;
  if (seq > state.highestSeq + 1)
    state.missingRanges.push([state.highestSeq + 1, seq - 1]);
  state.missingRanges = state.missingRanges.flatMap(
    ([start, end]): [number, number][] => {
      if (seq < start || seq > end) return [[start, end]];
      const result: [number, number][] = [];
      if (start < seq) result.push([start, seq - 1]);
      if (seq < end) result.push([seq + 1, end]);
      return result;
    }
  );
  state.highestSeq = Math.max(state.highestSeq, seq);
  if (state.missingRanges.length > 128) {
    state.missingRanges = state.missingRanges.slice(0, 128);
    state.gapsTruncated = true;
  }
  // A truncated gap ledger cannot claim a contiguous watermark beyond its known prefix.
  const contiguous = state.missingRanges.length
    ? state.missingRanges[0][0] - 1
    : state.highestSeq;
  state.contiguousSeq = state.gapsTruncated
    ? Math.min(state.contiguousSeq, contiguous)
    : contiguous;
  state.updatedAt = Math.max(state.updatedAt, event.receivedAt);
  await tx.objectStore("meta").put(state);
  return logicalBytes(state) - previousBytes;
}

async function applyReceipt(
  tx: ActivityTransaction,
  receipt: IActivityReceipt,
  usage: IActivityUsage
): Promise<boolean> {
  if (
    [
      receipt.eventId,
      receipt.runtimeSessionId,
      receipt.producerId,
      receipt.decisionId,
    ].some(
      (value) => typeof value !== "string" || !value || value.length > 128
    ) ||
    !Number.isSafeInteger(receipt.producerSeq) ||
    receipt.producerSeq < 0 ||
    !Number.isFinite(receipt.receivedAt)
  )
    throw new ActivityStorageError("invalid_record");
  const key = producerKey(receipt.runtimeSessionId, receipt.producerId);
  const previous = (await tx.objectStore("meta").get(key)) as
    | IProducerState
    | undefined;
  if (previous && previous.source !== "receipt")
    throw new ActivityStorageError("conflict");
  const knownId = previous?.receiptIds?.find(
    (item) => item.eventId === receipt.eventId
  );
  const knownSeq = previous?.receiptIds?.find(
    (item) => item.seq === receipt.producerSeq
  );
  if (
    (knownId && knownId.seq !== receipt.producerSeq) ||
    (knownSeq && knownSeq.eventId !== receipt.eventId)
  )
    throw new ActivityStorageError("conflict");
  if (
    knownId ||
    (previous &&
      (receipt.producerSeq <= previous.contiguousSeq ||
        (!previous.gapsTruncated &&
          receipt.producerSeq <= previous.highestSeq &&
          !previous.missingRanges.some(
            ([first, last]) =>
              receipt.producerSeq >= first && receipt.producerSeq <= last
          ))))
  )
    return true;
  usage.logicalBytes += await updateProducer(tx, receipt);
  const updated = (await tx.objectStore("meta").get(key)) as IProducerState;
  const beforeBytes = logicalBytes(updated);
  updated.source = "receipt";
  updated.receiptIds = [
    ...(updated.receiptIds || []),
    { eventId: receipt.eventId, seq: receipt.producerSeq },
  ].slice(-256);
  updated.decisionIds = [
    ...new Set([...(updated.decisionIds || []), receipt.decisionId]),
  ].slice(-64);
  usage.logicalBytes += logicalBytes(updated) - beforeBytes;
  await tx.objectStore("meta").put(updated);
  return false;
}

export function sized<T>(record: T, mergedIds?: string[]): T & ISizedRecord {
  const payload = mergedIds ? { ...record, __mergedIds: mergedIds } : record;
  return { ...payload, __bytes: logicalBytes(payload) };
}

function recordKey(
  store: ActivityStore,
  record: IActivityRecords[ActivityStore]
): string | [string, number] {
  if (store === "presentations")
    return [
      (record as IPresentationRecord).decisionId,
      (record as IPresentationRecord).displayRevision,
    ];
  const fields = {
    events: "eventId",
    pages: "pageKey",
    decisions: "decisionId",
    predictions: "inferenceId",
    outcomes: "decisionId",
    logs: "logId",
    historyVisits: "visitKey",
    historySummaries: "pageKey",
  };
  return (record as unknown as Record<string, string>)[fields[store]];
}

function assertFields(value: object, fields: string): void {
  const allowed = new Set(fields.split(" "));
  if (Object.keys(value).some((key) => !allowed.has(key)))
    throw new ActivityStorageError("invalid_record");
}

function assertSafeTree(value: unknown, depth = 0): void {
  if (depth > 12) throw new ActivityStorageError("invalid_record");
  if (typeof value === "number" && !Number.isFinite(value))
    throw new ActivityStorageError("invalid_record");
  if (typeof value === "string" && value.length > 2048)
    throw new ActivityStorageError("invalid_record");
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint"
  )
    throw new ActivityStorageError("invalid_record");
  if (value && typeof value === "object") {
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      !Array.isArray(value)
    )
      throw new ActivityStorageError("invalid_record");
    for (const [key, child] of Object.entries(value)) {
      if (
        /^(?:url|pendingUrl|endpoint|headers|authorization|apiKey|key|body|html|message|payload|secret)$/i.test(
          key
        )
      )
        throw new ActivityStorageError("invalid_record");
      assertSafeTree(child, depth + 1);
    }
  }
}

function validateRecord<S extends ActivityStore>(
  store: S,
  record: IActivityRecords[S],
  limits: IActivityLimits
): IActivityRecords[S] {
  assertFields(record, `${BASE_FIELDS} ${RECORD_FIELDS[store]}`);
  assertSafeTree(record);
  if (
    record.recordVersion !== 1 ||
    !record.dataEpoch ||
    !Number.isSafeInteger(record.collectionRevision) ||
    record.collectionRevision < 0 ||
    !Number.isFinite(record.createdAt)
  )
    throw new ActivityStorageError("invalid_record");
  if (logicalBytes(record) > limits.maxRecordBytes)
    throw new ActivityStorageError("invalid_record");
  // Clone before the first await so a producer cannot mutate an accepted snapshot.
  const clean = JSON.parse(JSON.stringify(record)) as IActivityRecords[S];
  if (store === "events") {
    const event = clean as IBehaviorEvent;
    if (
      !event.eventId ||
      !event.runtimeSessionId ||
      !event.producerId ||
      !Number.isSafeInteger(event.producerSeq) ||
      event.producerSeq < 0
    )
      throw new ActivityStorageError("invalid_record");
  } else if (store === "pages") {
    validatePage(clean as IPageRecord);
  } else if (store === "decisions") {
    const decision = clean as IDecisionRecord;
    if (
      !decision.decisionId ||
      decision.candidates.length > 200 ||
      decision.inferenceLinks.length > 8 ||
      decision.candidateCount < decision.candidates.length
    )
      throw new ActivityStorageError("invalid_record");
    validateContext(decision.contextSnapshot);
    assertFields(decision.scope, "allWindows windowId");
    validateVersions(decision.versions);
    decision.candidates.forEach(validateCandidate);
    decision.inferenceIds = [
      ...new Set(decision.inferenceLinks.map((link) => link.inferenceId)),
    ];
    decision.inferenceLinks.forEach((link) =>
      assertFields(link, "inferenceId status cacheAgeMs displayRevision reason")
    );
  } else if (store === "predictions") {
    const prediction = clean as IInferenceRecord;
    if (
      !prediction.inferenceId ||
      prediction.stateSnapshot.candidates.length > 20 ||
      Object.keys(prediction.criteriaSnapshot.choices).length > 20 ||
      Object.keys(prediction.criteriaSnapshot.tabKeys).length > 20
    )
      throw new ActivityStorageError("invalid_record");
    validateVersions(prediction.versions);
    const state = prediction.stateSnapshot;
    assertFields(state, "current localTime recentVisits candidates");
    validateLocalTime(state.localTime);
    for (const page of [state.current, ...state.recentVisits]) {
      assertFields(page, "title domain");
      validatePage(page);
    }
    for (const candidate of state.candidates) {
      assertFields(candidate, `id title domain recentRank ${FEATURE_FIELDS}`);
      validatePage(candidate);
    }
    assertFields(prediction.criteriaSnapshot, "choices tabKeys");
    if (
      Object.values(prediction.criteriaSnapshot.choices).some(
        (choice) => typeof choice !== "string" || choice.length > 440
      ) ||
      Object.values(prediction.criteriaSnapshot.tabKeys).some(
        (key) => typeof key !== "string" || key.length > 128
      )
    )
      throw new ActivityStorageError("invalid_record");
    for (const text of [
      prediction.signature,
      prediction.contextKey,
      prediction.provider,
      prediction.requestedModel,
      prediction.resolvedModel,
      prediction.providerRequestId,
    ]) {
      if (text?.includes("://"))
        throw new ActivityStorageError("invalid_record");
    }
    validateProbabilities(prediction.rawProbabilities);
    validateProbabilities(prediction.acceptedProbabilities);
  } else if (store === "presentations") {
    const presentation = clean as IPresentationRecord;
    if (
      !presentation.decisionId ||
      presentation.orderedTabKeys.length > 200 ||
      !Number.isSafeInteger(presentation.displayRevision) ||
      presentation.displayRevision < 0
    )
      throw new ActivityStorageError("invalid_record");
    validateProbabilities(presentation.displayProbabilities);
  } else if (store === "logs") {
    const log = clean as IDiagnosticLog;
    assertFields(
      log.safeDetails,
      "httpStatus cacheAgeMs candidateCount elapsedMs attempt mismatch reason"
    );
    for (const [key, value] of Object.entries(log.safeDetails)) {
      if (
        [
          "httpStatus",
          "cacheAgeMs",
          "candidateCount",
          "elapsedMs",
          "attempt",
        ].includes(key)
          ? typeof value !== "number" || value < 0
          : typeof value !== "string" ||
            ![
              "owner",
              "epoch",
              "revision",
              "context",
              "sequence",
              "locked",
              "closed",
              "superseded",
              "context_changed",
              "deadline",
              "unavailable",
            ].includes(value)
      )
        throw new ActivityStorageError("invalid_record");
    }
    if (
      !/^[a-z][a-z0-9_]{0,63}$/i.test(log.code) ||
      logicalBytes(log.safeDetails) > limits.maxLogDetailsBytes
    )
      throw new ActivityStorageError("invalid_record");
  }
  return clean;
}

function validatePage(page: {
  title: string | null;
  domain: string | null;
}): void {
  if (
    page.title !== null &&
    (typeof page.title !== "string" || page.title.length > 180)
  )
    throw new ActivityStorageError("invalid_record");
  if (
    page.domain !== null &&
    (typeof page.domain !== "string" ||
      page.domain.length > 253 ||
      /[\s/:?#@]/.test(page.domain))
  )
    throw new ActivityStorageError("invalid_record");
}

function validateCandidate(
  candidate: IDecisionRecord["candidates"][number]
): void {
  assertFields(
    candidate,
    "tabKey pageKey title domain mruRank protectedReasons eligibleForPrediction eligibilityReason includedInModel criterionId features"
  );
  validatePage(candidate);
  assertFields(candidate.features, FEATURE_FIELDS);
}

function validateContext(context: IDecisionRecord["contextSnapshot"]): void {
  assertFields(context, "current localTime recentVisits mruTabKeys");
  validateLocalTime(context.localTime);
  if (context.recentVisits.length > 200)
    throw new ActivityStorageError("invalid_record");
  for (const page of [context.current, ...context.recentVisits]) {
    if (page) {
      assertFields(page, "pageKey title domain");
      validatePage(page);
    }
  }
}

function validateLocalTime(value: { hour: number; weekday: number }): void {
  assertFields(value, "hour weekday");
  if (
    !Number.isInteger(value.hour) ||
    value.hour < 0 ||
    value.hour > 23 ||
    !Number.isInteger(value.weekday) ||
    value.weekday < 0 ||
    value.weekday > 6
  )
    throw new ActivityStorageError("invalid_record");
}

function validateVersions(value: IDecisionRecord["versions"]): void {
  assertFields(
    value,
    "extensionVersion featureVersion policyVersion questionVersion identityVersion"
  );
  if (
    Object.values(value).some(
      (version) =>
        typeof version !== "string" || !/^[a-z0-9._-]{1,64}$/i.test(version)
    )
  )
    throw new ActivityStorageError("invalid_record");
}

function validateProbabilities(
  probabilities: Record<string, number> | null
): void {
  if (
    probabilities &&
    (Object.keys(probabilities).length > 200 ||
      Object.values(probabilities).some(
        (value) => typeof value !== "number" || value < 0 || value > 1
      ))
  )
    throw new ActivityStorageError("invalid_record");
}

function storageError(error: unknown): ActivityStorageError {
  if (error instanceof ActivityStorageError) return error;
  if (error instanceof DOMException && error.name === "QuotaExceededError")
    return new ActivityStorageError("quota");
  return new ActivityStorageError("unavailable");
}

async function abortTransaction(tx: {
  abort(): void;
  done: Promise<unknown>;
}): Promise<void> {
  try {
    tx.abort();
  } catch {
    /* A failed request may already have aborted it. */
  }
  await tx.done.catch(() => {});
}

function diagnosticIdentifier(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value)
  )
    throw new ActivityStorageError("invalid_record");
}

function validateDiagnosticRequest(
  value: IDiagnosticListRequest
): IDiagnosticListRequest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ActivityStorageError("invalid_record");
  assertFields(value, "query cursor limit");
  if (
    !value.query ||
    typeof value.query !== "object" ||
    Array.isArray(value.query)
  )
    throw new ActivityStorageError("invalid_record");
  assertFields(value.query, "from to decisionId inferenceId code");
  const { query, cursor, limit } = value;
  const timestamp = (time: unknown) => {
    if (typeof time !== "number" || !Number.isSafeInteger(time) || time < 0)
      throw new ActivityStorageError("invalid_record");
  };
  if (query.from !== undefined) timestamp(query.from);
  if (query.to !== undefined) timestamp(query.to);
  if (
    query.from !== undefined &&
    query.to !== undefined &&
    query.from > query.to
  )
    throw new ActivityStorageError("invalid_record");
  if (query.decisionId !== undefined) diagnosticIdentifier(query.decisionId);
  if (query.inferenceId !== undefined) diagnosticIdentifier(query.inferenceId);
  if (
    query.code !== undefined &&
    (typeof query.code !== "string" ||
      !/^[a-z][a-z0-9_]{0,63}$/i.test(query.code))
  )
    throw new ActivityStorageError("invalid_record");
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
  )
    throw new ActivityStorageError("invalid_record");
  if (cursor !== undefined) {
    if (!cursor || typeof cursor !== "object" || Array.isArray(cursor))
      throw new ActivityStorageError("invalid_record");
    assertFields(cursor, "attemptedAt decisionId");
    timestamp(cursor.attemptedAt);
    diagnosticIdentifier(cursor.decisionId);
    if (
      (query.from !== undefined && cursor.attemptedAt < query.from) ||
      (query.to !== undefined && cursor.attemptedAt > query.to)
    )
      throw new ActivityStorageError("invalid_record");
  }
  return {
    query: { ...query },
    ...(cursor ? { cursor: { ...cursor } } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

/** Read projections never spread stored objects, including their nested objects. */
function pickScalars(
  value: object,
  fields: string
): Record<string, string | number | boolean | null> {
  const source = value as Record<string, unknown>;
  const result: Record<string, string | number | boolean | null> = {};
  for (const key of fields.split(" ")) {
    const scalar = source[key];
    if (
      scalar === null ||
      typeof scalar === "string" ||
      typeof scalar === "boolean" ||
      (typeof scalar === "number" && Number.isFinite(scalar))
    )
      result[key] = scalar;
  }
  return result;
}

function scalarMap(
  value: object | null,
  kind: "string" | "number",
  limit = 200
): Record<string, string | number> | null {
  if (!value) return null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, scalar]) =>
          /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(key) &&
          !/^(?:url|pendingUrl|endpoint|headers|authorization|apiKey|key|body|html|message|payload|secret|constructor|prototype)$/i.test(
            key
          ) &&
          typeof scalar === kind &&
          (kind !== "number" || Number.isFinite(scalar))
      )
      .slice(0, limit)
  );
}

function diagnosticRecord<
  S extends "decisions" | "predictions" | "presentations" | "outcomes" | "logs"
>(store: S, value: IActivityRecords[S]): IActivityRecords[S] {
  const clean: Record<string, unknown> = pickScalars(
    value,
    `${BASE_FIELDS} ${RECORD_FIELDS[store]}`
  );
  const strings = (items: string[], limit = 200) =>
    items.filter((item) => typeof item === "string").slice(0, limit);
  const page = (item: object | null) =>
    item && pickScalars(item, "pageKey title domain");
  const versions = (item: object) =>
    pickScalars(
      item,
      "extensionVersion featureVersion policyVersion questionVersion identityVersion"
    );
  if (store === "decisions") {
    const decision = value as IDecisionRecord;
    clean.scope = pickScalars(decision.scope, "allWindows windowId");
    clean.pinnedTabKeys = strings(decision.pinnedTabKeys);
    clean.contextSnapshot = {
      current: page(decision.contextSnapshot.current),
      recentVisits: decision.contextSnapshot.recentVisits
        .slice(0, 200)
        .map(page),
      localTime: pickScalars(
        decision.contextSnapshot.localTime,
        "hour weekday"
      ),
      mruTabKeys: strings(decision.contextSnapshot.mruTabKeys),
    };
    clean.candidates = decision.candidates.slice(0, 200).map((candidate) => ({
      ...pickScalars(
        candidate,
        "tabKey pageKey title domain mruRank eligibleForPrediction eligibilityReason includedInModel criterionId"
      ),
      protectedReasons: strings(candidate.protectedReasons, 3),
      features: pickScalars(candidate.features, FEATURE_FIELDS),
    }));
    clean.versions = versions(decision.versions);
    clean.inferenceLinks = decision.inferenceLinks
      .slice(0, 8)
      .map((link) =>
        pickScalars(
          link,
          "inferenceId status cacheAgeMs displayRevision reason"
        )
      );
    clean.inferenceIds = strings(decision.inferenceIds, 8);
    clean.missingReasons = strings(decision.missingReasons, 32);
  } else if (store === "predictions") {
    const prediction = value as IInferenceRecord;
    clean.versions = versions(prediction.versions);
    clean.stateSnapshot = {
      current: page(prediction.stateSnapshot.current),
      localTime: pickScalars(
        prediction.stateSnapshot.localTime,
        "hour weekday"
      ),
      recentVisits: prediction.stateSnapshot.recentVisits
        .slice(0, 200)
        .map(page),
      candidates: prediction.stateSnapshot.candidates
        .slice(0, 20)
        .map((candidate) =>
          pickScalars(candidate, `id title domain recentRank ${FEATURE_FIELDS}`)
        ),
    };
    clean.criteriaSnapshot = {
      choices: scalarMap(prediction.criteriaSnapshot.choices, "string", 20),
      tabKeys: scalarMap(prediction.criteriaSnapshot.tabKeys, "string", 20),
    };
    clean.rawProbabilities = scalarMap(prediction.rawProbabilities, "number");
    clean.acceptedProbabilities = scalarMap(
      prediction.acceptedProbabilities,
      "number"
    );
  } else if (store === "presentations") {
    const presentation = value as IPresentationRecord;
    clean.orderedTabKeys = strings(presentation.orderedTabKeys);
    clean.protectedReasonsByTab = Object.fromEntries(
      Object.entries(presentation.protectedReasonsByTab)
        .filter(([key]) => /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(key))
        .slice(0, 200)
        .map(([key, reasons]) => [key, strings(reasons, 3)])
    );
    clean.displayProbabilities = scalarMap(
      presentation.displayProbabilities,
      "number"
    );
  } else if (store === "outcomes") {
    clean.exclusionReasons = strings(
      (value as IDecisionOutcome).exclusionReasons,
      32
    );
  } else if (store === "logs") {
    clean.safeDetails = pickScalars(
      (value as IDiagnosticLog).safeDetails,
      "httpStatus cacheAgeMs candidateCount elapsedMs attempt mismatch reason"
    );
  }
  return clean as unknown as IActivityRecords[S];
}
