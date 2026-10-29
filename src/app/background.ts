import { Port } from "../platform/chrome/constants";
import {
  createBackgroundMessageHandlers,
  createBackgroundMessageListener,
} from "./message-handlers";
import { log } from "../platform/logging/logger";
import {
  recordRuntimeDebug,
  recordRuntimeError,
} from "../platform/logging/runtime-debug";
import { initializeRuntimeDebugBackground } from "../platform/logging/runtime-debug-store";
import { SettingsService } from "../modules/settings/service";
import { TabService } from "../modules/tabs/service";
import { clearWebsiteGroupingWindow } from "../modules/tabs/grouping";
import {
  handleWindowActivation,
  handleTabActivation,
  handleTabCreation,
  handleTabUpdate,
  handleTabRemove,
  closeRegistryTab,
} from "../modules/tabs/lifecycle";
import {
  handleCommand,
  closeSwitcherInActiveTab,
  invalidatePopupOnUpdate,
  invalidatePopupOnRemove,
} from "../modules/switcher/service";
import { initPageGestures } from "../modules/switcher/pinch-registration";
import {
  initTabPreviews,
  setTabPreviewsEnabled,
} from "../modules/previews/service";
import {
  initSmartRanking,
  getSmartRankingSettings,
} from "../modules/ranking/service";
import { getLearningCoordinator } from "../modules/activity/learning-service";
import { initActivityCollection } from "../modules/activity/collection";
import { initActivityCollector } from "../modules/activity/collector";
import {
  initActivityFocus,
  isActivityFocusCheckpointWake,
  prepareStatisticsFocus,
} from "../modules/activity/focus/observer";
import { interruptPendingInferences } from "../modules/activity/inference-recorder";
import {
  recoverDecisionRecords,
  interruptDecisionRecords,
} from "../modules/activity/decision-recorder";

type IPort = chrome.runtime.Port;
const CLOSE_TAB_MENU_ID = "close-current-tab";

initializeRuntimeDebugBackground();

initActivityCollection({
  recover: async (context) => {
    await Promise.all([
      recoverDecisionRecords(context),
      interruptPendingInferences(context, "runtime_replaced"),
    ]);
  },
  interrupt: async (context) => {
    await Promise.all([
      interruptDecisionRecords(context),
      interruptPendingInferences(context, "paused"),
    ]);
  },
});
// Wake listeners must be registered before any asynchronous settings work.
getLearningCoordinator().initializeListeners();
initTabPreviews();
initSmartRanking(() => !isActivityFocusCheckpointWake());
initPageGestures();
initListeners();
// Learning writes never delay existing listeners or popup operations.
initActivityCollector();
initActivityFocus();
// Local collection/import begins only after ranking's pending-clear recovery.
void getSmartRankingSettings()
  .then(() => getLearningCoordinator().initialize())
  .then(() => prepareStatisticsFocus())
  .catch(() => log("[Local learning initialization unavailable]"));

function initListeners() {
  /** NOTE:
   *  The order of events on tab creation in a new window:
   *  1. Tab created
   *  2. Window activated (focus changed)
   *  3. Tab activated
   */
  chrome.tabs.onCreated.addListener(handleTabCreation);
  chrome.windows.onFocusChanged.addListener(handleWindowActivation);
  chrome.windows.onFocusChanged.addListener((windowId) =>
    recordRuntimeDebug("window_focus_changed", { windowId })
  );
  chrome.windows.onRemoved.addListener((windowId) => {
    void clearWebsiteGroupingWindow(windowId).catch((error) =>
      log("[Closed window grouping cleanup failed]", error)
    );
  });
  chrome.tabs.onActivated.addListener(handleTabActivation);
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) =>
    recordRuntimeDebug("tab_activated", { tabId, windowId })
  );
  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    invalidatePopupOnUpdate(tabId, changeInfo);
    return handleTabUpdate(tabId, changeInfo, tab);
  });
  chrome.tabs.onRemoved.addListener(async (tabId, removeInfo) => {
    invalidatePopupOnRemove(tabId);
    return handleTabRemove(tabId, removeInfo);
  });
  chrome.tabs.onMoved.addListener(() => TabService.scheduleRegistryRefresh());
  chrome.tabs.onAttached.addListener(() =>
    TabService.scheduleRegistryRefresh()
  );
  chrome.tabs.onDetached.addListener(() =>
    TabService.scheduleRegistryRefresh()
  );
  chrome.tabs.onReplaced.addListener((addedId, removedId) => {
    TabService.replaceTab(addedId, removedId).catch((error) =>
      log("[Tab replacement failed]", error)
    );
  });
  chrome.runtime.onConnect.addListener(handleConnection);
  chrome.commands.onCommand.addListener((command) => {
    void handleCommand(command).catch((error) => {
      log("[Tab switcher command failed]", error);
      recordRuntimeError("delivery_failed", error);
    });
  });
  chrome.runtime.onMessage.addListener(
    createBackgroundMessageListener(createBackgroundMessageHandlers())
  );
  chrome.permissions.onRemoved.addListener(() => {
    void chrome.permissions
      .contains({ origins: ["<all_urls>"] })
      .then(async (granted) => {
        if (!granted) {
          const settings = await SettingsService.getSettings();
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
  const settings = await SettingsService.getSettings();
  const legacy = settings as typeof settings & {
    isDoubleClickClosingTab?: boolean;
  };
  if (Object.prototype.hasOwnProperty.call(legacy, "isDoubleClickClosingTab")) {
    delete legacy.isDoubleClickClosingTab;
    // Also turns off any old injected listener still observing this setting.
    await settings.update({});
  }
}

function handleConnection(port: IPort) {
  if (Port.POPUP_SCRIPT === port.name) {
    recordRuntimeDebug("settings_connected");
    port.onDisconnect.addListener(() => {
      recordRuntimeDebug("settings_disconnected");
    });
    port.onDisconnect.addListener(closeSwitcherInActiveTab);
  }
}
