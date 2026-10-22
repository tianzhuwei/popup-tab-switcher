import { Command, Port } from "../platform/chrome/constants";
import {
  closePopup,
  selectTab,
  showPopupFromGesture,
} from "../modules/switcher/contracts";
import type { IPopupPoint } from "../modules/switcher/contracts";
import type { IPopupRankingUpdate } from "../modules/ranking/contracts";
import { sendTabMessageAndGetResponse } from "../platform/messaging/transport";
import {
  createBackgroundMessageHandlers,
  createBackgroundMessageListener,
} from "./message-handlers";
import type { IPopupSnapshot } from "./message-handlers";
import isCodeExecutionForbidden from "../platform/chrome/is-code-execution-forbidden";
import { isBrowserFocused } from "../platform/chrome/is-browser-focused";
import { checkTab } from "../modules/tabs/check-tab";
import type { ITab } from "../modules/tabs/contracts";
import { log } from "../platform/logging/logger";
import { ServiceFactory } from "./services-legacy";
import { getActiveTab } from "../modules/tabs/get-active-tab";
import {
  IPopupMessageTarget,
  probePopupHost,
} from "../modules/switcher/popup-host";

import { initPinchGestures } from "../modules/switcher/pinch-registration";
import { PINCH_GESTURE_ORIGINS } from "../modules/switcher/pinch-gesture";
import {
  getAvailableTabPreviewIds,
  initTabPreviews,
  notifyPreviewPopupHidden,
  notifyPreviewPopupShown,
  setTabPreviewsEnabled,
} from "../modules/previews/service";
import {
  initSmartRanking,
  requestSmartRankingSnapshot,
} from "../modules/ranking/service";

import {
  defaultSmartRankingConfig,
  normalizeSmartRankingProviders,
} from "../modules/ranking/config";
import { createRankingInput, IRankingInput } from "../modules/ranking/policy";
import type { ISettings } from "../modules/settings/contracts";
import TabRegistry from "../modules/tabs/tab-registry";

type ChromeTab = chrome.tabs.Tab;
type IPort = chrome.runtime.Port;
const suppressAutoSwitchTabIds = new Set<number>();
const CLOSE_TAB_MENU_ID = "close-current-tab";
const gesturePopupRequests = new Set<number>();
const popupDocumentRevisions = new Map<number, number>();
let popupDocumentEpoch = 0;
const popupInitializations = new Map<
  number,
  { revision: number; promise: Promise<boolean> }
>();
const POPUP_MESSAGE_TIMEOUT = 8000;

const popupSnapshots = new Map<number, IPopupSnapshot>();

// Tracks the requested tab while asynchronous activation events arrive.
let tabIdToBeActivated: undefined | number;

initTabPreviews();
initSmartRanking();
initPinchGestures();
initListeners();

function initListeners() {
  /** NOTE:
   *  The order of events on tab creation in a new window:
   *  1. Tab created
   *  2. Window activated (focus changed)
   *  3. Tab activated
   */
  chrome.tabs.onCreated.addListener(handleTabCreation);
  chrome.windows.onFocusChanged.addListener(handleWindowActivation);
  chrome.tabs.onActivated.addListener(handleTabActivation);
  chrome.tabs.onUpdated.addListener(handleTabUpdate);
  chrome.tabs.onRemoved.addListener(handleTabRemove);
  chrome.tabs.onMoved.addListener(() =>
    ServiceFactory.scheduleRegistryRefresh()
  );
  chrome.tabs.onAttached.addListener(() =>
    ServiceFactory.scheduleRegistryRefresh()
  );
  chrome.tabs.onDetached.addListener(() =>
    ServiceFactory.scheduleRegistryRefresh()
  );
  chrome.tabs.onReplaced.addListener((addedId, removedId) => {
    ServiceFactory.replaceTab(addedId, removedId).catch((error) =>
      log("[Tab replacement failed]", error)
    );
  });
  chrome.runtime.onConnect.addListener(handleConnection);
  chrome.commands.onCommand.addListener(handleCommand);
  chrome.runtime.onMessage.addListener(
    createBackgroundMessageListener(
      createBackgroundMessageHandlers({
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
      })
    )
  );
  chrome.permissions.onRemoved.addListener(() => {
    void chrome.permissions
      .contains({ origins: ["<all_urls>"] })
      .then(async (granted) => {
        if (!granted) {
          const settings = await ServiceFactory.getSettings();
          if (settings.isTabPreviewEnabled) {
            await settings.update({ isTabPreviewEnabled: false });
          }
          await setTabPreviewsEnabled(false);
        }
      })
      .catch((error) => log("[Tab preview permission update failed]", error));
  });
  chrome.runtime.onInstalled.addListener(() => {
    installCloseTabMenu();
    removeLegacyBlankCloseGesture().catch((error) =>
      log("[Legacy gesture cleanup failed]", error)
    );
  });
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === CLOSE_TAB_MENU_ID && tab?.id !== undefined) {
      closeRegistryTab(tab.id).catch((error) =>
        log("[Context menu close failed]", error)
      );
    }
  });
  // Clear the legacy redirect for installations that registered it previously.
  chrome.runtime.setUninstallURL("");
}

function installCloseTabMenu(): void {
  chrome.contextMenus.remove(CLOSE_TAB_MENU_ID, () => {
    // A fresh installation has no previous item to remove.
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: CLOSE_TAB_MENU_ID,
        title: "关闭标签页",
        contexts: ["all"],
      },
      () => {
        if (chrome.runtime.lastError) {
          log("[Context menu registration failed]", chrome.runtime.lastError);
        }
      }
    );
  });
}

async function removeLegacyBlankCloseGesture(): Promise<void> {
  const scripts = await chrome.scripting.getRegisteredContentScripts({
    ids: ["blank-double-click-close"],
  });
  if (scripts.length) {
    await chrome.scripting.unregisterContentScripts({
      ids: ["blank-double-click-close"],
    });
  }
  const settings = await ServiceFactory.getSettings();
  const legacy = settings as typeof settings & {
    isDoubleClickClosingTab?: boolean;
  };
  if (Object.prototype.hasOwnProperty.call(legacy, "isDoubleClickClosingTab")) {
    delete legacy.isDoubleClickClosingTab;
    // Also turns off any old injected listener still observing this setting.
    await settings.update({});
  }
}

async function switchToPreviousTab() {
  const registry = await ServiceFactory.getTabRegistry();
  const previousTab = registry.getPreviouslyActive();
  if (previousTab) {
    await activateTab(previousTab as ChromeTab);
  }
}

async function handleCommand(command: string) {
  const activeTab = await getActiveTab();
  if (!activeTab) {
    return;
  }
  log(`[handleCommand]`, activeTab.id, activeTab.title);
  const active = checkTab(activeTab);
  if (isCodeExecutionForbidden(active)) {
    // If the content script can't be initialized then switch to the previous tab.
    // TODO: Create popup window in the center of a screen and show PTS in it.
    await switchToPreviousTab();
    return;
  }
  notifyPreviewPopupShown(active.id);
  const delivered = await deliverPopupRequest(
    active,
    async (target, isCurrent) => {
      const [current, isFocused] = await Promise.all([
        getActiveTab(),
        isBrowserFocused(),
      ]);
      if (!isCurrent() || current?.id !== active.id || !isFocused) return false;
      // PDF documents need this activation before their focus check.
      await activateTab(activeTab as ChromeTab);
      if (!isCurrent()) return false;
      await sendTabMessageAndGetResponse(
        active.id,
        selectTab(command === Command.NEXT ? 1 : -1),
        target,
        POPUP_MESSAGE_TIMEOUT
      );
      return (await probePopupHost(active.id, target)) === true;
    }
  );
  if (!delivered) {
    notifyPreviewPopupHidden(active.id);
    // Tab initialization may fail due to different reasons:
    // - the page is not loaded,
    // - the initialization timeout passed.
    // If this happens we are switching to the previous tab
    const [current, isFocused] = await Promise.all([
      getActiveTab(),
      isBrowserFocused(),
    ]);
    if (current?.id === active.id && isFocused) await switchToPreviousTab();
  }
}

async function openGesturePopup(
  point: IPopupPoint,
  requestId: string,
  sender: chrome.runtime.MessageSender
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
  gesturePopupRequests.add(tabId);
  try {
    const settings = await ServiceFactory.getSettings();
    if (
      !settings.isPinchGestureEnabled ||
      !(await chrome.permissions.contains({ origins: PINCH_GESTURE_ORIGINS }))
    )
      return false;
    const activeTab = await getActiveTab();
    // SPA history updates can change the URL without changing the target document.
    if (
      activeTab?.id !== tabId ||
      (!sender.documentId && activeTab.url !== sender.url) ||
      isCodeExecutionForbidden(checkTab(activeTab))
    )
      return false;
    notifyPreviewPopupShown(tabId);
    // Do not deliver a delayed gesture to a document reached by navigation.
    const target: IPopupMessageTarget = {
      frameId: 0,
    };
    if (sender.documentId) target.documentId = sender.documentId;
    const shown = await deliverPopupRequest(
      checkTab(activeTab),
      async () => {
        const current = await getActiveTab();
        if (
          current?.id !== tabId ||
          (!sender.documentId && current.url !== sender.url) ||
          !settings.isPinchGestureEnabled ||
          !(await isBrowserFocused())
        )
          return false;
        return (
          (await sendTabMessageAndGetResponse(
            tabId,
            showPopupFromGesture(point, requestId),
            target,
            POPUP_MESSAGE_TIMEOUT
          )) === true
        );
      },
      target
    );
    if (shown !== true) {
      notifyPreviewPopupHidden(tabId);
      return false;
    }
    return true;
  } catch (error) {
    notifyPreviewPopupHidden(tabId);
    log("[Pinch popup unavailable]", error);
    return false;
  } finally {
    gesturePopupRequests.delete(tabId);
  }
}

async function handleWindowActivation(windowId: number) {
  log(`[handleWindowActivation start]`, windowId);
  // Do not react on windows without ids.
  // This happens on each window activation in some Linux window managers.
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    return;
  }
  await handleTabActivation();
}

async function handleTabActivation(info?: chrome.tabs.TabActiveInfo) {
  const registry = await ServiceFactory.getTabRegistry();
  log(`[handleTabActivation info]`, info);
  const isNotTheTargetTab =
    tabIdToBeActivated && tabIdToBeActivated !== info?.tabId;
  if (isNotTheTargetTab) {
    log(
      `[handleTabActivation is skipped because previous tab activation is in process]`
    );
    return;
  }
  const active = await getActiveTab();
  // the tab can be instantly closed and therefore currentTab can be null
  if (active) {
    const activatedTabWasClosed = info && info.tabId !== active.id;
    if (activatedTabWasClosed) {
      registry.setActive(info.tabId);
    } else {
      registry.push(checkTab(active));
    }
  }
  log(`[handleTabActivation end]`, active?.id);
}

async function handleTabCreation(tab: ChromeTab) {
  ServiceFactory.scheduleRegistryRefresh();
  const registry = await ServiceFactory.getTabRegistry();
  if (tab.active) {
    registry.push(checkTab(tab));
  } else {
    registry.pushUnderTop(checkTab(tab));
  }
  log(`[handleTabCreation end]`, tab.id);
}

async function handleTabUpdate(
  tabId: number,
  changeInfo: chrome.tabs.TabChangeInfo,
  tab: ChromeTab
) {
  const isLoading = changeInfo.status === "loading";
  if (isLoading) {
    popupDocumentRevisions.set(tabId, ++popupDocumentEpoch);
    popupInitializations.delete(tabId);
    popupSnapshots.delete(tabId);
    notifyPreviewPopupHidden(tabId);
  }
  const hasRecoveryMetadata =
    changeInfo.url !== undefined ||
    changeInfo.title !== undefined ||
    changeInfo.status !== undefined ||
    changeInfo.discarded !== undefined;
  if (hasRecoveryMetadata) {
    ServiceFactory.scheduleRegistryRefresh();
  }
  const registry = await ServiceFactory.getTabRegistry();
  // Restored/discarded tabs may supply their identity without a complete event.
  if (hasRecoveryMetadata) {
    registry.update(checkTab(tab));
  }
  if (changeInfo.status === "complete") {
    log(`[handleTabUpdate tabId]`, tabId, tab.title);
  }
}

async function handleTabRemove(tabId: number) {
  popupDocumentRevisions.delete(tabId);
  popupInitializations.delete(tabId);
  popupSnapshots.delete(tabId);
  ServiceFactory.scheduleRegistryRefresh();
  const registry = await ServiceFactory.getTabRegistry();
  log(`[handleTabRemove start]`, tabId);
  ServiceFactory.cancelPinRecovery(tabId, true);
  registry.remove(tabId);
  if (suppressAutoSwitchTabIds.has(tabId)) {
    suppressAutoSwitchTabIds.delete(tabId);
    return;
  }
  const settings = await ServiceFactory.getSettings();
  const isSwitchingNeeded = settings.isSwitchingToPreviouslyUsedTab;
  if (isSwitchingNeeded) {
    const currentTab = registry.getActive();
    if (currentTab) {
      log(
        `[handleTabRemove will activate tab]`,
        currentTab.id,
        currentTab.title
      );
      await activateTab(currentTab as ChromeTab);
    }
  }
}

function getPopupRankingInput(
  registry: TabRegistry,
  settings: ISettings,
  windowId?: number
): IRankingInput {
  return createRankingInput(
    registry,
    settings.isShowingTabsFromAllWindows,
    windowId
  );
}

function getRankingFingerprint(input: IRankingInput): string {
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

function getTabVisitRanks(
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

async function preparePopupRankingUpdate(
  ownerId: number,
  snapshot: IPopupSnapshot
): Promise<IPopupRankingUpdate | undefined> {
  const input = snapshot.rankingInput;
  if (!input || !snapshot.popupId) return;
  const ranked = await requestSmartRankingSnapshot(input);
  if (!ranked || popupSnapshots.get(ownerId) !== snapshot) return;
  const [owner, settings, registry] = await Promise.all([
    chrome.tabs.get(ownerId),
    ServiceFactory.getSettings(),
    ServiceFactory.getTabRegistry(),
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
      getPopupRankingInput(registry, settings, owner.windowId)
    ) !== snapshot.rankingFingerprint
  )
    return;
  const tabPreviewIds =
    settings.isTabPreviewEnabled && !settings.isTabPreviewAutoEnabled
      ? await getAvailableTabPreviewIds(ranked.tabs)
      : [];
  if (popupSnapshots.get(ownerId) !== snapshot) return;
  // A locked popup can retain its initial rows; preview sessions may serve either snapshot.
  snapshot.tabIds = [
    ...new Set([
      ...(snapshot.tabIds || []),
      ...ranked.tabs.map((tab) => tab.id),
    ]),
  ];
  return {
    popupId: snapshot.popupId,
    tabs: ranked.tabs,
    tabVisitRanks: getTabVisitRanks(ranked.tabs, input),
    tabProbabilities: ranked.tabProbabilities,
    tabPreviewIds,
  };
}

function isRankingSettingsSender(
  sender: chrome.runtime.MessageSender
): boolean {
  return (
    sender.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL("settings/index.html") &&
    (sender.frameId === undefined || sender.frameId === 0)
  );
}

function deniedRankingSettings() {
  return {
    config: { ...defaultSmartRankingConfig },
    providers: normalizeSmartRankingProviders(
      undefined,
      defaultSmartRankingConfig
    ),
    status: {
      state: "error" as const,
      message: "Open the extension settings to configure smart ranking.",
    },
  };
}

async function closeRegistryTab(tabId: number): Promise<void> {
  await ServiceFactory.getTabRegistry();
  suppressAutoSwitchTabIds.add(tabId);
  try {
    await chrome.tabs.remove(tabId);
    ServiceFactory.cancelPinRecovery(tabId, true);
  } catch (error) {
    suppressAutoSwitchTabIds.delete(tabId);
    throw error;
  }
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
  target: IPopupMessageTarget = { frameId: 0 }
): Promise<boolean> {
  const revision = getPopupDocumentRevision(tab.id);
  const pending = popupInitializations.get(tab.id);
  if (pending?.revision === revision) return pending.promise;
  const isCurrent = () => revision === popupDocumentRevisions.get(tab.id);
  const promise = (async () => {
    const registry = await ServiceFactory.getTabRegistry();
    if (!isCurrent()) return false;
    // The page may have replaced the host, or the worker may have restarted.
    const existingHost = await probePopupHost(tab.id, target);
    if (existingHost === true) {
      if (!isCurrent()) return false;
      registry.addToInitialized(tab);
      return true;
    }
    if (!isCurrent() || existingHost === undefined) return false;
    const initialization = registry.tabInitializations.get(tab.id);
    if (initialization) {
      // An injection from the previous document still has its own short deadline.
      await initialization.promise;
      if (!isCurrent()) return false;
      const pendingHost = await probePopupHost(tab.id, target);
      if (pendingHost === true) {
        if (!isCurrent()) return false;
        registry.addToInitialized(tab);
        return true;
      }
      if (!isCurrent() || pendingHost === undefined) return false;
    }
    await registry.startInitialization(tab).promise;
    // Started can arrive late from an older document. Only the live host counts.
    const ready = await probePopupHost(tab.id, target);
    if (!isCurrent()) return false;
    if (ready === true) registry.addToInitialized(tab);
    return ready === true;
  })()
    .catch((error) => {
      log("[Popup initialization failed]", tab.id, error);
      return false;
    })
    .finally(() => {
      if (popupInitializations.get(tab.id)?.promise === promise)
        popupInitializations.delete(tab.id);
    });
  popupInitializations.set(tab.id, { revision, promise });
  return promise;
}

async function deliverPopupRequest(
  tab: ITab,
  send: (
    target: IPopupMessageTarget,
    isCurrent: () => boolean
  ) => Promise<boolean>,
  target: IPopupMessageTarget = { frameId: 0 }
): Promise<boolean> {
  const revision = getPopupDocumentRevision(tab.id);
  const isCurrent = () => revision === popupDocumentRevisions.get(tab.id);
  for (let attempt = 0; attempt < 2 && isCurrent(); attempt += 1) {
    if (!(await initializeContentScript(tab, target)) || !isCurrent())
      return false;
    try {
      if ((await send(target, isCurrent)) && isCurrent()) return true;
    } catch (error) {
      log("[Popup request failed]", tab.id, error);
    }
    // Never replay a timed-out operation while its original live host can finish.
    if (!isCurrent() || (await probePopupHost(tab.id, target)) !== false)
      return false;
    if (attempt === 1 || !isCurrent()) return false;
  }
  return false;
}

async function activateTab({ id, windowId }: ChromeTab) {
  log(`[tab activation is started]`, { id, windowId });
  tabIdToBeActivated = id;
  try {
    // The tab can disappear before update; the catch below handles that race.
    // @ts-expect-error Todo: fix this
    await chrome.tabs.update(id, { active: true });
    if (await isBrowserFocused()) {
      await chrome.windows.update(windowId, { focused: true });
    }
  } catch (e) {
    console.error(
      `Can not activate the tab id: ${id}, windowId: ${windowId}`,
      e
    );
  } finally {
    tabIdToBeActivated = undefined;
    log(`[tab activation is finished]`, { id, windowId });
  }
}

function handleConnection(port: IPort) {
  if (Port.POPUP_SCRIPT === port.name) {
    port.onDisconnect.addListener(closeSwitcherInActiveTab);
  }
}

async function closeSwitcherInActiveTab() {
  const currentTab = await getActiveTab();
  if (currentTab?.id !== undefined) {
    await sendTabMessageAndGetResponse(
      currentTab.id,
      closePopup(),
      { frameId: 0 },
      POPUP_MESSAGE_TIMEOUT
    ).catch((error) => log("[Popup close unavailable]", error));
  }
}
