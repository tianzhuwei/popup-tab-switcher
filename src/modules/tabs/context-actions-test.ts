import assert from "assert";
import { tabContextHandlers } from "./context-actions";
import {
  getTabContext,
  performTabContextAction,
  TabsMessage,
  TabContextAction,
} from "./contracts";

describe("Selected tab context actions", () => {
  let previousChrome: PropertyDescriptor | undefined;
  let tabs: Map<number, chrome.tabs.Tab>;
  let groups: Map<number, chrome.tabGroups.TabGroup>;
  let windows: Map<number, chrome.windows.Window>;
  let calls: { name: string; value?: unknown }[];
  let permission: boolean;
  let afterGroupsRead: () => void;
  let afterTargetRead: (count: number) => void;
  let targetReads: number;
  let afterWindowRead: (count: number) => void;
  let afterMove: () => void;
  let windowReads: number;
  const sender = {
    id: "extension",
    frameId: 0,
    tab: { id: 1, windowId: 10 },
  } as chrome.runtime.MessageSender;
  const query = (requestPermission = false, source = sender, tabId = 2) =>
    tabContextHandlers[TabsMessage.GetTabContext]!(
      getTabContext(tabId, requestPermission),
      source
    );
  const act = (
    action: TabContextAction,
    groupId?: number,
    source = sender,
    tabId = 2,
    windowId?: number
  ) =>
    tabContextHandlers[TabsMessage.PerformTabContextAction]!(
      performTabContextAction(tabId, action, groupId, windowId),
      source
    );
  const writes = () =>
    calls.filter((call) =>
      [
        "duplicate",
        "group",
        "ungroup",
        "window",
        "move",
        "activate",
        "focus",
      ].includes(call.name)
    );

  beforeEach(() => {
    previousChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    calls = [];
    permission = true;
    targetReads = 0;
    afterGroupsRead = () => {};
    afterTargetRead = () => {};
    afterWindowRead = () => {};
    afterMove = () => {};
    windowReads = 0;
    tabs = new Map([
      [1, { id: 1, windowId: 10, groupId: -1, pinned: false, active: true }],
      [2, { id: 2, windowId: 20, groupId: -1, pinned: false, active: false }],
    ] as [number, chrome.tabs.Tab][]);
    groups = new Map([
      [
        100,
        {
          id: 100,
          windowId: 20,
          title: "Work",
          color: "blue",
          collapsed: false,
        },
      ],
      [
        101,
        {
          id: 101,
          windowId: 30,
          title: "Other",
          color: "green",
          collapsed: false,
        },
      ],
      [
        102,
        { id: 102, windowId: 20, title: "", color: "cyan", collapsed: true },
      ],
    ] as [number, chrome.tabGroups.TabGroup][]);
    windows = new Map([
      [
        10,
        {
          id: 10,
          type: "normal",
          incognito: false,
          tabs: [{ id: 1, title: "Host", active: true }],
        },
      ],
      [
        20,
        {
          id: 20,
          type: "normal",
          incognito: false,
          tabs: [{ id: 2, title: "Target", active: true }],
        },
      ],
      [
        30,
        {
          id: 30,
          type: "normal",
          incognito: false,
          tabs: [{ id: 3, title: "Destination", active: true }, { id: 4 }],
        },
      ],
      [
        40,
        {
          id: 40,
          type: "normal",
          incognito: true,
          tabs: [{ id: 5, title: "Private", active: true }],
        },
      ],
      [
        50,
        {
          id: 50,
          type: "popup",
          incognito: false,
          tabs: [{ id: 6, title: "Popup", active: true }],
        },
      ],
    ] as [number, chrome.windows.Window][]);
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: { id: "extension" },
        permissions: {
          contains: async () => {
            calls.push({ name: "contains" });
            return permission;
          },
          request: async () => {
            calls.push({ name: "request" });
            return permission;
          },
        },
        tabs: {
          get: async (id: number) => {
            calls.push({ name: "get", value: id });
            const tab = tabs.get(id);
            if (!tab) throw new Error("Missing tab");
            const snapshot = { ...tab };
            if (id === 2) afterTargetRead(++targetReads);
            return snapshot;
          },
          duplicate: async (id: number) => {
            calls.push({ name: "duplicate", value: id });
            return { id: 3 };
          },
          group: async (value: unknown) => {
            calls.push({ name: "group", value });
            return 103;
          },
          ungroup: async (id: number) => {
            calls.push({ name: "ungroup", value: id });
          },
          move: async (
            id: number,
            value: { windowId: number; index: number }
          ) => {
            calls.push({ name: "move", value: { id, ...value } });
            const tab = tabs.get(id)!;
            tab.windowId = value.windowId;
            afterMove();
            return { ...tab };
          },
          update: async (id: number, value: { active: boolean }) => {
            calls.push({ name: "activate", value: { id, ...value } });
            return { ...tabs.get(id), ...value };
          },
        },
        tabGroups: {
          TAB_GROUP_ID_NONE: -1,
          query: async (value: { windowId: number }) => {
            calls.push({ name: "groups", value });
            afterGroupsRead();
            return [...groups.values()];
          },
          get: async (id: number) => {
            calls.push({ name: "group-get", value: id });
            const group = groups.get(id);
            if (!group) throw new Error("Missing group");
            return { ...group };
          },
        },
        windows: {
          getAll: async (value: unknown) => {
            calls.push({ name: "windows", value });
            return [...windows.values()].map((window) => ({ ...window }));
          },
          get: async (id: number) => {
            calls.push({ name: "window-get", value: id });
            const window = windows.get(id);
            if (!window) throw new Error("Missing window");
            const snapshot = { ...window };
            afterWindowRead(++windowReads);
            return snapshot;
          },
          update: async (id: number, value: { focused: boolean }) => {
            calls.push({ name: "focus", value: { id, ...value } });
            return { ...windows.get(id), ...value };
          },
          create: async (value: unknown) => {
            calls.push({ name: "window", value });
            return { id: 40 };
          },
        },
      },
    });
  });

  afterEach(() => {
    if (previousChrome)
      Object.defineProperty(globalThis, "chrome", previousChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  it("loads only the target window's groups without requesting permission or activating a tab", async () => {
    const result = await query();
    assert.deepStrictEqual(result, {
      status: "ready",
      hasGroupPermission: true,
      tabId: 2,
      windowId: 20,
      groupId: -1,
      isPinned: false,
      groups: [
        { id: 102, title: "Untitled group", color: "cyan" },
        { id: 100, title: "Work", color: "blue" },
      ],
      windows: [
        { id: 10, title: "Host", tabCount: 1 },
        { id: 30, title: "Destination", tabCount: 2 },
      ],
    });
    assert.deepStrictEqual(
      calls.find((call) => call.name === "groups")?.value,
      { windowId: 20 }
    );
    assert.strictEqual(
      calls.some((call) => call.name === "request"),
      false
    );
    assert.deepStrictEqual(writes(), []);
    assert.strictEqual(tabs.get(2)!.active, false);
  });

  it("returns useful metadata without a group permission prompt", async () => {
    permission = false;
    tabs.get(2)!.groupId = 100;
    const result = await query();
    assert.strictEqual(result.status, "ready");
    assert.strictEqual(result.hasGroupPermission, false);
    assert.strictEqual(result.groupId, 100);
    assert.deepStrictEqual(result.groups, []);
    assert.strictEqual(
      calls.some((call) => ["request", "groups"].includes(call.name)),
      false
    );
  });

  it("requests group access before any asynchronous work on explicit group loading", async () => {
    const pending = query(true);
    assert.deepStrictEqual(calls, [{ name: "request" }]);
    assert.strictEqual((await pending).status, "ready");
    permission = false;
    calls = [];
    assert.strictEqual((await query(true)).status, "permission-denied");
    assert.strictEqual(calls[0].name, "request");
    assert.deepStrictEqual(writes(), []);
  });

  it("rejects untrusted frames, missing host tabs, invalid targets and unknown actions without browser calls", async () => {
    for (const source of [
      { ...sender, id: "other" },
      { ...sender, frameId: 1 },
      { ...sender, tab: undefined },
      { ...sender, tab: { id: 1, windowId: -1 } },
    ] as chrome.runtime.MessageSender[]) {
      assert.strictEqual((await query(false, source)).status, "error");
      assert.strictEqual(
        (await act("duplicate", undefined, source)).status,
        "error"
      );
    }
    assert.strictEqual((await query(false, sender, NaN)).status, "error");
    assert.strictEqual((await act("add-to-group", -1)).status, "error");
    assert.strictEqual(
      (await act("unknown" as TabContextAction)).status,
      "error"
    );
    assert.deepStrictEqual(calls, []);
  });

  it("duplicates the exact tab with the native API only after an explicit action", async () => {
    assert.strictEqual((await act("duplicate")).status, "done");
    assert.deepStrictEqual(writes(), [{ name: "duplicate", value: 2 }]);
    assert.strictEqual(
      calls.some((call) => call.name === "request"),
      false
    );
  });

  it("creates a group in the target tab's window and requests access synchronously", async () => {
    const pending = act("new-group");
    assert.deepStrictEqual(calls, [{ name: "request" }]);
    assert.strictEqual((await pending).status, "done");
    assert.deepStrictEqual(writes(), [
      {
        name: "group",
        value: { tabIds: [2], createProperties: { windowId: 20 } },
      },
    ]);
  });

  it("adds to an existing group only within the target window", async () => {
    assert.strictEqual((await act("add-to-group", 100)).status, "done");
    assert.deepStrictEqual(writes(), [
      { name: "group", value: { tabIds: [2], groupId: 100 } },
    ]);
    calls = [];
    assert.strictEqual((await act("add-to-group", 101)).status, "error");
    assert.deepStrictEqual(writes(), []);
    assert.strictEqual((await act("add-to-group", 999)).status, "error");
    assert.deepStrictEqual(writes(), []);
  });

  it("removes only the requested tab, with an ungrouped tab treated as already done", async () => {
    tabs.get(2)!.groupId = 100;
    assert.strictEqual((await act("remove-from-group")).status, "done");
    assert.deepStrictEqual(writes(), [{ name: "ungroup", value: 2 }]);
    calls = [];
    tabs.get(2)!.groupId = -1;
    assert.strictEqual((await act("remove-from-group")).status, "done");
    assert.deepStrictEqual(writes(), []);
  });

  it("does not unpin tabs or change groups after permission denial", async () => {
    tabs.get(2)!.pinned = true;
    for (const action of [
      "new-group",
      "add-to-group",
      "remove-from-group",
    ] as TabContextAction[]) {
      assert.strictEqual((await act(action, 100)).status, "error");
    }
    assert.deepStrictEqual(writes(), []);
    tabs.get(2)!.pinned = false;
    permission = false;
    for (const action of [
      "new-group",
      "add-to-group",
      "remove-from-group",
    ] as TabContextAction[]) {
      calls = [];
      assert.strictEqual((await act(action, 100)).status, "permission-denied");
      assert.deepStrictEqual(calls, [{ name: "request" }]);
    }
  });

  it("moves the requested tab into a new normal window without group permission", async () => {
    permission = false;
    tabs.get(2)!.incognito = true;
    assert.strictEqual((await act("move-to-window")).status, "done");
    assert.deepStrictEqual(writes(), [
      {
        name: "window",
        value: { tabId: 2, type: "normal", focused: true, incognito: true },
      },
    ]);
    assert.strictEqual(
      calls.some((call) => call.name === "request"),
      false
    );
  });

  it("lists only other normal windows in the target browsing mode without leaking URL fields", async () => {
    windows.get(30)!.tabs![0].title = "https://private.example/full-path";
    const result = await query();
    assert.deepStrictEqual(result.windows, [
      { id: 10, title: "Host", tabCount: 1 },
      { id: 30, title: "Window 30", tabCount: 2 },
    ]);
    assert.deepStrictEqual(
      calls.find((call) => call.name === "windows")?.value,
      {
        populate: true,
        windowTypes: ["normal"],
      }
    );
    assert.deepStrictEqual(writes(), []);
    tabs.get(2)!.incognito = true;
    assert.deepStrictEqual((await query()).windows, [
      { id: 40, title: "Private", tabCount: 1 },
    ]);
  });

  it("moves the exact tab to the selected existing window before activation and focus", async () => {
    permission = false;
    assert.strictEqual(
      (await act("move-to-existing-window", undefined, sender, 2, 30)).status,
      "done"
    );
    assert.deepStrictEqual(writes(), [
      { name: "move", value: { id: 2, windowId: 30, index: -1 } },
      { name: "activate", value: { id: 2, active: true } },
      { name: "focus", value: { id: 30, focused: true } },
    ]);
    assert.strictEqual(
      calls.some((call) => call.name === "request"),
      false
    );
  });

  it("rejects missing, current, popup and different-mode destination windows without a fallback", async () => {
    for (const windowId of [undefined, -1, 20, 40, 50, 999]) {
      calls = [];
      assert.strictEqual(
        (await act("move-to-existing-window", undefined, sender, 2, windowId))
          .status,
        "error"
      );
      assert.deepStrictEqual(writes(), []);
    }
  });

  it("rechecks a closed destination and moved target before moving anything", async () => {
    afterWindowRead = (count) => {
      if (count === 1) windows.delete(30);
    };
    assert.strictEqual(
      (await act("move-to-existing-window", undefined, sender, 2, 30)).status,
      "error"
    );
    assert.deepStrictEqual(writes(), []);
    windows.set(30, {
      id: 30,
      type: "normal",
      incognito: false,
    } as chrome.windows.Window);
    windowReads = 0;
    afterWindowRead = (count) => {
      if (count === 1) tabs.get(2)!.windowId = 10;
    };
    assert.strictEqual(
      (await act("move-to-existing-window", undefined, sender, 2, 30)).status,
      "error"
    );
    assert.deepStrictEqual(writes(), []);
  });

  it("does not activate or focus another location if the tab moves again after the requested move", async () => {
    afterMove = () => {
      tabs.get(2)!.windowId = 10;
    };
    assert.strictEqual(
      (await act("move-to-existing-window", undefined, sender, 2, 30)).status,
      "error"
    );
    assert.deepStrictEqual(writes(), [
      { name: "move", value: { id: 2, windowId: 30, index: -1 } },
    ]);
  });

  it("rejects closed or moved targets and hosts instead of acting on a stale row", async () => {
    tabs.delete(2);
    assert.strictEqual((await act("duplicate")).status, "error");
    assert.deepStrictEqual(writes(), []);
    tabs.set(2, {
      id: 2,
      windowId: 20,
      groupId: -1,
      pinned: false,
    } as chrome.tabs.Tab);
    afterTargetRead = (count) => {
      if (count === 1) tabs.get(2)!.windowId = 30;
    };
    assert.strictEqual((await act("new-group")).status, "error");
    assert.deepStrictEqual(writes(), []);
    afterTargetRead = () => {};
    tabs.get(1)!.windowId = 11;
    assert.strictEqual((await act("duplicate")).status, "error");
    assert.deepStrictEqual(writes(), []);
  });

  it("discards metadata if the target moves while groups are loading", async () => {
    afterGroupsRead = () => {
      tabs.get(2)!.windowId = 30;
    };
    assert.strictEqual((await query()).status, "error");
    assert.deepStrictEqual(writes(), []);
  });

  it("contains native API failures without disclosing URLs or changing another target", async () => {
    chrome.tabs.duplicate = async () => {
      throw new Error("Sensitive https://private.example/path");
    };
    const result = await act("duplicate");
    assert.strictEqual(result.status, "error");
    assert.strictEqual(result.error?.includes("private.example"), false);
    assert.deepStrictEqual(writes(), []);
  });
});
