import type {
  IHistoryImportState,
  IHistoryPageSummary,
  IHistoryVisit,
} from "./history/contracts";
import type { IFocusLedger } from "./focus/contracts";

/** Local learning records. None of these contracts contain credentials or URLs. */
export interface ICollectionToken {
  dataEpoch: string;
  collectionRevision: number;
}

export interface IRecordVersions {
  extensionVersion: string;
  featureVersion: string;
  policyVersion: string;
  questionVersion: string;
  identityVersion: string;
}

export interface IActivityRecord {
  recordVersion: 1;
  dataEpoch: string;
  collectionRevision: number;
  createdAt: number;
}

export interface IBehaviorEvent extends IActivityRecord {
  eventId: string;
  kind:
    | "tab_created"
    | "activated"
    | "navigated"
    | "closed"
    | "replaced"
    | "window_focus"
    | "window_blur"
    | "focus_interval";
  runtimeSessionId: string;
  workerRunId: string;
  producerId: string;
  producerSeq: number;
  occurredAt: number;
  receivedAt: number;
  timeQuality: "source" | "estimated";
  tabKey: string | null;
  pageKey: string | null;
  windowId: number | null;
  previousTabKey: string | null;
  previousPageKey: string | null;
  activationCause:
    | "popup_confirm"
    | "extension_action"
    | "browser_unknown"
    | "close_followup"
    | "restore"
    | "unknown";
  relatedDecisionId: string | null;
  actionId: string | null;
  focusedDurationMs: number | null;
  durationQuality: "estimated" | "unknown";
  navigationKind: "document" | "same_document" | "unknown" | null;
  eligibilityVersion: string;
}

export interface IPageRecord extends IActivityRecord {
  pageKey: string;
  identityVersion: string;
  title: string;
  domain: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

export type ProtectedReason = "pinned" | "current" | "previous";
export interface IPageSnapshot {
  pageKey: string | null;
  title: string | null;
  domain: string | null;
}

/** Versioned numeric/relationship features; no arbitrary page or message payload. */
export interface IActivityFeatures {
  domainVisits: number | null;
  minutesSinceDomainVisit: number | null;
  transitionsFromCurrentDomain: number | null;
  relationshipToCurrent:
    | "parent"
    | "child"
    | "ancestor"
    | "descendant"
    | "sibling"
    | "related"
    | "unknown";
  openerDistance: number | null;
  tabVisits: number | null;
  minutesSinceTabVisit: number | null;
  transitionsFromCurrentTab: number | null;
  transitionsToCurrentTab: number | null;
}

export interface ICandidateSnapshot extends IPageSnapshot {
  tabKey: string;
  mruRank: number;
  protectedReasons: ProtectedReason[];
  eligibleForPrediction: boolean;
  eligibilityReason: "eligible" | "excluded" | "unknown";
  includedInModel: boolean;
  criterionId: string | null;
  features: IActivityFeatures;
}

export interface IContextSnapshot {
  current: IPageSnapshot | null;
  recentVisits: IPageSnapshot[];
  localTime: { hour: number; weekday: number };
  mruTabKeys: string[];
}

export interface IInferenceLink {
  inferenceId: string;
  status: "requested" | "delivered" | "applied" | "not_applied" | "missing";
  cacheAgeMs: number | null;
  displayRevision: number | null;
  reason:
    | "locked"
    | "closed"
    | "superseded"
    | "context_changed"
    | "deadline"
    | "missing"
    | null;
}

export interface IDecisionRecord extends IActivityRecord {
  decisionId: string;
  runtimeSessionId: string;
  ownerTabKey: string | null;
  ownerDocumentId: string | null;
  trigger: "shortcut" | "pinch" | "hold";
  attemptedAt: number;
  firstRenderedAt: number | null;
  endedAt: number | null;
  state: "attempted" | "open" | "finishing" | "ended" | "interrupted";
  scope: { allWindows: boolean; windowId: number | null };
  currentTabKey: string | null;
  previousTabKey: string | null;
  pinnedTabKeys: string[];
  contextSnapshot: IContextSnapshot;
  candidates: ICandidateSnapshot[];
  candidateCount: number;
  snapshotTruncated: boolean;
  asOfObservationSeq: number;
  versions: IRecordVersions;
  inferenceLinks: IInferenceLink[];
  inferenceIds: string[];
  finalDisplayRevision: number | null;
  completeness: "complete" | "partial" | "interrupted";
  missingReasons: string[];
}

export interface IInferenceRecord extends IActivityRecord {
  inferenceId: string;
  source: "remote" | "local" | "heuristic";
  trigger: "prefetch" | "popup_miss" | "shadow";
  provider: string | null;
  requestedModel: string | null;
  resolvedModel: string | null;
  providerRequestId: string | null;
  configRevision: number;
  contextKey: string;
  signature: string;
  versions: IRecordVersions;
  startedAt: number;
  finishedAt: number | null;
  elapsedMs: number | null;
  stateSnapshot: {
    current: { title: string; domain: string };
    localTime: { hour: number; weekday: number };
    recentVisits: { title: string; domain: string }[];
    candidates: ({
      id: string;
      title: string;
      domain: string;
      recentRank: number;
    } & Partial<IActivityFeatures>)[];
  };
  criteriaSnapshot: {
    choices: Record<string, string>;
    tabKeys: Record<string, string>;
  };
  status: "pending" | "succeeded" | "failed" | "aborted" | "interrupted";
  errorCode: string | null;
  httpStatus: number | null;
  rawProbabilities: Record<string, number> | null;
  acceptedProbabilities: Record<string, number> | null;
  probabilityTransform: "none" | "rounding_normalized" | "invalid";
  confidence: number | null;
  inputTokens: number | null;
  providerLatencyMs: number | null;
}

export interface IPresentationRecord extends IActivityRecord {
  decisionId: string;
  displayRevision: number;
  reason: "initial" | "ranking_applied" | "tab_removed" | "pin_changed";
  renderedAt: number;
  receivedAt: number;
  elapsedMs: number;
  orderedTabKeys: string[];
  selectedTabKey: string | null;
  selectedIndex: number | null;
  protectedReasonsByTab: Record<string, ProtectedReason[]>;
  inferenceId: string | null;
  rankingSource: "remote" | "local" | "heuristic" | "none";
  cacheAgeMs: number | null;
  displayProbabilities: Record<string, number>;
  lockedAt: number | null;
  lockReason: "keyboard" | "pointer" | "scroll" | null;
  renderedCount: number;
  listTruncated: boolean;
  visibilityScope: "rendered_list";
}

export interface IDecisionOutcome extends IActivityRecord {
  decisionId: string;
  actionId: string | null;
  kind: "selection" | "cancelled" | "interrupted" | "action" | "open_failed";
  reason:
    | "confirm"
    | "escape"
    | "outside"
    | "pointer_leave"
    | "timeout"
    | "blur"
    | "hidden"
    | "pagehide"
    | "outward_pinch"
    | "create_tab"
    | "grouping"
    | "unknown";
  requestedTabKey: string | null;
  requestedPageKey: string | null;
  confirmationMethod: "enter" | "space" | "click" | "modifier_release" | null;
  displayRevision: number | null;
  displayedIndex: number | null;
  baselineIndex: number | null;
  requestedAt: number | null;
  elapsedMs: number | null;
  activationStatus:
    | "not_applicable"
    | "pending"
    | "observed"
    | "already_current"
    | "failed"
    | "unknown";
  activatedTabKey: string | null;
  activatedAt: number | null;
  failureCode: string | null;
  keyboardSteps: number;
  pointerSelections: number;
  scrollEvents: number;
  trainingEligibility: "eligible" | "excluded" | "pending";
  exclusionReasons: string[];
  endedAt: number;
  updatedAt: number;
}

export interface ISafeLogDetails {
  httpStatus?: number;
  cacheAgeMs?: number;
  candidateCount?: number;
  elapsedMs?: number;
  attempt?: number;
  mismatch?: "owner" | "epoch" | "revision" | "context" | "sequence";
  reason?:
    | "locked"
    | "closed"
    | "superseded"
    | "context_changed"
    | "deadline"
    | "unavailable";
}

export interface IDiagnosticLog extends IActivityRecord {
  logId: string;
  level: "debug" | "info" | "warn" | "error";
  component: "activity" | "switcher" | "ranking" | "tabs";
  event:
    | "storage"
    | "prediction"
    | "presentation"
    | "selection"
    | "activation"
    | "recovery";
  occurredAt: number;
  receivedAt: number;
  runtimeSessionId: string;
  workerRunId: string;
  decisionId: string | null;
  inferenceId: string | null;
  displayRevision: number | null;
  actionId: string | null;
  code: string;
  safeDetails: ISafeLogDetails;
  repeatCount: number;
  lastOccurredAt: number;
}

export interface IActivityControl extends ICollectionToken {
  key: "control";
  schemaVersion: 1;
  collectionEnabled: boolean;
  identityVersion: "1";
  createdAt: number;
  updatedAt: number;
  observationSeq: number;
}

export interface IProducerState {
  key: string;
  runtimeSessionId: string;
  producerId: string;
  highestSeq: number;
  contiguousSeq: number;
  missingRanges: [number, number][];
  gapsTruncated: boolean;
  updatedAt: number;
  source?: "receipt";
  receiptIds?: { eventId: string; seq: number }[];
  decisionIds?: string[];
}

export interface IActivityReceipt {
  eventId: string;
  runtimeSessionId: string;
  producerId: string;
  producerSeq: number;
  decisionId: string;
  receivedAt: number;
  occurredAt?: number;
}

export interface IActivityConfigRevision {
  key: "configRevision";
  revision: number;
  updatedAt: number;
}

export interface IActivityUsage {
  key: "usage";
  logicalBytes: number;
  counts: Record<ActivityStore, number>;
  evicted: Record<string, number>;
  updatedAt: number;
  cleanupPending: boolean;
  decisionBytesTotal: number;
  decisionSizeSample: { decisionId: string; bytes: number }[];
  producerCleanupCursor: string | null;
}

export interface IIdentityRecord {
  key: "identity";
  dataEpoch: string;
  identityVersion: "1";
  secret: CryptoKey;
}

export type ActivityMeta =
  | IFocusLedger
  | { key: "activeTimeReset"; version: 1 }
  | IActivityControl
  | IIdentityRecord
  | IProducerState
  | IActivityUsage
  | IActivityConfigRevision
  | IHistoryImportState;
export interface IActivityRecords {
  events: IBehaviorEvent;
  pages: IPageRecord;
  decisions: IDecisionRecord;
  predictions: IInferenceRecord;
  presentations: IPresentationRecord;
  outcomes: IDecisionOutcome;
  logs: IDiagnosticLog;
  historyVisits: IHistoryVisit;
  historySummaries: IHistoryPageSummary;
}
export type ActivityStore = keyof IActivityRecords;
export type IActivityBatch = { [S in ActivityStore]?: IActivityRecords[S][] };

export interface IActivityLimits {
  rawAgeMs: number;
  logAgeMs: number;
  maxEvents: number;
  maxDecisions: number;
  maxPredictions: number;
  maxLogs: number;
  maxPages: number;
  maxHistoryVisits: number;
  maxHistorySummaries: number;
  historySummaryAgeMs: number;
  maxBytes: number;
  maxRecordBytes: number;
  maxLogDetailsBytes: number;
  cleanupBatchSize: number;
}

export interface IWriteResult {
  status: "written" | "stale" | "disabled";
  inserted: number;
  duplicates: number;
  observationSeq: number;
  maintenanceError?: string;
  receiptDuplicate?: boolean;
}

export interface IMaintenanceResult {
  deleted: number;
  pending: boolean;
  logicalBytes: number;
  decisions: number;
  earliestDecisionAt: number | null;
  averageDecisionBytes: number | null;
  p95DecisionBytes: number | null;
  evicted: Record<string, number>;
}
