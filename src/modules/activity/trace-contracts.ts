import type {
  ICollectionToken,
  IDecisionOutcome,
  IInferenceLink,
  IPresentationRecord,
  ProtectedReason,
} from "./contracts";
import type { IRankingInput, IRankingPlan } from "../ranking/policy";

/** Only bounded interaction facts cross the content/background boundary. */
export interface ITraceAttempt {
  decisionId: string;
  producerId: string;
  eventId: string;
  producerSeq: number;
  occurredAt: number;
  trigger: "shortcut" | "pinch" | "hold";
}

export interface ITraceBinding extends ICollectionToken {
  decisionId: string;
}

export interface IInferenceTrace {
  inferenceId: string | null;
  source: "remote" | "local" | "heuristic" | "none";
  cacheAgeMs: number | null;
}

export interface ITraceEnvelope {
  decisionId: string;
  producerId: string;
  eventId: string;
  producerSeq: number;
  occurredAt: number;
  elapsedMs: number;
  token: ICollectionToken | null;
}

export interface IInteractionCounts {
  keyboardSteps: number;
  pointerSelections: number;
  scrollEvents: number;
}

export interface ISelectionTrace extends ITraceEnvelope, IInteractionCounts {
  actionId: string;
  targetTabId: number;
  confirmationMethod: NonNullable<IDecisionOutcome["confirmationMethod"]>;
  displayRevision: number | null;
  displayedIndex: number | null;
}

export type IDecisionReceipt = ITraceEnvelope &
  (
    | {
        kind: "presentation";
        displayRevision: number;
        reason: IPresentationRecord["reason"];
        orderedTabIds: number[];
        selectedTabId: number | null;
        protectedReasonsByTab: Record<string, ProtectedReason[]>;
        displayProbabilities: Record<string, number>;
        rankingTrace: IInferenceTrace;
        renderedCount: number;
        listTruncated: boolean;
      }
    | {
        kind: "lock";
        displayRevision: number;
        reason: "keyboard" | "pointer" | "scroll";
      }
    | {
        kind: "ranking_not_applied";
        displayRevision: number | null;
        rankingTrace: IInferenceTrace;
        reason: NonNullable<IInferenceLink["reason"]>;
      }
    | ({
        kind: "ended";
        outcome: Exclude<IDecisionOutcome["kind"], "selection">;
        reason: IDecisionOutcome["reason"];
        displayRevision: number | null;
      } & IInteractionCounts)
    | {
        kind: "action";
        action: "grouping" | "undo_grouping";
        succeeded: boolean;
      }
    | ({ kind: "selection" } & ISelectionTrace)
  );

/** Backend-only transient input. URLs never enter persisted trace records. */
export interface IDecisionContext {
  input: IRankingInput;
  plan?: IRankingPlan;
  rankingTrace: IInferenceTrace;
  tabProbabilities: Record<string, number>;
  tabVisitRanks: Record<string, number>;
  allWindows: boolean;
  windowId: number | null;
}

export interface IDecisionProbe {
  decisionId: string | null;
  producerId: string;
  isOpen: boolean;
  displayRevision: number | null;
  token: ICollectionToken | null;
}

export enum ActivityMessage {
  BeginDecision = "BeginDecision",
  RecordDecision = "RecordDecision",
  ProbeDecision = "ProbeDecision",
}

export function beginDecision(attempt: ITraceAttempt) {
  return { type: ActivityMessage.BeginDecision, attempt } as const;
}

export function recordDecision(receipt: IDecisionReceipt) {
  return { type: ActivityMessage.RecordDecision, receipt } as const;
}

export function probeDecision() {
  return { type: ActivityMessage.ProbeDecision } as const;
}

export interface IActivityMessages {
  [ActivityMessage.BeginDecision]: ReturnType<typeof beginDecision>;
  [ActivityMessage.RecordDecision]: ReturnType<typeof recordDecision>;
  [ActivityMessage.ProbeDecision]: ReturnType<typeof probeDecision>;
}

export interface IActivityResponses {
  [ActivityMessage.BeginDecision]: ITraceBinding | null;
  [ActivityMessage.RecordDecision]: boolean;
  [ActivityMessage.ProbeDecision]: IDecisionProbe;
}
