import type { IHandlers } from "../../platform/messaging/dispatcher";
import { TabsMessage as Message } from "./contracts";
import type { ITabsMessages, ITabsResponses } from "./contracts";
import { TabService } from "./service";
import { activateTab, closeRegistryTab } from "./lifecycle";
import { websiteGroupingHandlers } from "./grouping-handlers";

export const tabHandlers: Partial<IHandlers<ITabsMessages, ITabsResponses>> = {
  ...websiteGroupingHandlers,

  [Message.SWITCH_TAB]: async ({ selectedTab }) => {
    await activateTab(selectedTab);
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
