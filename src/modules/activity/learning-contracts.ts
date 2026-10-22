import type {
  IHistoryStorageStatus,
  IHistorySummary,
} from "./history/contracts";
import type { DiagnosticResponse } from "./diagnostics/contracts";

export interface ILearningOptions {
  localCollection: boolean;
  historyImport: boolean;
}

export interface ILearningStatus {
  dataEpoch: string;
  options: ILearningOptions;
  collectionEnabled: boolean;
  historyPermission: boolean;
  history: IHistoryStorageStatus;
  summaries: IHistorySummary[];
  readiness: Record<string, number>;
}

export enum LearningMessage {
  GetLearningStatus = "GetLearningStatus",
  SetLearningOptions = "SetLearningOptions",
  ContinueHistoryImport = "ContinueHistoryImport",
}

export interface ILearningMessages {
  [LearningMessage.GetLearningStatus]: {
    type: LearningMessage.GetLearningStatus;
  };
  [LearningMessage.SetLearningOptions]: {
    type: LearningMessage.SetLearningOptions;
    dataEpoch: string;
    options: ILearningOptions;
  };
  [LearningMessage.ContinueHistoryImport]: {
    type: LearningMessage.ContinueHistoryImport;
    dataEpoch: string;
  };
}

export interface ILearningResponses {
  [LearningMessage.GetLearningStatus]: DiagnosticResponse<ILearningStatus>;
  [LearningMessage.SetLearningOptions]: DiagnosticResponse<ILearningStatus>;
  [LearningMessage.ContinueHistoryImport]: DiagnosticResponse<ILearningStatus>;
}
