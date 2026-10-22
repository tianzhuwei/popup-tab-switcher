import uuid from "../../platform/uuid";
import type { IRankingPlan } from "../ranking/policy";
import { getRankingModel } from "../ranking/model-client";
import type {
  IRankingDiagnostics,
  RankingErrorKind,
} from "../ranking/model-client";
import type { RankingProvider } from "../ranking/contracts";
import type { IInferenceRecord } from "./contracts";
import { queueActivity } from "./collection";
import type { IActivityContext } from "./collection";
import { getActivityVersions } from "./versions";

interface IInferenceStart {
  plan: IRankingPlan;
  provider: RankingProvider;
  trigger: "prefetch" | "popup_miss";
  startedAt: number;
}

interface IInferenceFinish {
  status: "succeeded" | "failed" | "aborted";
  finishedAt: number;
  elapsedMs: number;
  result?: {
    probabilities: Record<string, number>;
    confidence: number;
    diagnostics: IRankingDiagnostics;
  };
  errorCode?: RankingErrorKind;
  httpStatus?: number | null;
}

/** Captures only allowlisted request fields, never the credential configuration. */
export function startRankingInference(start: IInferenceStart): string | null {
  try {
    const inferenceId = uuid();
    const input = {
      provider: start.provider,
      trigger: start.trigger,
      startedAt: start.startedAt,
      candidateIds: start.plan.candidates.map((tab) => tab.id),
      plan: {
        key: start.plan.key,
        signature: start.plan.signature,
        state: start.plan.state,
        criteria: start.plan.criteria,
      },
    };
    const snapshot = JSON.parse(JSON.stringify(input)) as typeof input;
    queueActivity(async ({ services, control, configRevision }) => {
      const tabKeys: Record<string, string> = {};
      for (const tabId of snapshot.candidateIds) {
        const key = await services.runtime.getTabKey(tabId, control);
        if (!key) return;
        tabKeys[`tab_${tabId}`] = key;
      }
      const record: IInferenceRecord = {
        recordVersion: 1,
        dataEpoch: control.dataEpoch,
        collectionRevision: control.collectionRevision,
        createdAt: snapshot.startedAt,
        inferenceId,
        source: "remote",
        trigger: snapshot.trigger,
        provider: snapshot.provider,
        requestedModel: getRankingModel(snapshot.provider),
        resolvedModel: null,
        providerRequestId: null,
        configRevision,
        contextKey: snapshot.plan.key,
        signature: snapshot.plan.signature,
        versions: getActivityVersions(),
        startedAt: snapshot.startedAt,
        finishedAt: null,
        elapsedMs: null,
        stateSnapshot: snapshot.plan.state as IInferenceRecord["stateSnapshot"],
        criteriaSnapshot: { choices: snapshot.plan.criteria, tabKeys },
        status: "pending",
        errorCode: null,
        httpStatus: null,
        rawProbabilities: null,
        acceptedProbabilities: null,
        probabilityTransform: "none",
        confidence: null,
        inputTokens: null,
        providerLatencyMs: null,
      };
      await services.repository.write(control, { predictions: [record] });
    });
    return inferenceId;
  } catch {
    // Even a synchronous telemetry failure must not prevent a model request.
    return null;
  }
}

export function finishRankingInference(
  inferenceId: string | null,
  finish: IInferenceFinish
): void {
  if (!inferenceId) return;
  try {
    const snapshot = JSON.parse(JSON.stringify(finish)) as IInferenceFinish;
    queueActivity(async ({ services, control }) => {
      const diagnostics = snapshot.result?.diagnostics;
      await services.repository.completeInference(control, inferenceId, {
        status: snapshot.status,
        finishedAt: snapshot.finishedAt,
        elapsedMs: snapshot.elapsedMs,
        errorCode: snapshot.errorCode || null,
        httpStatus: diagnostics?.httpStatus ?? snapshot.httpStatus ?? null,
        rawProbabilities: diagnostics?.rawProbabilities || null,
        acceptedProbabilities: snapshot.result?.probabilities || null,
        probabilityTransform:
          diagnostics?.probabilityTransform ||
          (snapshot.status === "succeeded" ? "none" : "invalid"),
        confidence: snapshot.result?.confidence ?? null,
        providerRequestId: diagnostics?.providerRequestId || null,
        resolvedModel: diagnostics?.resolvedModel || null,
        inputTokens: diagnostics?.inputTokens ?? null,
        providerLatencyMs: diagnostics?.providerLatencyMs ?? null,
      });
    });
  } catch {
    // Storage and diagnostics never change the prediction supplied to the popup.
  }
}

/** A worker cannot resume an old fetch; pausing also interrupts admitted work. */
export async function interruptPendingInferences(
  context: IActivityContext,
  reason: "paused" | "runtime_replaced"
): Promise<void> {
  let predictionAfter: string | undefined;
  do {
    const page = await context.services.repository.getPendingPage({
      predictionAfter,
      limit: 100,
    });
    if (
      page.predictions.length &&
      !(await context.services.repository.interruptPending(context.control, {
        inferenceIds: page.predictions.map((record) => record.inferenceId),
        reason,
      }))
    )
      return;
    predictionAfter = page.nextPrediction || undefined;
  } while (predictionAfter);
}
