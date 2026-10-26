import type { IHandlers } from "../../platform/messaging/dispatcher";
import { TabsMessage as Message } from "./contracts";
import type { ITabsMessages, ITabsResponses } from "./contracts";
import { TabService } from "./service";
import { activateTab, closeRegistryTab } from "./lifecycle";
import { websiteGroupingHandlers } from "./grouping-handlers";
import { tabContextHandlers } from "./context-actions";
import {
  armDecisionSelection,
  completeDecisionSelection,
} from "../activity/decision-recorder";

export const tabHandlers: Partial<IHandlers<ITabsMessages, ITabsResponses>> = {
  ...websiteGroupingHandlers,
  ...tabContextHandlers,

  [Message.SWITCH_TAB]: async ({ selectedTab, selectionTrace }, sender) => {
    const action =
      selectionTrace && selectedTab.id !== undefined
        ? armDecisionSelection(selectionTrace, sender, selectedTab.id)
        : null;
    if (action && !action.execute) return;
    const success = await activateTab(selectedTab);
    if (action) {
      completeDecisionSelection(action.actionId, {
        success,
        alreadyCurrent:
          selectedTab.id === sender.tab?.id && sender.tab?.active === true,
      });
    }
  },
  [Message.TogglePinTab]: async ({ tabId }) => {
    const registry = await TabService.getTabRegistry();
    TabService.cancelPinRecovery(tabId);
    registry.togglePin(tabId);
  },
  [Message.CloseTab]: async ({ tabId }) => {
    await closeRegistryTab(tabId);
  },
  [Message.CreateTab]: async (_m, sender) => {
    await chrome.tabs.create({ windowId: sender.tab?.windowId });
  },
};
