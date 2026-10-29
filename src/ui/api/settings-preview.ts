import { Port } from "../../platform/chrome/constants";
import { closePopup, SwitcherMessage } from "../../modules/switcher/contracts";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";

/** Only Quick settings owns this short-lived preview connection. */
export function createSettingsPreviewClient() {
  let port: chrome.runtime.Port | undefined;
  let target: { tabId: number; previewId: string } | undefined;
  let disposed = false;

  function closeTarget() {
    const previous = target;
    target = undefined;
    if (previous)
      void sendTabMessageAndGetResponse(
        previous.tabId,
        closePopup(previous.previewId),
        { frameId: 0 },
        1500
      ).catch(() => {});
  }

  function release() {
    closeTarget();
    const previous = port;
    port = undefined;
    try {
      previous?.disconnect();
    } catch {
      // The background may already have stopped or the context was replaced.
    }
  }

  return {
    refresh() {
      if (disposed) return;
      try {
        if (!port) {
          const connection = chrome.runtime.connect({
            name: Port.POPUP_SCRIPT,
          });
          port = connection;
          connection.onMessage.addListener((message) => {
            if (
              port === connection &&
              message?.type === "SettingsPreviewReady" &&
              Number.isInteger(message.tabId) &&
              typeof message.previewId === "string" &&
              message.previewId.length > 0 &&
              message.previewId.length <= 128
            )
              target = { tabId: message.tabId, previewId: message.previewId };
          });
          connection.onDisconnect.addListener(() => {
            if (port === connection) release();
          });
        }
        port.postMessage({ type: SwitcherMessage.DEMO_SETTINGS });
      } catch {
        release();
      }
    },
    dispose() {
      disposed = true;
      release();
    },
  };
}
