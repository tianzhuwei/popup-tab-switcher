import {
  LearningMessage,
  ILearningOptions,
  ILearningStatus,
} from "../../modules/activity/learning-contracts";
import type { DiagnosticResponse } from "../../modules/activity/diagnostics/contracts";
import { requestPermissions } from "../../platform/chrome/permissions";
import { sendMessageAndGetResponse } from "../../platform/messaging/transport";

async function request(message: unknown): Promise<ILearningStatus> {
  const response = await sendMessageAndGetResponse<
    DiagnosticResponse<ILearningStatus>
  >(message, 30_000);
  if (!response || !response.ok) {
    const code = response && !response.ok ? response.code : "unavailable";
    const messages = {
      stale: "Learning data changed. Refresh before changing these options.",
      denied: "Open Diagnostics from the extension settings.",
      invalid_request:
        "Could not apply these learning options. Refresh and try again.",
      unavailable: "Local learning is unavailable. Refresh to try again.",
    };
    throw new Error(messages[code]);
  }
  return response.value;
}

export function getLearningStatus(): Promise<ILearningStatus> {
  return request({ type: LearningMessage.GetLearningStatus });
}

export function setLearningOptions(
  dataEpoch: string,
  options: ILearningOptions
): Promise<ILearningStatus> {
  return request({
    type: LearningMessage.SetLearningOptions,
    dataEpoch,
    options,
  });
}

export function continueHistoryImport(
  dataEpoch: string
): Promise<ILearningStatus> {
  return request({ type: LearningMessage.ContinueHistoryImport, dataEpoch });
}

/** Call directly from the native click handler, before awaiting anything. */
export function requestHistoryPermission(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    requestPermissions({ permissions: ["history"] }, (granted, error) => {
      if (error)
        reject(new Error("Could not request browsing history access."));
      else resolve(granted);
    });
  });
}
