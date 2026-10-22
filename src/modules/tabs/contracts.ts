import type { ISelectionTrace } from "../activity/trace-contracts";

type ChromeTab = chrome.tabs.Tab;

/** Internal registry shape; checkTab warns about missing API fields without filling them. */
export interface ITab extends chrome.tabs.Tab {
  id: number;
  url: string;
  windowId: number;
}

export interface IWebsiteGroupingState {
  canUndo: boolean;
}

export interface IWebsiteGroupingResult extends IWebsiteGroupingState {
  status:
    | "grouped"
    | "undone"
    | "nothing-to-group"
    | "nothing-to-undo"
    | "permission-denied"
    | "busy"
    | "error";
  groupCount: number;
  error?: string;
}

export enum TabsMessage {
  SWITCH_TAB = "SWITCH_TAB",
  TogglePinTab = "TogglePinTab",
  CloseTab = "CloseTab",
  CreateTab = "CreateTab",
  GetWebsiteGroupingState = "GetWebsiteGroupingState",
  GroupTabsByWebsite = "GroupTabsByWebsite",
  UndoWebsiteGrouping = "UndoWebsiteGrouping",
}

export function switchTab(
  selectedTab: ChromeTab,
  selectionTrace?: ISelectionTrace
) {
  return {
    type: TabsMessage.SWITCH_TAB,
    selectedTab,
    ...(selectionTrace ? { selectionTrace } : {}),
  } as const;
}

export function togglePinTab(tabId: number) {
  return { type: TabsMessage.TogglePinTab, tabId } as const;
}

export function closeTab(tabId: number) {
  return { type: TabsMessage.CloseTab, tabId } as const;
}

export function createTab() {
  return { type: TabsMessage.CreateTab } as const;
}

export function getWebsiteGroupingState() {
  return { type: TabsMessage.GetWebsiteGroupingState } as const;
}

export function groupTabsByWebsite() {
  return { type: TabsMessage.GroupTabsByWebsite } as const;
}

export function undoWebsiteGrouping() {
  return { type: TabsMessage.UndoWebsiteGrouping } as const;
}

export interface ITabsMessages {
  [TabsMessage.SWITCH_TAB]: ReturnType<typeof switchTab>;
  [TabsMessage.TogglePinTab]: ReturnType<typeof togglePinTab>;
  [TabsMessage.CloseTab]: ReturnType<typeof closeTab>;
  [TabsMessage.CreateTab]: ReturnType<typeof createTab>;
  [TabsMessage.GetWebsiteGroupingState]: ReturnType<
    typeof getWebsiteGroupingState
  >;
  [TabsMessage.GroupTabsByWebsite]: ReturnType<typeof groupTabsByWebsite>;
  [TabsMessage.UndoWebsiteGrouping]: ReturnType<typeof undoWebsiteGrouping>;
}

export interface ITabsResponses {
  [TabsMessage.SWITCH_TAB]: void;
  [TabsMessage.TogglePinTab]: void;
  [TabsMessage.CloseTab]: void;
  [TabsMessage.CreateTab]: void;
  [TabsMessage.GetWebsiteGroupingState]: IWebsiteGroupingState;
  [TabsMessage.GroupTabsByWebsite]: IWebsiteGroupingResult;
  [TabsMessage.UndoWebsiteGrouping]: IWebsiteGroupingResult;
}
