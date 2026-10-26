import type { IHandlers } from "../../platform/messaging/dispatcher";
import { TabsMessage as Message } from "./contracts";
import type {
  ITabsMessages,
  ITabsResponses,
  ITabContextResult,
  ITabContextActionResult,
  TabContextAction,
} from "./contracts";

const GROUP_ACTIONS = new Set<TabContextAction>([
  "new-group",
  "add-to-group",
  "remove-from-group",
]);
const ACTIONS = new Set<TabContextAction>([
  "duplicate",
  ...GROUP_ACTIONS,
  "move-to-window",
  "move-to-existing-window",
]);

interface IOwner {
  tabId: number;
  windowId: number;
}

export const tabContextHandlers: Partial<
  IHandlers<ITabsMessages, ITabsResponses>
> = {
  [Message.GetTabContext]: async (
    { tabId, requestPermission },
    sender
  ): Promise<ITabContextResult> => {
    const owner = getOwner(sender);
    if (!owner || !isId(tabId) || typeof requestPermission !== "boolean")
      return contextError("This tab menu is unavailable. Reopen the switcher.");
    try {
      // Request synchronously in the explicit menu click's user-gesture stack.
      // Merely opening a context menu must never prompt for permission.
      const granted = await (requestPermission
        ? chrome.permissions.request({ permissions: ["tabGroups"] })
        : chrome.permissions.contains({ permissions: ["tabGroups"] }));
      const tab = await getTarget(owner, tabId);
      if (requestPermission && !granted)
        return {
          status: "permission-denied",
          hasGroupPermission: false,
          groups: [],
          error: "Tab group permission was not granted. Click to try again.",
        };
      const [groups, windows] = await Promise.all([
        granted ? chrome.tabGroups.query({ windowId: tab.windowId }) : [],
        chrome.windows.getAll({ populate: true, windowTypes: ["normal"] }),
      ]);
      const current = await getTarget(owner, tabId, tab.windowId);
      return {
        status: "ready",
        hasGroupPermission: granted,
        tabId,
        windowId: current.windowId,
        groupId: current.groupId,
        isPinned: current.pinned,
        groups: groups
          .filter((group) => group.windowId === current.windowId)
          .sort(
            (first, second) =>
              (first.title || "").localeCompare(second.title || "") ||
              first.id - second.id
          )
          .map((group) => ({
            id: group.id,
            title: group.title || "Untitled group",
            color: group.color,
          })),
        windows: windows
          .filter(
            (window) =>
              isId(window.id) &&
              window.id !== current.windowId &&
              window.type === "normal" &&
              Boolean(window.incognito) === Boolean(current.incognito)
          )
          .map((window) => {
            const title = window.tabs?.find((tab) => tab.active)?.title?.trim();
            return {
              id: window.id!,
              title:
                title && !/^[a-z][a-z+.-]*:\/\//i.test(title)
                  ? title.slice(0, 160)
                  : `Window ${window.id}`,
              tabCount: window.tabs?.length || 0,
            };
          }),
      };
    } catch {
      return contextError(
        "Could not load this tab's actions. Reopen the menu."
      );
    }
  },

  [Message.PerformTabContextAction]: async (
    { tabId, action, groupId, windowId },
    sender
  ): Promise<ITabContextActionResult> => {
    const owner = getOwner(sender);
    if (
      !owner ||
      !isId(tabId) ||
      !ACTIONS.has(action) ||
      (action === "add-to-group" && !isId(groupId)) ||
      (action === "move-to-existing-window" && !isId(windowId))
    )
      return actionError("This tab action is unavailable. Reopen the menu.");
    try {
      if (
        GROUP_ACTIONS.has(action) &&
        !(await chrome.permissions.request({ permissions: ["tabGroups"] }))
      )
        return {
          status: "permission-denied",
          error: "Tab group permission was not granted. Click to try again.",
        };
      const tab = await getTarget(owner, tabId);
      if (GROUP_ACTIONS.has(action) && tab.pinned)
        return actionError(
          "Unpin this tab in Chrome before changing its group."
        );
      // All-window switchers may target another window. Preserve that target's
      // identity and reject moves during permission or group lookup work.
      const [current, group] = await Promise.all([
        getTarget(owner, tabId, tab.windowId),
        action === "add-to-group" ? chrome.tabGroups.get(groupId!) : undefined,
      ]);
      if (group && group.windowId !== current.windowId)
        return actionError("The group is no longer in this tab's window.");
      if (GROUP_ACTIONS.has(action) && current.pinned)
        return actionError(
          "Unpin this tab in Chrome before changing its group."
        );
      if (action === "duplicate") {
        // Native duplication preserves navigation history. It may activate the
        // copy, but only after the user explicitly chooses Duplicate.
        await chrome.tabs.duplicate(tabId);
      } else if (action === "new-group") {
        await chrome.tabs.group({
          tabIds: [tabId],
          createProperties: { windowId: current.windowId },
        });
      } else if (action === "add-to-group") {
        await chrome.tabs.group({ tabIds: [tabId], groupId });
      } else if (action === "remove-from-group") {
        if (current.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
          await chrome.tabs.ungroup(tabId);
      } else if (action === "move-to-existing-window") {
        await getMoveDestination(windowId!, current);
        const beforeMove = await getTarget(owner, tabId, current.windowId);
        await getMoveDestination(windowId!, beforeMove);
        // Recheck the target after the destination lookup; never move whichever
        // tab happens to occupy the old row or restore focus to the old window.
        await getTarget(owner, tabId, current.windowId);
        await chrome.tabs.move(tabId, { windowId, index: -1 });
        const moved = await chrome.tabs.get(tabId);
        if (moved.id !== tabId || moved.windowId !== windowId)
          return actionError("The tab moved again. Reopen its menu.");
        await getMoveDestination(windowId!, moved, current.windowId);
        const confirmed = await chrome.tabs.get(tabId);
        if (confirmed.id !== tabId || confirmed.windowId !== windowId)
          return actionError("The tab moved again. Reopen its menu.");
        await chrome.tabs.update(tabId, { active: true });
        await chrome.windows.update(windowId!, { focused: true });
      } else {
        await chrome.windows.create({
          tabId,
          type: "normal",
          focused: true,
          incognito: current.incognito,
        });
      }
      return { status: "done" };
    } catch {
      return actionError(
        "Could not update this tab. It may have moved or closed."
      );
    }
  },
};

function isId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

async function getMoveDestination(
  windowId: number,
  tab: chrome.tabs.Tab,
  sourceWindowId = tab.windowId
) {
  const destination = await chrome.windows.get(windowId);
  if (
    destination.id !== windowId ||
    destination.id === sourceWindowId ||
    destination.type !== "normal" ||
    Boolean(destination.incognito) !== Boolean(tab.incognito)
  )
    throw new Error("The destination window is no longer available.");
  return destination;
}

function getOwner(sender: chrome.runtime.MessageSender): IOwner | undefined {
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !isId(sender.tab?.id) ||
    !isId(sender.tab?.windowId)
  )
    return;
  return { tabId: sender.tab!.id!, windowId: sender.tab!.windowId };
}

async function getTarget(
  owner: IOwner,
  tabId: number,
  expectedWindowId?: number
): Promise<chrome.tabs.Tab> {
  const [host, target] = await Promise.all([
    chrome.tabs.get(owner.tabId),
    chrome.tabs.get(tabId),
  ]);
  if (
    host.windowId !== owner.windowId ||
    target.id !== tabId ||
    !isId(target.windowId) ||
    (expectedWindowId !== undefined && target.windowId !== expectedWindowId)
  )
    throw new Error("The tab moved or closed.");
  return target;
}

function contextError(error: string): ITabContextResult {
  return { status: "error", hasGroupPermission: false, groups: [], error };
}

function actionError(error: string): ITabContextActionResult {
  return { status: "error", error };
}
