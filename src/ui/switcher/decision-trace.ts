import uuid from "../../platform/uuid";
import type { IDecisionOutcome } from "../../modules/activity/contracts";
import type {
  IDecisionProbe,
  IDecisionReceipt,
  IInteractionCounts,
  ISelectionTrace,
  ITraceAttempt,
  ITraceBinding,
  ITraceEnvelope,
} from "../../modules/activity/trace-contracts";

type IPresentation = Extract<IDecisionReceipt, { kind: "presentation" }>;
type IPresentationInput = Omit<
  IPresentation,
  keyof ITraceEnvelope | "kind" | "displayRevision"
>;
type IRejectedRanking = Extract<
  IDecisionReceipt,
  { kind: "ranking_not_applied" }
>;
type IEnd = Extract<IDecisionReceipt, { kind: "ended" }>;

interface IOptions {
  begin: (attempt: ITraceAttempt) => Promise<ITraceBinding | null>;
  record: (receipt: IDecisionReceipt) => Promise<boolean>;
  createId?: () => string;
  now?: () => number;
  monotonicNow?: () => number;
}

interface IOpening {
  decisionId: string;
  startedAt: number;
  binding: ITraceBinding | null;
  queue: IDecisionReceipt[];
  bindingPending: boolean;
  sending: boolean;
  terminal: boolean;
  displayRevision: number | null;
  presentations: number;
  pendingLock?: Extract<IDecisionReceipt, { kind: "lock" }>;
  locked: boolean;
  counts: IInteractionCounts;
  discarded: boolean;
}

/** Local facts only. Delivery never gates display, locking or browser actions. */
export function createDecisionTrace(options: IOptions) {
  const createId = options.createId || uuid;
  const now = options.now || Date.now;
  const monotonicNow = options.monotonicNow || (() => performance.now());
  const producerId = createId();
  let producerSeq = 0;
  let opening: IOpening | undefined;
  const openings = new Map<string, IOpening>();

  function envelope(state: IOpening): ITraceEnvelope {
    return {
      decisionId: state.decisionId,
      producerId,
      eventId: createId(),
      producerSeq: producerSeq++,
      occurredAt: now(),
      elapsedMs: Math.max(0, monotonicNow() - state.startedAt),
      token: state.binding
        ? {
            dataEpoch: state.binding.dataEpoch,
            collectionRevision: state.binding.collectionRevision,
          }
        : null,
    };
  }

  async function pump(state: IOpening): Promise<void> {
    if (state.sending || state.bindingPending || state.discarded) return;
    if (!state.binding) {
      state.queue.length = 0;
      return;
    }
    state.sending = true;
    try {
      while (state.queue.length && !state.discarded) {
        const receipt = state.queue.shift()!;
        receipt.token = {
          dataEpoch: state.binding.dataEpoch,
          collectionRevision: state.binding.collectionRevision,
        };
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await options.record(receipt);
            break;
          } catch {
            // Retry the same fact once. Browser actions are never replayed here.
          }
        }
      }
    } finally {
      state.sending = false;
    }
  }

  function enqueue(state: IOpening, receipt: IDecisionReceipt) {
    // Missing producer sequences remain visible when the bounded queue overflows.
    if (state.discarded || state.queue.length >= 256) return;
    state.queue.push(receipt);
    void pump(state);
  }

  async function bind(state: IOpening, attempt: ITraceAttempt) {
    try {
      for (let retry = 0; retry < 2; retry++) {
        if (state.discarded) break;
        try {
          const binding = await options.begin(attempt);
          state.binding =
            binding?.decisionId === state.decisionId ? binding : null;
          break;
        } catch {
          // A lost acknowledgement reuses the original attempt and producer ID.
        }
      }
    } finally {
      state.bindingPending = false;
      void pump(state);
    }
  }

  const safe = <T>(operation: () => T): T | undefined => {
    try {
      return operation();
    } catch {
      // A replaced extension context must never break the local interaction.
      return undefined;
    }
  };

  return {
    begin(decisionId: string, trigger: ITraceAttempt["trigger"]) {
      safe(() => {
        if (opening?.decisionId === decisionId) return;
        const state: IOpening = {
          decisionId,
          startedAt: monotonicNow(),
          binding: null,
          queue: [],
          bindingPending: true,
          sending: false,
          terminal: false,
          displayRevision: null,
          presentations: 0,
          locked: false,
          counts: { keyboardSteps: 0, pointerSelections: 0, scrollEvents: 0 },
          discarded: false,
        };
        opening = state;
        openings.set(decisionId, state);
        if (openings.size > 4) {
          const oldest = openings.values().next().value as IOpening;
          oldest.discarded = true;
          oldest.queue.length = 0;
          openings.delete(oldest.decisionId);
        }
        const first = envelope(state);
        void bind(state, {
          decisionId,
          trigger,
          producerId,
          eventId: first.eventId,
          producerSeq: first.producerSeq,
          occurredAt: first.occurredAt,
        });
      });
    },
    presentation(input: IPresentationInput) {
      safe(() => {
        const state = opening;
        if (!state || state.terminal) return;
        if (state.presentations >= 128) {
          state.displayRevision = null;
          return;
        }
        const ids = input.orderedTabIds.slice(0, 200);
        const retained = new Set(ids.map(String));
        state.displayRevision = state.presentations++;
        enqueue(state, {
          ...envelope(state),
          ...input,
          kind: "presentation",
          displayRevision: state.displayRevision,
          orderedTabIds: ids,
          selectedTabId:
            input.selectedTabId !== null && ids.includes(input.selectedTabId)
              ? input.selectedTabId
              : null,
          protectedReasonsByTab: Object.fromEntries(
            Object.entries(input.protectedReasonsByTab)
              .filter(([id]) => retained.has(id))
              .map(([id, roles]) => [id, roles.slice()])
          ),
          displayProbabilities: Object.fromEntries(
            Object.entries(input.displayProbabilities).filter(
              ([id]) =>
                retained.has(id) && !input.protectedReasonsByTab[id]?.length
            )
          ),
          rankingTrace: { ...input.rankingTrace },
          listTruncated:
            input.listTruncated || input.orderedTabIds.length > 200,
        });
        if (state.pendingLock) {
          enqueue(state, state.pendingLock);
          state.pendingLock = undefined;
        }
      });
    },
    lock(reason: "keyboard" | "pointer" | "scroll") {
      safe(() => {
        const state = opening;
        if (!state || state.terminal || state.locked) return;
        state.locked = true;
        const receipt = {
          ...envelope(state),
          kind: "lock" as const,
          displayRevision: state.displayRevision ?? 0,
          reason,
        };
        if (state.displayRevision === null) state.pendingLock = receipt;
        else enqueue(state, receipt);
      });
    },
    count(kind: keyof IInteractionCounts) {
      const state = opening;
      if (state && !state.terminal)
        state.counts[kind] = Math.min(1_000_000, state.counts[kind] + 1);
    },
    rejectedRanking(
      rankingTrace: IRejectedRanking["rankingTrace"],
      reason: IRejectedRanking["reason"],
      decisionId?: string
    ) {
      safe(() => {
        const state = decisionId ? openings.get(decisionId) : opening;
        if (!state) return;
        enqueue(state, {
          ...envelope(state),
          kind: "ranking_not_applied",
          rankingTrace: { ...rankingTrace },
          reason,
          displayRevision: state.displayRevision,
        });
      });
    },
    selection(
      targetTabId: number,
      confirmationMethod: ISelectionTrace["confirmationMethod"],
      displayedIndex: number | null
    ): ISelectionTrace | undefined {
      return safe(() => {
        const state = opening;
        if (!state || state.terminal) return;
        state.terminal = true;
        const selection: ISelectionTrace = {
          ...envelope(state),
          ...state.counts,
          actionId: createId(),
          targetTabId,
          confirmationMethod,
          displayRevision: state.displayRevision,
          displayedIndex:
            state.displayRevision === null ? null : displayedIndex,
        };
        const receipt = { ...selection, kind: "selection" as const };
        // Give the caller's immediate SWITCH_TAB send priority over telemetry.
        queueMicrotask(() => enqueue(state, receipt));
        return selection;
      });
    },
    end(outcome: IEnd["outcome"], reason: IDecisionOutcome["reason"]) {
      safe(() => {
        const state = opening;
        if (!state || state.terminal) return;
        state.terminal = true;
        enqueue(state, {
          ...envelope(state),
          ...state.counts,
          kind: "ended",
          outcome,
          reason,
          displayRevision: state.displayRevision,
        });
      });
    },
    action(action: "grouping" | "undo_grouping", succeeded: boolean) {
      safe(() => {
        const state = opening;
        if (!state || state.terminal) return;
        enqueue(state, {
          ...envelope(state),
          kind: "action",
          action,
          succeeded,
        });
      });
    },
    probe(): IDecisionProbe {
      return {
        decisionId: opening?.decisionId || null,
        producerId,
        isOpen: !!opening && !opening.terminal,
        displayRevision: opening?.displayRevision ?? null,
        token: opening?.binding
          ? {
              dataEpoch: opening.binding.dataEpoch,
              collectionRevision: opening.binding.collectionRevision,
            }
          : null,
      };
    },
  };
}
