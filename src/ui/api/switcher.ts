import * as messages from "../../modules/switcher/contracts";
import type {
  IPopupModel,
  IPopupPoint,
  IPageGestureSettings,
  PopupGesture,
} from "../../modules/switcher/contracts";
import { PINCH_GESTURE_ORIGINS } from "../../platform/chrome/gesture-permissions";
import { ActivityMessage } from "../../modules/activity/trace-contracts";
import { handleMessage } from "../../platform/messaging/dispatcher";
import {
  sendMessage,
  sendMessageAndGetResponse,
} from "../../platform/messaging/transport";
import {
  requestPermissions,
  PermissionCallback,
} from "../../platform/chrome/permissions";

export function getPopupModel(popupId?: string): Promise<IPopupModel> {
  return sendMessageAndGetResponse(messages.getModel(popupId), 5000);
}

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
  probe: () => Promise<boolean>;
  demo: () => void | Promise<void>;
  close: () => void;
  select: (increment: number) => void | Promise<void>;
  showGesture: (
    point: IPopupPoint,
    requestId: string,
    gesture: PopupGesture
  ) => Promise<boolean>;
}

export function subscribePopupCommands(commands: IPopupCommands) {
  const dispatch = handleMessage<
    messages.ISwitcherMessages,
    messages.ISwitcherResponses
  >(
    {
      [messages.SwitcherMessage.ProbePopup]: commands.probe,
      [messages.SwitcherMessage.DEMO_SETTINGS]: commands.demo,
      [messages.SwitcherMessage.CLOSE_POPUP]: commands.close,
      // The lightweight gesture script handles the same notification.
      [messages.SwitcherMessage.SetPageGestureSettings]: () => {},
      [messages.SwitcherMessage.SELECT_TAB]: ({ increment }) =>
        commands.select(increment),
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
      (message as { type?: unknown }).type === ActivityMessage.ProbeDecision
    )
      return;
    return dispatch(message, sender, respond);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
