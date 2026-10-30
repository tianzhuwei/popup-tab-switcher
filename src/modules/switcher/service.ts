import { isGestureEnabled } from "./gesture-settings";
import type { PopupGesture } from "./contracts";
import { Command } from "../../platform/chrome/constants";
import { selectTab, showPopupFromGesture } from "./contracts";
import type { IPopupPoint } from "./contracts";
import type { IPopupRankingUpdate } from "../ranking/contracts";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";
import isCodeExecutionForbidden from "../../platform/chrome/is-code-execution-forbidden";
import { isBrowserFocused } from "../../platform/chrome/is-browser-focused";
import { checkTab } from "../tabs/check-tab";
import type { ITab } from "../tabs/contracts";
import { log } from "../../platform/logging/logger";
import { SettingsService } from "../settings/service";
import { TabService } from "../tabs/service";
import { activateTab } from "../tabs/lifecycle";
import { getActiveTab } from "../tabs/get-active-tab";
import { popupHost, probePopupHost } from "./popup-host";
import { beginPopupOpening } from "./opening-feedback";
import type { IPopupMessageTarget } from "./popup-host";
import { PINCH_GESTURE_ORIGINS } from "../../platform/chrome/gesture-permissions";
import {
  getAvailableTabPreviewIds,
  notifyPreviewPopupHidden,
  notifyPreviewPopupShown,
} from "../previews/service";
import { requestSmartRankingSnapshot } from "../ranking/service";
import { createRankingInput } from "../ranking/policy";
import type { IRankingInput } from "../ranking/policy";
import { recordDecisionInference } from "../activity/decision-recorder";
import {
  createRuntimeDebugTraceId,
  recordRuntimeDebug,
  recordRuntimeError,
} from "../../platform/logging/runtime-debug";

type ChromeTab = chrome.tabs.Tab;

export interface IPopupSnapshot {
  popupId?: string;
  // Legacy fallback only; History API changes do not replace a document.
  ownerUrl?: string;
  documentId?: string;
  tabIds?: number[];
  rankingInput?: IRankingInput;
  rankingFingerprint?: string;
  rankingUpdate?: Promise<IPopupRankingUpdate | undefined>;
}

const gesturePopupRequests = new Set<number>();
export const popupDocumentRevisions = new Map<number, number>();
let popupDocumentEpoch = 0;
const popupInitializations = new Map<
  number,
  { revision: number; promise: Promise<boolean> }
>();
export const POPUP_MESSAGE_TIMEOUT = 8000;

export const popupSnapshots = new Map<number, IPopupSnapshot>();

export function invalidatePopupOnUpdate(
  tabId: number,
  changeInfo: chrome.tabs.TabChangeInfo
): void {
  if (changeInfo.status === "loading") {
    beginPopupOpening(tabId)(true, true);
    popupDocumentRevisions.set(tabId, ++popupDocumentEpoch);
    popupInitializations.delete(tabId);
    popupSnapshots.delete(tabId);
    notifyPreviewPopupHidden(tabId);
  }
}

export function invalidatePopupOnRemove(tabId: number): void {
  beginPopupOpening(tabId)(true, true);
  popupDocumentRevisions.delete(tabId);
  popupInitializations.delete(tabId);
  popupSnapshots.delete(tabId);
}

async function switchToPreviousTab() {
  const registry = await TabService.getTabRegistry();
  const previousTab = registry.getPreviouslyActive();
  if (previousTab) {
    await activateTab(previousTab as ChromeTab);
  }
}

export async function handleCommand(command: string) {
  if (command !== Command.NEXT) return;
  const traceId = createRuntimeDebugTraceId();
  recordRuntimeDebug("command_received", { traceId, trigger: "shortcut" });
  const activeTab = await getActiveTab();
  if (!activeTab) {
    recordRuntimeDebug("delivery_rejected", {
      traceId,
      reason: "no_active_tab",
    });
    return;
  }
  log(`[handleCommand]`, activeTab.id, activeTab.title);
  const active = checkTab(activeTab);
  if (isCodeExecutionForbidden(active)) {
    beginPopupOpening(active.id)(false, false, "restricted");
    recordRuntimeDebug("delivery_rejected", {
      traceId,
      tabId: active.id,
      reason: "forbidden_page",
    });
    // If the content script can't be initialized then switch to the previous tab.
    // TODO: Create popup window in the center of a screen and show PTS in it.
    await switchToPreviousTab();
    return;
  }
  notifyPreviewPopupShown(active.id);
  const delivered = await deliverUserPopupRequest(
    active,
    async (target, isCurrent) => {
      const [current, isFocused] = await Promise.all([
        getActiveTab(),
        isBrowserFocused(),
      ]);
      if (!isCurrent() || current?.id !== active.id || !isFocused) {
        recordRuntimeDebug("delivery_rejected", {
          traceId,
          tabId: active.id,
          reason: "inactive_document",
          hasFocus: isFocused,
        });
        return false;
      }
      // PDF documents need this activation before their focus check.
      await activateTab(activeTab as ChromeTab);
      if (!isCurrent()) return false;
      return await sendTabMessageAndGetResponse<boolean | null>(
        active.id,
        selectTab(1, traceId),
        target,
        POPUP_MESSAGE_TIMEOUT
      );
    },
    { frameId: 0 },
    traceId
  );
  if (!delivered) {
    notifyPreviewPopupHidden(active.id);
  }
}

export async function openGesturePopup(
  point: IPopupPoint,
  requestId: string,
  sender: chrome.runtime.MessageSender,
  gesture: PopupGesture
): Promise<boolean> {
  const tabId = sender.tab?.id;
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    tabId === undefined ||
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    typeof requestId !== "string" ||
    requestId.length !== 36 ||
    gesturePopupRequests.has(tabId)
  )
    return false;
  recordRuntimeDebug("gesture_requested", {
    traceId: requestId,
    tabId,
    documentId: sender.documentId,
    trigger: gesture,
  });
  gesturePopupRequests.add(tabId);
  try {
    const settings = await SettingsService.getSettings();
    if (
      !isGestureEnabled(settings, gesture) ||
      !(await chrome.permissions.contains({ origins: PINCH_GESTURE_ORIGINS }))
    ) {
      if (isGestureEnabled(settings, gesture))
        beginPopupOpening(tabId)(false, false, "permission");
      recordRuntimeDebug("delivery_rejected", {
        traceId: requestId,
        tabId,
        reason: "permission_or_setting",
      });
      return false;
    }
    const activeTab = await getActiveTab();
    // SPA history updates can change the URL without changing the target document.
    if (
      activeTab?.id !== tabId ||
      (!sender.documentId && activeTab.url !== sender.url) ||
      isCodeExecutionForbidden(checkTab(activeTab))
    ) {
      recordRuntimeDebug("delivery_rejected", {
        traceId: requestId,
        tabId,
        reason: "inactive_document",
      });
      return false;
    }
    notifyPreviewPopupShown(tabId);
    // Do not deliver a delayed gesture to a document reached by navigation.
    const target: IPopupMessageTarget = {
      frameId: 0,
    };
    if (sender.documentId) target.documentId = sender.documentId;
    const shown = await deliverUserPopupRequest(
      checkTab(activeTab),
      async () => {
        const current = await getActiveTab();
        if (
          current?.id !== tabId ||
          (!sender.documentId && current.url !== sender.url) ||
          !isGestureEnabled(settings, gesture) ||
          !(await isBrowserFocused())
        )
          return false;
        return await sendTabMessageAndGetResponse<boolean | null>(
          tabId,
          showPopupFromGesture(point, requestId, gesture),
          target,
          POPUP_MESSAGE_TIMEOUT
        );
      },
      target,
      requestId
    );
    if (shown !== true) {
      notifyPreviewPopupHidden(tabId);
      return false;
    }
    return true;
  } catch (error) {
    notifyPreviewPopupHidden(tabId);
    log("[Pinch popup unavailable]", error);
    recordRuntimeError("delivery_failed", error, { traceId: requestId, tabId });
    return false;
  } finally {
    gesturePopupRequests.delete(tabId);
  }
}

export function getRankingFingerprint(input: IRankingInput): string {
  return JSON.stringify([
    input.scope,
    input.activeTabId,
    input.previousTabId,
    input.pinnedTabIds,
    input.visibleTabs.map((tab) => tab.id),
    // Titles are excluded: counters/timers change them without affecting order.
    input.recentTabs.map((tab) => [tab.id, tab.url, tab.incognito]),
  ]);
}

export function getTabVisitRanks(
  tabs: chrome.tabs.Tab[],
  input: IRankingInput
): Record<string, number> {
  const ranks = new Map(input.recentTabs.map((tab, index) => [tab.id, index]));
  // Only visible tabs' ranks enter the content popup, never the full registry.
  return Object.fromEntries(
    tabs.map((tab) => [
      String(tab.id),
      ranks.get(tab.id!) ?? Number.MAX_SAFE_INTEGER,
    ])
  );
}

export async function preparePopupRankingUpdate(
  ownerId: number,
  snapshot: IPopupSnapshot
): Promise<IPopupRankingUpdate | undefined> {
  const input = snapshot.rankingInput;
  if (!input || !snapshot.popupId) return;
  const decisionId = snapshot.popupId;
  const ranked = await requestSmartRankingSnapshot(input, (trace, phase) => {
    recordDecisionInference(
      decisionId,
      trace,
      phase === "requested" ? "requested" : "not_applied",
      phase === "requested" ? null : phase
    );
  });
  if (!ranked) return;
  const notApplied = (reason: "closed" | "context_changed") => {
    if (ranked.rankingTrace)
      recordDecisionInference(
        decisionId,
        ranked.rankingTrace,
        "not_applied",
        reason
      );
  };
  if (popupSnapshots.get(ownerId) !== snapshot) {
    notApplied("closed");
    return;
  }
  const [owner, settings, registry] = await Promise.all([
    chrome.tabs.get(ownerId),
    SettingsService.getSettings(),
    TabService.getTabRegistry(),
  ]);
  if (
    popupSnapshots.get(ownerId) !== snapshot ||
    !owner.active ||
    (snapshot.documentId
      ? (await probePopupHost(ownerId, {
          frameId: 0,
          documentId: snapshot.documentId,
        })) !== true
      : owner.url !== snapshot.ownerUrl) ||
    popupSnapshots.get(ownerId) !== snapshot ||
    getRankingFingerprint(
      createRankingInput(
        registry,
        settings.isShowingTabsFromAllWindows,
        owner.windowId
      )
    ) !== snapshot.rankingFingerprint
  ) {
    notApplied("context_changed");
    return;
  }
  const tabPreviewIds =
    settings.isTabPreviewEnabled && !settings.isTabPreviewAutoEnabled
      ? await getAvailableTabPreviewIds(ranked.tabs)
      : [];
  if (popupSnapshots.get(ownerId) !== snapshot) {
    notApplied("closed");
    return;
  }
  // A locked popup can retain its initial rows; preview sessions may serve either snapshot.
  snapshot.tabIds = [
    ...new Set([
      ...(snapshot.tabIds || []),
      ...ranked.tabs.map((tab) => tab.id),
    ]),
  ];
  if (ranked.rankingTrace)
    recordDecisionInference(decisionId, ranked.rankingTrace, "delivered", null);
  return {
    popupId: snapshot.popupId,
    tabs: ranked.tabs,
    tabVisitRanks: getTabVisitRanks(ranked.tabs, input),
    tabProbabilities: ranked.tabProbabilities,
    rankingTrace: ranked.rankingTrace,
    tabPreviewIds,
  };
}

function getPopupDocumentRevision(tabId: number): number {
  const revision = popupDocumentRevisions.get(tabId);
  if (revision !== undefined) return revision;
  const nextRevision = ++popupDocumentEpoch;
  popupDocumentRevisions.set(tabId, nextRevision);
  return nextRevision;
}

function initializeContentScript(
  tab: ITab,
  target: IPopupMessageTarget = { frameId: 0 },
  traceId?: string
): Promise<boolean> {
  const startedAt = Date.now();
  const revision = getPopupDocumentRevision(tab.id);
  const pending = popupInitializations.get(tab.id);
  if (pending?.revision === revision) return pending.promise;
  const isCurrent = () => revision === popupDocumentRevisions.get(tab.id);
  const promise = (async () => {
    await TabService.getTabRegistry();
    if (!isCurrent()) return false;
    // The page may have replaced the host, or the worker may have restarted.
    const existingHost = await probePopupHost(tab.id, target, traceId, true);
    if (existingHost === true) {
      if (!isCurrent()) return false;
      popupHost.addToInitialized(tab);
      return true;
    }
    if (!isCurrent() || existingHost === undefined) return false;
    const initialization = popupHost.tabInitializations.get(tab.id);
    if (initialization) {
      // An injection from the previous document still has its own short deadline.
      await initialization.promise;
      if (!isCurrent()) return false;
      const pendingHost = await probePopupHost(tab.id, target, traceId, true);
      if (pendingHost === true) {
        if (!isCurrent()) return false;
        return true;
      }
      if (!isCurrent() || pendingHost === undefined) return false;
    }
    // Only an explicitly missing or unhealthy host should be replaced.
    recordRuntimeDebug("initialization_recovery", {
      tabId: tab.id,
      traceId,
      durationMs: Date.now() - startedAt,
    });
    await popupHost.startInitialization(tab, traceId, target).promise;
    // Started can arrive late from an older document. Only the live host counts.
    const ready = await probePopupHost(tab.id, target, traceId);
    if (!isCurrent()) return false;
    recordRuntimeDebug(
      ready === true ? "initialization_ready" : "initialization_failed",
      { tabId: tab.id, traceId, durationMs: Date.now() - startedAt }
    );
    return ready === true;
  })()
    .catch((error) => {
      log("[Popup initialization failed]", tab.id, error);
      recordRuntimeError("initialization_failed", error, {
        tabId: tab.id,
        traceId,
        durationMs: Date.now() - startedAt,
      });
      return false;
    })
    .finally(() => {
      if (popupInitializations.get(tab.id)?.promise === promise)
        popupInitializations.delete(tab.id);
    });
  popupInitializations.set(tab.id, { revision, promise });
  return promise;
}

export async function deliverPopupRequest(
  tab: ITab,
  send: (
    target: IPopupMessageTarget,
    isCurrent: () => boolean
  ) => Promise<boolean | null>,
  target: IPopupMessageTarget = { frameId: 0 },
  traceId?: string
): Promise<boolean> {
  const startedAt = Date.now();
  const revision = getPopupDocumentRevision(tab.id);
  const isCurrent = () => revision === popupDocumentRevisions.get(tab.id);
  recordRuntimeDebug("delivery_started", {
    tabId: tab.id,
    windowId: tab.windowId,
    documentId: target.documentId,
    traceId,
    revision,
  });
  for (let attempt = 0; attempt < 2 && isCurrent(); attempt += 1) {
    if (!(await initializeContentScript(tab, target, traceId)) || !isCurrent())
      return false;
    try {
      const response = await send(target, isCurrent);
      if (response === null) return false;
      if (response && isCurrent()) {
        recordRuntimeDebug("delivery_succeeded", {
          tabId: tab.id,
          traceId,
          attempt,
          durationMs: Date.now() - startedAt,
        });
        if (attempt)
          recordRuntimeDebug("delivery_recovered", {
            tabId: tab.id,
            traceId,
            durationMs: Date.now() - startedAt,
          });
        return true;
      }
      recordRuntimeDebug("delivery_rejected", {
        tabId: tab.id,
        traceId,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      log("[Popup request failed]", tab.id, error);
      recordRuntimeError("delivery_failed", error, {
        tabId: tab.id,
        traceId,
        durationMs: Date.now() - startedAt,
      });
    }
    // Never replay a timed-out operation while its original live host can finish.
    if (
      !isCurrent() ||
      (await probePopupHost(tab.id, target, traceId)) !== false
    )
      return false;
    if (attempt === 1 || !isCurrent()) return false;
    recordRuntimeDebug("delivery_retry", {
      tabId: tab.id,
      traceId,
      durationMs: Date.now() - startedAt,
    });
  }
  return false;
}

async function deliverUserPopupRequest(
  tab: ITab,
  send: (
    target: IPopupMessageTarget,
    isCurrent: () => boolean
  ) => Promise<boolean | null>,
  target: IPopupMessageTarget,
  traceId?: string
): Promise<boolean> {
  const finish = beginPopupOpening(tab.id, target);
  const revision = getPopupDocumentRevision(tab.id);
  let cancelled = false;
  let delivered = false;
  let code: "connection" | "permission" = "connection";
  try {
    delivered = await deliverPopupRequest(
      tab,
      async (target, isCurrent) => {
        const response = await send(target, isCurrent);
        cancelled ||= response === null;
        return response;
      },
      target,
      traceId
    );
    return delivered;
  } catch (error) {
    if (/permission|cannot access|not allowed/i.test(String(error)))
      code = "permission";
    recordRuntimeError("delivery_failed", error, { tabId: tab.id, traceId });
    return false;
  } finally {
    if (!delivered) {
      const [active, focused] = await Promise.all([
        getActiveTab(),
        isBrowserFocused(),
      ]).catch(() => [undefined, false] as const);
      cancelled ||=
        active?.id !== tab.id ||
        !focused ||
        revision !== popupDocumentRevisions.get(tab.id);
    }
    finish(delivered, cancelled, code);
  }
}
