import { SettingsService } from "../settings/service";
import { TabService } from "./service";
import { getActiveTab } from "./get-active-tab";
import { checkTab } from "./check-tab";
import { isBrowserFocused } from "../../platform/chrome/is-browser-focused";
import { log } from "../../platform/logging/logger";

type ChromeTab = chrome.tabs.Tab;
const suppressAutoSwitchTabIds = new Set<number>();
// Tracks the requested tab while asynchronous activation events arrive.
let tabIdToBeActivated: undefined | number;

export async function handleWindowActivation(windowId: number) {
  log(`[handleWindowActivation start]`, windowId);
  // Do not react on windows without ids.
  // This happens on each window activation in some Linux window managers.
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    return;
  }
  await handleTabActivation();
}

export async function handleTabActivation(info?: chrome.tabs.TabActiveInfo) {
  const registry = await TabService.getTabRegistry();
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

export async function handleTabCreation(tab: ChromeTab) {
  TabService.scheduleRegistryRefresh();
  const registry = await TabService.getTabRegistry();
  if (tab.active) {
    registry.push(checkTab(tab));
  } else {
    registry.pushUnderTop(checkTab(tab));
  }
  log(`[handleTabCreation end]`, tab.id);
}

export async function handleTabUpdate(
  tabId: number,
  changeInfo: chrome.tabs.TabChangeInfo,
  tab: ChromeTab
) {
  const hasRecoveryMetadata =
    changeInfo.url !== undefined ||
    changeInfo.title !== undefined ||
    changeInfo.status !== undefined ||
    changeInfo.discarded !== undefined;
  if (hasRecoveryMetadata) {
    TabService.scheduleRegistryRefresh();
  }
  const registry = await TabService.getTabRegistry();
  // Restored/discarded tabs may supply their identity without a complete event.
  if (hasRecoveryMetadata) {
    registry.update(checkTab(tab));
  }
  if (changeInfo.status === "complete") {
    log(`[handleTabUpdate tabId]`, tabId, tab.title);
  }
}

export async function handleTabRemove(
  tabId: number,
  removeInfo?: chrome.tabs.TabRemoveInfo
) {
  TabService.scheduleRegistryRefresh();
  const registry = await TabService.getTabRegistry();
  log(`[handleTabRemove start]`, tabId);
  TabService.cancelPinRecovery(tabId, true);
  registry.remove(tabId);
  const suppressed = suppressAutoSwitchTabIds.delete(tabId);
  // Chrome owns focus while a whole window closes; do not reactivate its tabs.
  if (suppressed || removeInfo?.isWindowClosing) {
    return;
  }
  const settings = await SettingsService.getSettings();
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

export async function closeRegistryTab(tabId: number): Promise<void> {
  await TabService.getTabRegistry();
  suppressAutoSwitchTabIds.add(tabId);
  try {
    await chrome.tabs.remove(tabId);
    TabService.cancelPinRecovery(tabId, true);
  } catch (error) {
    suppressAutoSwitchTabIds.delete(tabId);
    throw error;
  }
}

export async function activateTab({
  id,
  windowId,
}: ChromeTab): Promise<boolean> {
  log(`[tab activation is started]`, { id, windowId });
  tabIdToBeActivated = id;
  try {
    // The tab can disappear before update; the catch below handles that race.
    // @ts-expect-error Todo: fix this
    await chrome.tabs.update(id, { active: true });
    if (await isBrowserFocused()) {
      await chrome.windows.update(windowId, { focused: true });
    }
    return true;
  } catch (e) {
    console.error(
      `Can not activate the tab id: ${id}, windowId: ${windowId}`,
      e
    );
    return false;
  } finally {
    tabIdToBeActivated = undefined;
    log(`[tab activation is finished]`, { id, windowId });
  }
}
