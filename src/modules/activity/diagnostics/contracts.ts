import type {
  IActivityControl,
  IActivityLimits,
  IActivityUsage,
  IDecisionOutcome,
  IDecisionRecord,
  IDiagnosticLog,
  IInferenceRecord,
  IPresentationRecord,
} from "../contracts";

export interface IDiagnosticQuery {
  from?: number;
  to?: number;
  decisionId?: string;
  inferenceId?: string;
  code?: string;
}

export interface IDiagnosticCursor {
  attemptedAt: number;
  decisionId: string;
}

export interface IDiagnosticListRequest {
  query: IDiagnosticQuery;
  cursor?: IDiagnosticCursor;
  limit?: number;
}

export interface IDecisionSummary {
  decisionId: string;
  attemptedAt: number;
  trigger: IDecisionRecord["trigger"];
  state: IDecisionRecord["state"];
  title: string | null;
  domain: string | null;
  candidateCount: number;
  completeness: IDecisionRecord["completeness"];
  missingReasons: string[];
  outcome: IDecisionOutcome["kind"] | null;
  activationStatus: IDecisionOutcome["activationStatus"] | null;
}

export interface IDiagnosticList {
  dataEpoch: string;
  items: IDecisionSummary[];
  nextCursor: IDiagnosticCursor | null;
  scanned: number;
}

export interface IDiagnosticDetail {
  dataEpoch: string;
  decision: IDecisionRecord;
  predictions: IInferenceRecord[];
  presentations: IPresentationRecord[];
  outcome: IDecisionOutcome | null;
  logs: IDiagnosticLog[];
  missing: string[];
  truncated: boolean;
}

export interface IDiagnosticStatus {
  storage: { state: string; code: string | null };
  collection: { dropped: number; failures: number; code: string | null };
  control: IActivityControl | null;
  usage: IActivityUsage | null;
  limits: IActivityLimits | null;
  earliestDecisionAt: number | null;
  averageDecisionBytes: number | null;
  p95DecisionBytes: number | null;
  maintenanceError: string | null;
}

export type DiagnosticExportMode = "sharing" | "local";
export interface IDiagnosticExportRequest extends IDiagnosticListRequest {
  mode: DiagnosticExportMode;
  dataEpoch: string;
  exportId: string;
}

export interface IDiagnosticExportPage {
  dataEpoch: string;
  records: IDiagnosticDetail[];
  nextCursor: IDiagnosticCursor | null;
  scanned: number;
}

export type DiagnosticResponse<T> =
  | { ok: true; value: T }
  | { ok: false; code: "denied" | "invalid_request" | "unavailable" | "stale" };

export enum DiagnosticsMessage {
  GetDiagnosticsStatus = "GetDiagnosticsStatus",
  QueryDiagnostics = "QueryDiagnostics",
  GetDiagnosticDetail = "GetDiagnosticDetail",
  ExportDiagnosticsPage = "ExportDiagnosticsPage",
  ClearLearningData = "ClearLearningData",
}

export interface IDiagnosticsMessages {
  [DiagnosticsMessage.GetDiagnosticsStatus]: {
    type: DiagnosticsMessage.GetDiagnosticsStatus;
  };
  [DiagnosticsMessage.QueryDiagnostics]: {
    type: DiagnosticsMessage.QueryDiagnostics;
    request: IDiagnosticListRequest;
  };
  [DiagnosticsMessage.GetDiagnosticDetail]: {
    type: DiagnosticsMessage.GetDiagnosticDetail;
    decisionId: string;
    dataEpoch: string;
  };
  [DiagnosticsMessage.ExportDiagnosticsPage]: {
    type: DiagnosticsMessage.ExportDiagnosticsPage;
    request: IDiagnosticExportRequest;
  };
  [DiagnosticsMessage.ClearLearningData]: {
    type: DiagnosticsMessage.ClearLearningData;
    dataEpoch: string;
    confirmed: true;
  };
}

export interface IDiagnosticsResponses {
  [DiagnosticsMessage.GetDiagnosticsStatus]: DiagnosticResponse<IDiagnosticStatus>;
  [DiagnosticsMessage.QueryDiagnostics]: DiagnosticResponse<IDiagnosticList>;
  [DiagnosticsMessage.GetDiagnosticDetail]: DiagnosticResponse<IDiagnosticDetail | null>;
  [DiagnosticsMessage.ExportDiagnosticsPage]: DiagnosticResponse<IDiagnosticExportPage>;
  [DiagnosticsMessage.ClearLearningData]: DiagnosticResponse<{
    dataEpoch: string;
  }>;
}
