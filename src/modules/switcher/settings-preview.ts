import { Port } from "../../platform/chrome/constants";
import isCodeExecutionForbidden from "../../platform/chrome/is-code-execution-forbidden";
import { log } from "../../platform/logging/logger";
import {
  createRuntimeDebugTraceId,
  recordRuntimeDebug,
} from "../../platform/logging/runtime-debug";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";
import { SettingsService } from "../settings/service";
import { TabService } from "../tabs/service";
import { getActiveTab } from "../tabs/get-active-tab";
import { checkTab } from "../tabs/check-tab";
import { activateTab } from "../tabs/lifecycle";
import type { ITab } from "../tabs/contracts";
import {
  notifyPreviewPopupShown,
  notifyPreviewPopupHidden,
} from "../previews/service";
import { closePopup, demoSettings, SwitcherMessage } from "./contracts";
import { probePopupHost } from "./popup-host";
import { deliverPopupRequest, POPUP_MESSAGE_TIMEOUT } from "./service";

interface IPreviewSession {
  id: string;
  tab?: ITab;
  documentId?: string;
  sent: boolean;
}
const sessions = new Map<string, IPreviewSession>();

export function isSettingsPreviewActive(
  previewId: string,
  sender: chrome.runtime.MessageSender
): boolean {
  const session = sessions.get(previewId);
  if (
    !session ||
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    sender.tab?.id !== session.tab?.id ||
    !session.tab ||
    (session.documentId && session.documentId !== sender.documentId)
  )
    return false;
  if (sender.documentId) session.documentId = sender.documentId;
  return true;
}

/** The toolbar port owns one preview on the tab captured when it connected. */
export function attachSettingsPreview(port: chrome.runtime.Port): void {
  const sender = port.sender;
  if (
    port.name !== Port.POPUP_SCRIPT ||
    sender?.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL("settings/index.html") ||
    sender.tab ||
    (sender.frameId !== undefined && sender.frameId !== 0)
  )
    return;
  const target = getActiveTab();
  let pending = false;
  let running = false;
  const session: IPreviewSession = {
    id: crypto.randomUUID(),
    sent: false,
  };
  sessions.set(session.id, session);
  const active = () => sessions.get(session.id) === session;
  recordRuntimeDebug("settings_connected");
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(close);
  const capturedTarget = target
    .then((tab) => {
      if (!active() || !tab) return;
      session.tab = checkTab(tab);
      port.postMessage({
        type: "SettingsPreviewReady",
        previewId: session.id,
        tabId: session.tab.id,
      });
      return session.tab;
    })
    .catch((error) => {
      log("[Settings preview target unavailable]", error);
      return undefined;
    });

  function close() {
    if (!active()) return;
    sessions.delete(session.id);
    pending = false;
    port.onMessage.removeListener(onMessage);
    port.onDisconnect.removeListener(close);
    recordRuntimeDebug("settings_disconnected");
    if (session.sent && session.tab)
      void sendTabMessageAndGetResponse(
        session.tab.id,
        closePopup(session.id),
        {
          frameId: 0,
          ...(session.documentId ? { documentId: session.documentId } : {}),
        },
        POPUP_MESSAGE_TIMEOUT
      ).catch((error) => log("[Settings preview close unavailable]", error));
  }
  function onMessage(message: unknown) {
    if (
      !active() ||
      !message ||
      typeof message !== "object" ||
      (message as { type?: unknown }).type !== SwitcherMessage.DEMO_SETTINGS
    )
      return;
    pending = true;
    if (!running) void refresh();
  }
  async function refresh() {
    running = true;
    try {
      while (pending && active()) {
        pending = false;
        const tab = await capturedTarget;
        if (!active() || !tab) return;
        const settings = await SettingsService.getSettings();
        if (!active()) return;
        const registry = await TabService.getTabRegistry();
        if (!active()) return;
        registry.setNumberOfTabsToShow(settings.numberOfTabsToShow);
        if (isCodeExecutionForbidden(tab)) {
          const previous = registry.findBackward(
            (candidate) => !isCodeExecutionForbidden(candidate)
          );
          if (previous) await activateTab(previous);
          return;
        }
        const traceId = createRuntimeDebugTraceId();
        recordRuntimeDebug("settings_preview_received", {
          traceId,
          trigger: "settings",
        });
        notifyPreviewPopupShown(tab.id);
        const delivered = await deliverPopupRequest(
          tab,
          async (messageTarget, isCurrent) => {
            if (!active() || !isCurrent()) return false;
            session.sent = true;
            await sendTabMessageAndGetResponse(
              tab.id,
              demoSettings(session.id, traceId),
              messageTarget,
              POPUP_MESSAGE_TIMEOUT
            );
            if (!active() || !isCurrent()) return false;
            return (
              (await probePopupHost(tab.id, messageTarget, traceId)) === true
            );
          },
          {
            frameId: 0,
            ...(session.documentId ? { documentId: session.documentId } : {}),
          },
          traceId
        );
        if (!delivered && active()) notifyPreviewPopupHidden(tab.id);
      }
    } catch (error) {
      log("[Settings preview refresh failed]", error);
    } finally {
      running = false;
    }
  }
}
