import assert from "assert";
import {
  clearWebsiteGroupingWindow,
  getWebsiteGroupingState,
  groupWebsiteTabs,
  undoWebsiteGrouping,
} from "./grouping";
import { TabService } from "./service";

describe("Website grouping journal lifecycle", () => {
  const windowId = 801;
  const key = `websiteGroupingUndo:${windowId}`;
  const originalGetRegistry = TabService.getTabRegistry;
  let originalChrome: PropertyDescriptor | undefined;
  let tabs: chrome.tabs.Tab[];
  let storage: Record<string, unknown>;
  let setStorage: (value: Record<string, unknown>) => Promise<void>;
  let createGroup: (ids: number[]) => Promise<number>;
  let groupCalls: number;
  let updateCalls: number;
  let groups: Map<number, chrome.tabGroups.TabGroup>;

  function copy<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  function reorder(next: chrome.tabs.Tab[]): void {
    tabs = next.map((tab, index) => ({ ...tab, index }));
  }

  beforeEach(() => {
    originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    reorder(
      ["https://a.test/one", "https://b.test", "https://a.test/two"].map(
        (url, index) =>
          ({
            id: index + 1,
            windowId,
            index,
            url,
            pinned: false,
            groupId: -1,
          } as chrome.tabs.Tab)
      )
    );
    storage = {};
    groupCalls = 0;
    updateCalls = 0;
    groups = new Map();
    setStorage = async (value) => {
      Object.assign(storage, copy(value));
    };
    createGroup = async (ids) => {
      const id = 100 + groupCalls;
      const members = tabs.filter((tab) => ids.includes(tab.id!));
      const firstIndex = members[0].index;
      const others = tabs.filter((tab) => !ids.includes(tab.id!));
      reorder([
        ...others.slice(0, firstIndex),
        ...members.map((tab) => ({ ...tab, groupId: id })),
        ...others.slice(firstIndex),
      ]);
      groups.set(id, {
        id,
        windowId,
        title: "",
        color: "grey",
        collapsed: false,
      });
      return id;
    };
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        permissions: { contains: async () => true },
        storage: {
          session: {
            get: async (name: string) =>
              storage[name] ? { [name]: copy(storage[name]) } : {},
            set: (value: Record<string, unknown>) => setStorage(value),
            remove: async (name: string) => {
              delete storage[name];
            },
          },
        },
        tabs: {
          query: async () => copy(tabs),
          group: async ({ tabIds }: { tabIds: number[] }) => {
            groupCalls++;
            return createGroup(tabIds);
          },
          ungroup: async (ids: number[]) => {
            tabs = tabs.map((tab) =>
              ids.includes(tab.id!) ? { ...tab, groupId: -1 } : tab
            );
          },
          move: async (id: number, target: { index: number }) => {
            const moving = tabs.find((tab) => tab.id === id)!;
            const others = tabs.filter((tab) => tab.id !== id);
            others.splice(target.index, 0, moving);
            reorder(others);
          },
        },
        tabGroups: {
          TAB_GROUP_ID_NONE: -1,
          get: async (id: number) => ({ ...groups.get(id)! }),
          update: async (
            id: number,
            properties: chrome.tabGroups.UpdateProperties
          ) => {
            updateCalls++;
            const group = { ...groups.get(id)!, ...properties };
            groups.set(id, group);
            return { ...group };
          },
        },
      },
    });
    TabService.getTabRegistry = async () =>
      ({ getPinnedTabIds: () => [] } as unknown as Awaited<
        ReturnType<typeof originalGetRegistry>
      >);
  });

  afterEach(async () => {
    await clearWebsiteGroupingWindow(windowId);
    TabService.getTabRegistry = originalGetRegistry;
    if (originalChrome)
      Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  it("groups matching websites and restores the original order on undo", async () => {
    const grouped = await groupWebsiteTabs(windowId);
    assert.strictEqual(grouped.status, "grouped");
    assert.strictEqual(grouped.canUndo, true);
    assert.strictEqual(grouped.groupCount, 1);
    assert.deepStrictEqual(
      tabs.map((tab) => tab.id),
      [1, 3, 2]
    );
    const undone = await undoWebsiteGrouping(windowId);
    assert.strictEqual(undone.status, "undone");
    assert.strictEqual(undone.canUndo, false);
    assert.deepStrictEqual(
      tabs.map((tab) => tab.id),
      [1, 2, 3]
    );
    assert.strictEqual(storage[key], undefined);
  });

  it("removes a closed window's persisted and cached undo journal", async () => {
    await groupWebsiteTabs(windowId);
    assert.ok(storage[key]);
    await clearWebsiteGroupingWindow(windowId);
    assert.strictEqual(storage[key], undefined);
    assert.deepStrictEqual(await getWebsiteGroupingState(windowId), {
      canUndo: false,
    });
    // No permanent closed-ID tombstone prevents a subsequent independent action.
    tabs = tabs.map((tab) => ({ ...tab, groupId: -1 }));
    assert.strictEqual((await groupWebsiteTabs(windowId)).status, "grouped");
  });

  it("deletes after an in-flight storage write and prevents grouping from continuing", async () => {
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    setStorage = async (value) => {
      started();
      await pending;
      Object.assign(storage, copy(value));
    };
    const grouping = groupWebsiteTabs(windowId);
    await entered;
    const closed = clearWebsiteGroupingWindow(windowId);
    release();
    assert.strictEqual((await grouping).canUndo, false);
    await closed;
    assert.strictEqual(groupCalls, 0);
    assert.strictEqual(storage[key], undefined);
    assert.deepStrictEqual(await getWebsiteGroupingState(windowId), {
      canUndo: false,
    });
  });

  it("does not recreate the journal when a group API call completes after close", async () => {
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const originalCreate = createGroup;
    createGroup = async (ids) => {
      started();
      await pending;
      return originalCreate(ids);
    };
    const grouping = groupWebsiteTabs(windowId);
    await entered;
    await clearWebsiteGroupingWindow(windowId);
    release();
    assert.strictEqual((await grouping).canUndo, false);
    assert.strictEqual(updateCalls, 0);
    assert.strictEqual(storage[key], undefined);
    assert.deepStrictEqual(await getWebsiteGroupingState(windowId), {
      canUndo: false,
    });
  });
});
