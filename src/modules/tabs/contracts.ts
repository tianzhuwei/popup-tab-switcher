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

export interface ITabContextGroup {
  id: number;
  title: string;
  color: chrome.tabGroups.ColorEnum;
}

export interface ITabContextWindow {
  id: number;
  title: string;
  tabCount: number;
}

export interface ITabContextResult {
  status: "ready" | "permission-denied" | "error";
  hasGroupPermission: boolean;
  tabId?: number;
  windowId?: number;
  groupId?: number;
  isPinned?: boolean;
  groups: ITabContextGroup[];
  windows?: ITabContextWindow[];
  error?: string;
}

export type TabContextAction =
  | "duplicate"
  | "new-group"
  | "add-to-group"
  | "remove-from-group"
  | "move-to-window"
  | "move-to-existing-window";

export interface ITabContextActionResult {
  status: "done" | "permission-denied" | "error";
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
  GetTabContext = "GetTabContext",
  PerformTabContextAction = "PerformTabContextAction",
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

export function getTabContext(tabId: number, requestPermission = false) {
  return { type: TabsMessage.GetTabContext, tabId, requestPermission } as const;
}

export function performTabContextAction(
  tabId: number,
  action: TabContextAction,
  groupId?: number,
  windowId?: number
) {
  return {
    type: TabsMessage.PerformTabContextAction,
    tabId,
    action,
    ...(groupId === undefined ? {} : { groupId }),
    ...(windowId === undefined ? {} : { windowId }),
  } as const;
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
  [TabsMessage.GetTabContext]: ReturnType<typeof getTabContext>;
  [TabsMessage.PerformTabContextAction]: ReturnType<
    typeof performTabContextAction
  >;
}

export interface ITabsResponses {
  [TabsMessage.SWITCH_TAB]: void;
  [TabsMessage.TogglePinTab]: void;
  [TabsMessage.CloseTab]: void;
  [TabsMessage.CreateTab]: void;
  [TabsMessage.GetWebsiteGroupingState]: IWebsiteGroupingState;
  [TabsMessage.GroupTabsByWebsite]: IWebsiteGroupingResult;
  [TabsMessage.UndoWebsiteGrouping]: IWebsiteGroupingResult;
  [TabsMessage.GetTabContext]: ITabContextResult;
  [TabsMessage.PerformTabContextAction]: ITabContextActionResult;
}
