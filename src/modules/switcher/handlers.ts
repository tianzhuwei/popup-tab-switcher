import type { IHandlers } from "../../platform/messaging/dispatcher";
import * as switcher from "./contracts";
import * as ranking from "../ranking/contracts";
import * as previews from "../previews/contracts";
import { pageGestureSettings } from "./gesture-settings";
import { SettingsService } from "../settings/service";
import { TabService } from "../tabs/service";
import { checkTab } from "../tabs/check-tab";
import { log } from "../../platform/logging/logger";
import { recordRuntimeDebug } from "../../platform/logging/runtime-debug";
import { popupHost, probePopupHost } from "./popup-host";
import { PINCH_GESTURE_ORIGINS } from "../../platform/chrome/gesture-permissions";
import {
  getAvailableTabPreviewIds,
  notifyPreviewPopupShown,
  notifyPreviewPopupHidden,
  openTabPreviewSession,
} from "../previews/service";
import {
  getSmartRankingSnapshot,
  freezeRankingPlanForActivity,
} from "../ranking/service";
import { createRankingInput } from "../ranking/policy";
import { captureDecisionContext } from "../activity/decision-recorder";
import {
  popupDocumentRevisions,
  popupSnapshots,
  openGesturePopup,
  getRankingFingerprint,
  getTabVisitRanks,
  preparePopupRankingUpdate,
} from "./service";
import type { IPopupSnapshot } from "./service";
import { isSettingsPreviewActive } from "./settings-preview";
import { getPopupRuntimeEpoch } from "./runtime";
import { getPopupOpeningFailure } from "./opening-feedback";

const Message = {
  ...switcher.SwitcherMessage,
  ...ranking.RankingMessage,
  ...previews.PreviewsMessage,
};
export const switcherHandlers: Partial<
  IHandlers<
    switcher.ISwitcherMessages &
      ranking.IRankingMessages &
      previews.IPreviewsMessages,
    switcher.ISwitcherResponses &
      ranking.IRankingResponses &
      previews.IPreviewsResponses
  >
> = {
  [Message.GetPopupOpeningFailure]: async (_message, sender) => {
    if (!isQuickSettingsSender(sender)) return null;
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    return tab?.id === undefined ? null : getPopupOpeningFailure(tab.id);
  },
  [Message.OpenPopupDiagnostics]: (_message, sender) => {
    if (
      !isQuickSettingsSender(sender) &&
      !(
        sender.id === chrome.runtime.id &&
        sender.frameId === 0 &&
        sender.tab?.id !== undefined
      )
    )
      return;
    void chrome.tabs
      .create({
        url: chrome.runtime.getURL("diagnostics/index.html"),
        active: true,
      })
      .catch(() => {});
  },
  [Message.GetPopupRuntimeEpoch]: async (_message, sender) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      sender.tab?.id === undefined
    )
      throw new Error("Popup runtime access denied.");
    return getPopupRuntimeEpoch();
  },
  [Message.ContentScriptStarted]: async (_m, sender) => {
    log(`[ContentScriptStarted]`, sender.tab);
    if (sender.frameId !== 0 || sender.tab?.id === undefined) return;
    const tabId = sender.tab.id;
    const revision = popupDocumentRevisions.get(tabId);
    await TabService.getTabRegistry();
    // A late notification cannot certify the current document by tab ID alone.
    if (
      (await probePopupHost(tabId)) &&
      revision === popupDocumentRevisions.get(tabId)
    )
      popupHost.addToInitialized(checkTab(sender.tab));
  },
  [Message.ContentScriptStopped]: async (_m, sender) => {
    log(`[ContentScriptStopped]`, sender.tab);
    if (sender.frameId !== 0 || sender.tab?.id === undefined) return;
    const tabId = sender.tab.id;
    const revision = popupDocumentRevisions.get(tabId);
    const snapshot = popupSnapshots.get(tabId);
    if (snapshot?.documentId && snapshot.documentId !== sender.documentId)
      return;
    if (
      (await probePopupHost(tabId)) !== false ||
      revision !== popupDocumentRevisions.get(tabId) ||
      popupSnapshots.get(tabId) !== snapshot
    )
      return;
    notifyPreviewPopupHidden(tabId);
    popupSnapshots.delete(tabId);
  },
  [Message.OpenPopupFromGesture]: async (
    { point, requestId, gesture },
    sender
  ) => openGesturePopup(point, requestId, sender, gesture),
  [Message.GET_MODEL]: async ({ popupId, previewId }, sender) => {
    const isCurrentPreview = () =>
      previewId === undefined || isSettingsPreviewActive(previewId, sender);
    if (!isCurrentPreview()) return;
    recordRuntimeDebug("model_requested", {
      popupId,
      tabId: sender.tab?.id,
      documentId: sender.documentId,
    });
    const ownerId = sender.frameId === 0 ? sender.tab?.id : undefined;
    const validPopupId =
      typeof popupId === "string" && popupId.length > 0 && popupId.length <= 128
        ? popupId
        : undefined;
    const existing =
      ownerId === undefined ? undefined : popupSnapshots.get(ownerId);
    const snapshot: IPopupSnapshot | undefined =
      ownerId === undefined
        ? undefined
        : existing && (!validPopupId || existing.popupId === validPopupId)
        ? existing
        : {
            popupId: validPopupId,
            ownerUrl: sender.url,
            documentId: sender.documentId,
          };
    if (ownerId !== undefined && snapshot)
      popupSnapshots.set(ownerId, snapshot);
    const settings = await SettingsService.getSettings();
    const registry = await TabService.getTabRegistry();
    const senderWindowId = sender.tab?.windowId;
    const input = createRankingInput(
      registry,
      settings.isShowingTabsFromAllWindows,
      senderWindowId
    );
    const ranked = await getSmartRankingSnapshot(input);
    if (!isCurrentPreview()) return;
    const tabVisitRanks = getTabVisitRanks(ranked.tabs, input);
    if (validPopupId) {
      captureDecisionContext(validPopupId, sender, {
        input,
        plan: freezeRankingPlanForActivity(input),
        rankingTrace: ranked.rankingTrace || {
          inferenceId: null,
          source: "none",
          cacheAgeMs: null,
        },
        tabProbabilities: ranked.tabProbabilities,
        tabVisitRanks,
        allWindows: settings.isShowingTabsFromAllWindows,
        windowId: senderWindowId ?? null,
      });
    }
    if (
      ownerId !== undefined &&
      snapshot &&
      popupSnapshots.get(ownerId) === snapshot &&
      !snapshot.tabIds
    ) {
      snapshot.tabIds = ranked.tabs.map((tab) => tab.id);
      if (ranked.pending && validPopupId) {
        snapshot.rankingInput = input;
        snapshot.rankingFingerprint = getRankingFingerprint(input);
      }
    }
    const tabPreviewIds =
      settings.isTabPreviewEnabled && !settings.isTabPreviewAutoEnabled
        ? await getAvailableTabPreviewIds(ranked.tabs)
        : [];
    const zoomFactor =
      sender.tab?.id !== undefined
        ? await chrome.tabs.getZoom(sender.tab.id)
        : await chrome.tabs.getZoom();
    if (!isCurrentPreview()) return;
    recordRuntimeDebug("model_ready", {
      popupId,
      tabId: ownerId,
      documentId: sender.documentId,
    });
    return {
      tabs: ranked.tabs as chrome.tabs.Tab[],
      tabVisitRanks,
      tabProbabilities: ranked.tabProbabilities,
      rankingPending: ranked.pending,
      rankingTrace: ranked.rankingTrace,
      tabPreviewIds,
      settings,
      zoomFactor,
      pinnedTabIds: registry.getPinnedTabIds(),
      activeTabId: input.activeTabId,
      previousTabId: input.previousTabId,
    };
  },
  [Message.GetSmartRankingUpdate]: async ({ popupId }, sender) => {
    const ownerId = sender.frameId === 0 ? sender.tab?.id : undefined;
    if (sender.id !== chrome.runtime.id || ownerId === undefined) return;
    const snapshot = popupSnapshots.get(ownerId);
    if (
      !snapshot ||
      snapshot.popupId !== popupId ||
      !snapshot.rankingInput ||
      (!snapshot.documentId && snapshot.ownerUrl !== sender.url) ||
      snapshot.documentId !== sender.documentId
    )
      return;
    if (!snapshot.rankingUpdate) {
      snapshot.rankingUpdate = preparePopupRankingUpdate(
        ownerId,
        snapshot
      ).catch(() => undefined);
    }
    return snapshot.rankingUpdate;
  },
  [Message.OpenTabPreview]: async (_m, sender) => {
    const owner = sender.tab;
    if (owner?.id === undefined || sender.frameId !== 0) return;
    notifyPreviewPopupShown(owner.id);
    const settings = await SettingsService.getSettings();
    if (!settings.isTabPreviewEnabled) return;
    const registry = await TabService.getTabRegistry();
    const scopedTabs = registry
      .getTabs()
      .filter(
        (tab) =>
          settings.isShowingTabsFromAllWindows ||
          tab.windowId === owner.windowId
      );
    return openTabPreviewSession(
      owner.id,
      (
        popupSnapshots.get(owner.id)?.tabIds ||
        registry
          .getTabsToShow(
            (tab) =>
              settings.isShowingTabsFromAllWindows ||
              tab.windowId === owner.windowId
          )
          .map((tab) => tab.id)
      ).filter((id) => scopedTabs.some((tab) => tab.id === id)),
      sender.documentId
    );
  },
  [Message.CloseTabPreview]: (_m, sender) => {
    if (sender.frameId === 0 && sender.tab?.id !== undefined) {
      notifyPreviewPopupHidden(sender.tab.id);
      popupSnapshots.delete(sender.tab.id);
    }
  },
  [Message.GetPageGestureSettings]: async () => {
    // Do not await gesture initialization here: it is waiting for this reply.
    const { settings } = await chrome.storage.local.get("settings");
    const permitted = await chrome.permissions.contains({
      origins: PINCH_GESTURE_ORIGINS,
    });
    return pageGestureSettings(permitted ? settings : undefined);
  },
};

function isQuickSettingsSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.id === chrome.runtime.id &&
    (sender.frameId === undefined || sender.frameId === 0) &&
    sender.url === chrome.runtime.getURL("settings/index.html")
  );
}
