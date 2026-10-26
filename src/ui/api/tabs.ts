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
  return sendMessageAndGetResponse(messages.getWebsiteGroupingState());
}

export function groupTabsByWebsite(): Promise<IWebsiteGroupingResult> {
  return sendMessageAndGetResponse(messages.groupTabsByWebsite());
}

export function undoWebsiteGrouping(): Promise<IWebsiteGroupingResult> {
  return sendMessageAndGetResponse(messages.undoWebsiteGrouping());
}

export function getTabContext(
  tabId: number,
  requestPermission = false
): Promise<ITabContextResult> {
  return sendMessageAndGetResponse(
    messages.getTabContext(tabId, requestPermission)
  );
}

export function performTabContextAction(
  tabId: number,
  action: TabContextAction,
  groupId?: number,
  windowId?: number
): Promise<ITabContextActionResult> {
  return sendMessageAndGetResponse(
    messages.performTabContextAction(tabId, action, groupId, windowId)
  );
}
