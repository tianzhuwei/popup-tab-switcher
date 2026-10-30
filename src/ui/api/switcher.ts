import * as messages from "../../modules/switcher/contracts";
import type {
  IPopupModel,
  IPopupPoint,
  IPageGestureSettings,
  PopupGesture,
} from "../../modules/switcher/contracts";
import { PINCH_GESTURE_ORIGINS } from "../../platform/chrome/gesture-permissions";
import { ActivityMessage } from "../../modules/activity/trace-contracts";
import { RuntimeDebugMessage } from "../../platform/logging/runtime-debug-contracts";
import { handleMessage } from "../../platform/messaging/dispatcher";
import {
  sendMessage,
  sendMessageAndGetResponse,
} from "../../platform/messaging/transport";
import {
  requestPermissions,
  PermissionCallback,
} from "../../platform/chrome/permissions";

export function getPopupModel(
  popupId?: string,
  previewId?: string
): Promise<IPopupModel | undefined> {
  return sendMessageAndGetResponse(messages.getModel(popupId, previewId), 5000);
}

export function getPopupRuntimeEpoch(): Promise<string> {
  return sendMessageAndGetResponse(
    { type: messages.SwitcherMessage.GetPopupRuntimeEpoch },
    1500
  );
}

export function getPopupOpeningFailure(): Promise<messages.IPopupOpeningFailure | null> {
  return sendMessageAndGetResponse(
    { type: messages.SwitcherMessage.GetPopupOpeningFailure },
    1500
  );
}
export { popupOpeningFailureText } from "../../modules/switcher/contracts";

export function getPageGestureSettings(): Promise<IPageGestureSettings> {
  return sendMessageAndGetResponse(messages.getPageGestureSettings(), 1500);
}

export function openPopupFromGesture(
  point: IPopupPoint,
  requestId: string,
  gesture: PopupGesture
) {
  return sendMessageAndGetResponse<boolean>(
    messages.openPopupFromGesture(point, requestId, gesture),
    10000
  );
}

export function notifyContentScriptStarted() {
  return sendMessage(messages.contentScriptStarted());
}

export function notifyContentScriptStopped() {
  return sendMessage(messages.contentScriptStopped());
}

export function requestPinchPermission(callback: PermissionCallback): void {
  requestPermissions({ origins: PINCH_GESTURE_ORIGINS }, callback);
}

interface IPopupCommands {
  probe: (traceId?: string) => Promise<boolean>;
  demo: (previewId: string, traceId?: string) => void | Promise<void>;
  close: (previewId?: string) => void;
  select: (increment: number, traceId?: string) => Promise<boolean | null>;
  showGesture: (
    point: IPopupPoint,
    requestId: string,
    gesture: PopupGesture
  ) => Promise<boolean | null>;
}

export function subscribePopupCommands(commands: IPopupCommands) {
  const dispatch = handleMessage<
    messages.ISwitcherMessages,
    messages.ISwitcherResponses
  >(
    {
      [messages.SwitcherMessage.ProbePopup]: ({ traceId }) =>
        commands.probe(traceId),
      [messages.SwitcherMessage.DEMO_SETTINGS]: ({ previewId, traceId }) =>
        commands.demo(previewId, traceId),
      [messages.SwitcherMessage.CLOSE_POPUP]: ({ previewId }) =>
        commands.close(previewId),
      // The lightweight gesture script handles the same notification.
      [messages.SwitcherMessage.SetPageGestureSettings]: () => {},
      [messages.SwitcherMessage.SELECT_TAB]: ({ increment, traceId }) =>
        commands.select(increment, traceId),
      [messages.SwitcherMessage.ShowPopupFromGesture]: ({
        point,
        requestId,
        gesture,
      }) => commands.showGesture(point, requestId, gesture),
    },
    { messageTypes: Object.values(messages.SwitcherMessage) }
  );
  const listener: typeof dispatch = (message, sender, respond) => {
    if (
      message &&
      typeof message === "object" &&
      [
        ActivityMessage.ProbeDecision as string,
        RuntimeDebugMessage.RuntimeDebugStateChanged,
      ].includes((message as { type?: string }).type || "")
    )
      return;
    return dispatch(message, sender, respond);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
