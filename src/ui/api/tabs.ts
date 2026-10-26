import * as messages from "../../modules/tabs/contracts";
import type {
  IWebsiteGroupingResult,
  IWebsiteGroupingState,
  ITabContextResult,
  ITabContextActionResult,
  TabContextAction,
} from "../../modules/tabs/contracts";
import type { ISelectionTrace } from "../../modules/activity/trace-contracts";
import {
  sendMessage,
  sendMessageAndGetResponse,
} from "../../platform/messaging/transport";

const TAB_READ_TIMEOUT = 5000;
// Permission prompts and multi-group operations can legitimately take longer.
const TAB_ACTION_TIMEOUT = 60000;

function requestTabs<Response>(
  message: { type: messages.TabsMessage },
  timeoutMs: number
): Promise<Response> {
  return sendMessageAndGetResponse<Response>(message, timeoutMs).catch(
    (error: unknown) => {
      if (
        error instanceof Error &&
        error.message === "Extension message timed out."
      )
        console.warn(
          "[Popup Tab Switcher] Tab request timed out:",
          message.type
        );
      throw error;
    }
  );
}

export function switchTab(
  selectedTab: chrome.tabs.Tab,
  selectionTrace?: ISelectionTrace
) {
  return sendMessage(messages.switchTab(selectedTab, selectionTrace));
}

export function togglePinTab(tabId: number) {
  return sendMessage(messages.togglePinTab(tabId));
}

export function closeTab(tabId: number) {
  return sendMessage(messages.closeTab(tabId));
}

export function createTab() {
  return sendMessage(messages.createTab());
}

export function getWebsiteGroupingState(): Promise<IWebsiteGroupingState> {
  return requestTabs(messages.getWebsiteGroupingState(), TAB_READ_TIMEOUT);
}

export function groupTabsByWebsite(): Promise<IWebsiteGroupingResult> {
  return requestTabs(messages.groupTabsByWebsite(), TAB_ACTION_TIMEOUT);
}

export function undoWebsiteGrouping(): Promise<IWebsiteGroupingResult> {
  return requestTabs(messages.undoWebsiteGrouping(), TAB_ACTION_TIMEOUT);
}

export function getTabContext(
  tabId: number,
  requestPermission = false
): Promise<ITabContextResult> {
  return requestTabs(
    messages.getTabContext(tabId, requestPermission),
    requestPermission ? TAB_ACTION_TIMEOUT : TAB_READ_TIMEOUT
  );
}

export function performTabContextAction(
  tabId: number,
  action: TabContextAction,
  groupId?: number,
  windowId?: number
): Promise<ITabContextActionResult> {
  return requestTabs(
    messages.performTabContextAction(tabId, action, groupId, windowId),
    TAB_ACTION_TIMEOUT
  );
}
