import type { IDiagnosticDetail } from "../activity/diagnostics/contracts";

export interface IEvaluationRecord {
  detail: IDiagnosticDetail;
  mode: "sharing" | "local";
  exportedAt: number;
}

export interface IRankMetrics {
  samples: number;
  top1: number | null;
  top3: number | null;
  mrr: number | null;
}

export interface IRateMetric {
  numerator: number;
  denominator: number;
  rate: number | null;
}

export interface IDistribution {
  samples: number;
  p50: number | null;
  p95: number | null;
}

export interface IEvaluationMetrics {
  decisions: number;
  confirmedSelections: number;
  protectedTargets: IRateMetric;
  protectedReasons: Record<string, number>;
  actualOrdinary: IRankMetrics;
  mruOrdinary: IRankMetrics;
  pairedActualOrdinary: IRankMetrics;
  pairedMruOrdinary: IRankMetrics;
  modelPoolRecall: IRateMetric;
  modelPoolSizes: Record<string, number>;
  modelOrdinaryConditional: IRankMetrics;
  modelOrdinaryEndToEnd: IRankMetrics;
  modelMruOrdinaryConditional: IRankMetrics;
  initialPredictionAvailability: IRateMetric;
  anyPredictionAvailability: IRateMetric;
  confirmationPredictionAvailability: IRateMetric;
  confirmationMs: IDistribution;
  keyboardSteps: IDistribution;
  pointerSelections: IDistribution;
  scrollEvents: IDistribution;
  exclusions: Record<string, number>;
}

export interface IRankingEvaluationReport {
  reportVersion: 1;
  generatedAt: number;
  timeZone: "UTC";
  input: {
    records: number;
    decisions: number;
    duplicates: number;
    conflictingDuplicates: number;
    mode: "sharing" | "local" | null;
    epochs: number;
  };
  overall: IEvaluationMetrics;
  byDay: Record<string, IEvaluationMetrics>;
  byVersion: Record<string, IEvaluationMetrics>;
  byProvider: Record<string, IEvaluationMetrics>;
  inferences: {
    unique: number;
    conflicting: number;
    succeeded: number;
    failed: number;
    pendingOrInterrupted: number;
    elapsedMs: IDistribution;
    inputTokens: IDistribution;
  };
  notes: string[];
}
