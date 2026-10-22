import {
  ActivityMessage,
  beginDecision,
  recordDecision,
} from "../../modules/activity/trace-contracts";
import type {
  IDecisionProbe,
  IDecisionReceipt,
  ITraceAttempt,
  ITraceBinding,
} from "../../modules/activity/trace-contracts";
import { sendMessageAndGetResponse } from "../../platform/messaging/transport";

export function beginDecisionTrace(attempt: ITraceAttempt) {
  return sendMessageAndGetResponse<ITraceBinding | null>(
    beginDecision(attempt),
    2000
  );
}

export function recordDecisionTrace(receipt: IDecisionReceipt) {
  return sendMessageAndGetResponse<boolean>(recordDecision(receipt), 2000);
}

export function subscribeDecisionProbe(probe: () => IDecisionProbe) {
  const listener = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (response: IDecisionProbe) => void
  ) => {
    if (
      sender.id !== chrome.runtime.id ||
      !message ||
      typeof message !== "object" ||
      (message as { type?: unknown }).type !== ActivityMessage.ProbeDecision
    )
      return;
    respond(probe());
    return false;
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
