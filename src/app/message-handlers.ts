import { ServiceFactory } from "./services-legacy";
import { getActiveTab } from "../modules/tabs/get-active-tab";
import { checkTab } from "../modules/tabs/check-tab";
import type { ITab } from "../modules/tabs/contracts";
import type TabRegistry from "../modules/tabs/tab-registry";
import isCodeExecutionForbidden from "../platform/chrome/is-code-execution-forbidden";
import { log } from "../platform/logging/logger";
import { probePopupHost } from "../modules/switcher/popup-host";
import type { IPopupMessageTarget } from "../modules/switcher/popup-host";
import { websiteGroupingHandlers } from "../modules/tabs/grouping-handlers";
import { setPinchGesturesEnabled } from "../modules/switcher/pinch-registration";
import { PINCH_GESTURE_ORIGINS } from "../modules/switcher/pinch-gesture";
import {
  getAvailableTabPreviewIds,
  notifyPreviewPopupShown,
  notifyPreviewPopupHidden,
  openTabPreviewSession,
  readTabPreview,
  setTabPreviewsEnabled,
} from "../modules/previews/service";
import {
  getSmartRankingSnapshot,
  getSmartRankingSettings,
  resetSmartRanking,
  saveSmartRankingConfig,
  scheduleSmartRanking,
} from "../modules/ranking/service";
import { testSmartRankingConfig } from "../modules/ranking/connection-check";
import type { IRankingInput } from "../modules/ranking/policy";
import type { ISettings } from "../modules/settings/contracts";
import * as switcher from "../modules/switcher/contracts";
import * as tabs from "../modules/tabs/contracts";
import * as ranking from "../modules/ranking/contracts";
import * as previews from "../modules/previews/contracts";
import * as settings from "../modules/settings/contracts";
import { demoSettings } from "../modules/switcher/contracts";
import type { IPopupPoint } from "../modules/switcher/contracts";
import type { IPopupRankingUpdate } from "../modules/ranking/contracts";
import { handleMessage } from "../platform/messaging/dispatcher";
import type { IHandlers } from "../platform/messaging/dispatcher";
import { sendTabMessageAndGetResponse } from "../platform/messaging/transport";

type ChromeTab = chrome.tabs.Tab;

export const Message = {
  ...switcher.SwitcherMessage,
  ...tabs.TabsMessage,
  ...ranking.RankingMessage,
  ...previews.PreviewsMessage,
  ...settings.SettingsMessage,
};

type IBackgroundMessages = switcher.ISwitcherMessages &
  tabs.ITabsMessages &
  ranking.IRankingMessages &
  previews.IPreviewsMessages &
  settings.ISettingsMessages;
type IBackgroundResponses = switcher.ISwitcherResponses &
  tabs.ITabsResponses &
  ranking.IRankingResponses &
  previews.IPreviewsResponses &
  settings.ISettingsResponses;
type IBackgroundHandlers = IHandlers<IBackgroundMessages, IBackgroundResponses>;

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

interface IBackgroundMessageContext {
  popupDocumentRevisions: Map<number, number>;
  popupSnapshots: Map<number, IPopupSnapshot>;
  popupMessageTimeout: number;
  activateTab(tab: ChromeTab): Promise<void>;
  openGesturePopup(
    point: IPopupPoint,
    requestId: string,
    sender: chrome.runtime.MessageSender
  ): Promise<boolean>;
  deliverPopupRequest(
    tab: ITab,
    send: (
      target: IPopupMessageTarget,
      isCurrent: () => boolean
    ) => Promise<boolean>
  ): Promise<boolean>;
  closeRegistryTab(tabId: number): Promise<void>;
  getPopupRankingInput(
    registry: TabRegistry,
    settings: ISettings,
    windowId?: number
  ): IRankingInput;
  getRankingFingerprint(input: IRankingInput): string;
  getTabVisitRanks(
    tabs: ChromeTab[],
    input: IRankingInput
  ): Record<string, number>;
  preparePopupRankingUpdate(
    ownerId: number,
    snapshot: IPopupSnapshot
  ): Promise<IPopupRankingUpdate | undefined>;
  isRankingSettingsSender(sender: chrome.runtime.MessageSender): boolean;
  deniedRankingSettings(): ranking.ISmartRankingSettings;
}

export function createBackgroundMessageListener(
  handlers: Partial<IBackgroundHandlers>
) {
  return handleMessage<IBackgroundMessages, IBackgroundResponses>(handlers, {
    messageTypes: Object.values(Message),
    quietTypes: [
      Message.GetTabPreview,
      Message.GetSmartRankingSettings,
      Message.SetSmartRankingConfig,
      Message.TestSmartRankingConfig,
    ],
  });
}

export function createBackgroundMessageHandlers(
  context: IBackgroundMessageContext
): Partial<IBackgroundHandlers> {
  const {
    popupDocumentRevisions,
    popupSnapshots,
    popupMessageTimeout: POPUP_MESSAGE_TIMEOUT,
    activateTab,
    openGesturePopup,
    deliverPopupRequest,
    closeRegistryTab,
    getPopupRankingInput,
    getRankingFingerprint,
    getTabVisitRanks,
    preparePopupRankingUpdate,
    isRankingSettingsSender,
    deniedRankingSettings,
  } = context;
  return {
    ...websiteGroupingHandlers,
    [Message.ContentScriptStarted]: async (_m, sender) => {
      log(`[ContentScriptStarted]`, sender.tab);
      if (sender.frameId !== 0 || sender.tab?.id === undefined) return;
      const tabId = sender.tab.id;
      const revision = popupDocumentRevisions.get(tabId);
      const registry = await ServiceFactory.getTabRegistry();
      // A late notification cannot certify the current document by tab ID alone.
      if (
        (await probePopupHost(tabId)) &&
        revision === popupDocumentRevisions.get(tabId)
      )
        registry.addToInitialized(checkTab(sender.tab));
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
    [Message.SWITCH_TAB]: async ({ selectedTab }) => {
      await activateTab(selectedTab);
    },
    [Message.OpenPopupFromGesture]: async ({ point, requestId }, sender) =>
      openGesturePopup(point, requestId, sender),
    [Message.DEMO_SETTINGS]: async () => {
      const settings = await ServiceFactory.getSettings();
      const registry = await ServiceFactory.getTabRegistry();
      registry.setNumberOfTabsToShow(settings.numberOfTabsToShow);
      const activeTab = await getActiveTab();
      if (!activeTab) {
        return;
      }
      const active = checkTab(activeTab);
      if (isCodeExecutionForbidden(active)) {
        const previousNormalTab = registry.findBackward(
          (tab) => !isCodeExecutionForbidden(tab)
        );
        if (previousNormalTab) {
          await activateTab(previousNormalTab as ChromeTab);
        }
        return;
      }
      notifyPreviewPopupShown(active.id);
      const delivered = await deliverPopupRequest(active, async (target) => {
        await sendTabMessageAndGetResponse(
          active.id,
          demoSettings(),
          target,
          POPUP_MESSAGE_TIMEOUT
        );
        return (await probePopupHost(active.id, target)) === true;
      });
      if (!delivered) {
        notifyPreviewPopupHidden(active.id);
      }
    },
    [Message.GET_MODEL]: async ({ popupId }, sender) => {
      const ownerId = sender.frameId === 0 ? sender.tab?.id : undefined;
      const validPopupId =
        typeof popupId === "string" &&
        popupId.length > 0 &&
        popupId.length <= 128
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
      const settings = await ServiceFactory.getSettings();
      const registry = await ServiceFactory.getTabRegistry();
      const senderWindowId = sender.tab?.windowId;
      const input = getPopupRankingInput(registry, settings, senderWindowId);
      const ranked = await getSmartRankingSnapshot(input);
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
      return {
        tabs: ranked.tabs as chrome.tabs.Tab[],
        tabVisitRanks: getTabVisitRanks(ranked.tabs, input),
        tabProbabilities: ranked.tabProbabilities,
        rankingPending: ranked.pending,
        tabPreviewIds:
          settings.isTabPreviewEnabled && !settings.isTabPreviewAutoEnabled
            ? await getAvailableTabPreviewIds(ranked.tabs)
            : [],
        settings,
        zoomFactor:
          sender.tab?.id !== undefined
            ? await chrome.tabs.getZoom(sender.tab.id)
            : await chrome.tabs.getZoom(),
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
    [Message.TogglePinTab]: async ({ tabId }) => {
      const registry = await ServiceFactory.getTabRegistry();
      ServiceFactory.cancelPinRecovery(tabId);
      registry.togglePin(tabId);
    },
    [Message.CloseTab]: async ({ tabId }) => {
      await closeRegistryTab(tabId);
    },
    [Message.CreateTab]: async (_m, sender) => {
      await chrome.tabs.create({ windowId: sender.tab?.windowId });
    },
    [Message.OpenTabPreview]: async (_m, sender) => {
      const owner = sender.tab;
      if (owner?.id === undefined || sender.frameId !== 0) return;
      notifyPreviewPopupShown(owner.id);
      const settings = await ServiceFactory.getSettings();
      if (!settings.isTabPreviewEnabled) return;
      const registry = await ServiceFactory.getTabRegistry();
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
    [Message.GetTabPreview]: async ({ token, tabId }, sender) => {
      if (
        sender.url !== chrome.runtime.getURL("preview/index.html") ||
        sender.frameId === 0 ||
        sender.tab?.id === undefined ||
        typeof token !== "string" ||
        !Number.isInteger(tabId)
      )
        return;
      return readTabPreview(token, tabId, sender.tab.id);
    },
    [Message.CloseTabPreview]: (_m, sender) => {
      if (sender.frameId === 0 && sender.tab?.id !== undefined) {
        notifyPreviewPopupHidden(sender.tab.id);
        popupSnapshots.delete(sender.tab.id);
      }
    },
    [Message.SetSettings]: async ({ settings }) => {
      log(`[Settings received]`, settings);
      const currentSettings = await ServiceFactory.getSettings();
      let pinchError: string | undefined;
      const changesPinchGesture =
        !settings ||
        Object.prototype.hasOwnProperty.call(settings, "isPinchGestureEnabled");
      if (settings) {
        const next = { ...settings };
        if (
          next.isPinchGestureEnabled === true &&
          !(await chrome.permissions.contains({
            origins: PINCH_GESTURE_ORIGINS,
          }))
        ) {
          next.isPinchGestureEnabled = false;
          pinchError = "Website access is required for pinch to open.";
        }
        await currentSettings.update(next);
      } else {
        await currentSettings.reset();
        await resetSmartRanking();
      }
      if (
        currentSettings.isTabPreviewEnabled &&
        !(await chrome.permissions.contains({ origins: ["<all_urls>"] }))
      ) {
        await currentSettings.update({ isTabPreviewEnabled: false });
      }
      await setTabPreviewsEnabled(currentSettings.isTabPreviewEnabled);
      if (changesPinchGesture) {
        try {
          await setPinchGesturesEnabled(currentSettings.isPinchGestureEnabled);
        } catch (error) {
          await currentSettings.update({ isPinchGestureEnabled: false });
          log("[Pinch gesture registration failed]", error);
          pinchError = error instanceof Error ? error.message : String(error);
        }
      }
      scheduleSmartRanking();
      return { error: pinchError };
    },
    [Message.GetPinchGestureState]: async () => {
      // Do not await gesture initialization here: it is waiting for this reply.
      const { settings } = await chrome.storage.local.get("settings");
      return (
        settings?.isPinchGestureEnabled === true &&
        (await chrome.permissions.contains({ origins: PINCH_GESTURE_ORIGINS }))
      );
    },
    [Message.GetSettings]: async () => {
      log(`[Settings requested]`);
      const currentSettings = await ServiceFactory.getSettings();
      return currentSettings.getSettingsObject();
    },
    [Message.GetSmartRankingSettings]: async (_m, sender) => {
      if (!isRankingSettingsSender(sender)) return deniedRankingSettings();
      return getSmartRankingSettings();
    },
    [Message.SetSmartRankingConfig]: async ({ config, providers }, sender) => {
      if (!isRankingSettingsSender(sender)) return deniedRankingSettings();
      return saveSmartRankingConfig(config, providers);
    },
    [Message.TestSmartRankingConfig]: async ({ config }, sender) => {
      if (!isRankingSettingsSender(sender)) {
        return {
          ok: false,
          message: "Open the extension settings to test smart ranking.",
        };
      }
      return testSmartRankingConfig(config);
    },
  };
}
