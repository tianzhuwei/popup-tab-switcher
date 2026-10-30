import assert from "assert";
import { webcrypto } from "crypto";
import { ActivityCollector } from "./collector";
import type { IActivityContext } from "./collection";
import type { IActivityBatch, IBehaviorEvent } from "./contracts";
import type { IFocusTarget, IFocusTime } from "./focus/contracts";

describe("Activity browser observations", () => {
  let originals: (PropertyDescriptor | undefined)[];
  let collector: ActivityCollector;
  let context: IActivityContext;
  let tabs: Map<number, chrome.tabs.Tab>;
  let mappings: Map<number, string>;
  let tasks: ((context: IActivityContext) => Promise<void>)[];
  let written: IActivityBatch[];
  let associations: number[];
  let focusedTarget: IFocusTarget | null;
  const currentFocus = () => focusedTarget;
  let focusChanges: { target: IFocusTarget | null; time: IFocusTime }[];
  const time = (at: number) => ({ at, monotonic: at });
  const tab = (
    id: number,
    extra: Partial<chrome.tabs.Tab> = {}
  ): chrome.tabs.Tab =>
    ({
      id,
      windowId: 1,
      url: `https://example.com/${id}`,
      title: "Example",
      ...extra,
    } as chrome.tabs.Tab);
  const events = () => written.flatMap((batch) => batch.events || []);
  async function flush() {
    while (tasks.length) await tasks.shift()!(context);
  }

  before(() => {
    originals = ["crypto", "chrome"].map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    Object.defineProperties(globalThis, {
      crypto: { configurable: true, value: webcrypto },
      chrome: {
        configurable: true,
        value: {
          windows: { WINDOW_ID_NONE: -1 },
          runtime: {},
          idle: {
            queryState: (_seconds: number, callback: (state: string) => void) =>
              callback("active"),
          },
        },
      },
    });
  });
  after(() =>
    ["crypto", "chrome"].forEach((name, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    })
  );
  beforeEach(() => {
    tabs = new Map([
      [1, tab(1)],
      [2, tab(2)],
      [3, tab(3, { incognito: true })],
    ]);
    mappings = new Map();
    tasks = [];
    written = [];
    associations = [];
    focusedTarget = null;
    focusChanges = [];
    context = {
      control: { dataEpoch: "epoch", collectionRevision: 1 },
      session: { runtimeSessionId: "session", workerRunId: "worker" },
      generation: 1,
      configRevision: 0,
      services: {
        identity: {
          identify: async (value: chrome.tabs.Tab) => ({
            pageKey: `page-${new URL(value.url!).pathname.slice(1)}`,
            identityVersion: "1",
            title: value.title,
            domain: "example.com",
          }),
        },
        runtime: {
          getTabKey: async (id: number) => {
            if (!mappings.has(id)) mappings.set(id, `tab-${id}`);
            return mappings.get(id);
          },
          removeTab: async (id: number) => mappings.delete(id),
          replaceTab: async (added: number, removed: number) => {
            if (mappings.has(removed))
              mappings.set(added, mappings.get(removed)!);
            mappings.delete(removed);
            return true;
          },
        },
        repository: {
          getFocusState: async () =>
            focusedTarget && { current: focusedTarget },
          observeFocus: async (
            _token: unknown,
            _session: unknown,
            target: IFocusTarget | null,
            time: IFocusTime
          ) => {
            focusedTarget = target;
            focusChanges.push({ target, time });
            return { current: target };
          },
          write: async (_token: unknown, batch: IActivityBatch) => {
            written.push(batch);
            return { status: "written" };
          },
        },
      },
    } as unknown as IActivityContext;
    collector = new ActivityCollector(
      (task) => {
        tasks.push(task);
      },
      (id) => {
        associations.push(id);
        return { decisionId: "decision", actionId: "action" };
      },
      async (id) => tabs.get(id)!,
      async () => tabs.get(1)!
    );
    collector.setFocusedWindow(1);
  });

  it("preserves durable focus through a background excluded activation and closes it after memory recovery", async () => {
    collector.activated({ tabId: 1, windowId: 1 }, time(100));
    await flush();
    assert.strictEqual(currentFocus()?.tabId, 1);
    tabs.set(3, tab(3, { incognito: true, windowId: 2 }));
    collector.activated({ tabId: 3, windowId: 2 }, time(200));
    await flush();
    assert.strictEqual(currentFocus()?.tabId, 1);
    collector.reset();
    collector.removed(2, time(250));
    await flush();
    assert.strictEqual(currentFocus()?.tabId, 1);
    collector.removed(1, time(300));
    await flush();
    assert.strictEqual(focusedTarget, null);
    assert.strictEqual(focusChanges[focusChanges.length - 1].time.at, 300);
  });

  it("records excluded-page and replacement boundaries in the durable tracker", async () => {
    collector.activated({ tabId: 1, windowId: 1 }, time(100));
    await flush();
    const excluded = tab(1, { active: true, url: "chrome://settings" });
    collector.updated(1, { url: excluded.url }, excluded, time(200));
    await flush();
    assert.strictEqual(focusedTarget, null);
    collector.activated({ tabId: 2, windowId: 1 }, time(300));
    await flush();
    collector.reset();
    tabs.set(5, tab(5, { url: tabs.get(2)!.url }));
    collector.replaced(5, 2, time(400));
    await flush();
    assert.strictEqual(currentFocus()?.tabId, 5);
    assert.strictEqual(currentFocus()?.tabKey, "tab-2");
  });

  it("records real activation IDs, bounded page metadata and unknown SPA navigation kind", async () => {
    collector.created(tabs.get(1)!, time(100));
    collector.activated({ tabId: 1, windowId: 1 }, time(200));
    collector.activated({ tabId: 2, windowId: 1 }, time(700));
    assert.deepStrictEqual(associations, [1, 2]);
    await flush();
    const activated = events().filter((event) => event.kind === "activated");
    assert.strictEqual(activated[1].previousTabKey, "tab-1");
    assert.strictEqual(activated[1].focusedDurationMs, null);
    assert.strictEqual(activated[1].activationCause, "popup_confirm");
    const changed = tab(2, { url: "https://example.com/new?x=1" });
    collector.updated(2, { url: changed.url }, changed, time(900));
    await flush();
    const navigated = events().find((event) => event.kind === "navigated")!;
    assert.strictEqual(navigated.tabKey, "tab-2");
    assert.strictEqual(navigated.navigationKind, "unknown");
    assert(!JSON.stringify(written).includes("https://"));
  });

  it("breaks the transition and focused interval at excluded, blur and reset boundaries", async () => {
    collector.activated({ tabId: 1, windowId: 1 }, time(100));
    collector.activated({ tabId: 3, windowId: 1 }, time(200));
    collector.activated({ tabId: 2, windowId: 1 }, time(300));
    await flush();
    const current = events()
      .filter((event) => event.kind === "activated")
      .pop()!;
    assert.strictEqual(current.previousTabKey, null);
    assert.strictEqual(current.focusedDurationMs, null);
    collector.windowFocused(-1, time(400));
    await flush();
    assert.strictEqual(
      events().find((event) => event.kind === "window_blur")?.focusedDurationMs,
      null
    );
    collector.reset();
    collector.activated({ tabId: 1, windowId: 1 }, time(500));
    await flush();
    assert.strictEqual(events().pop()?.previousTabKey, null);
    assert(
      !written
        .flatMap((batch) => batch.pages || [])
        .some((page) => page.pageKey === "page-3")
    );
  });

  it("starts a fresh focused interval when an active tab returns from an excluded page", async () => {
    collector.activated({ tabId: 1, windowId: 1 }, time(100));
    await flush();
    const excluded = tab(1, { active: true, url: "chrome://settings" });
    collector.updated(1, { url: excluded.url }, excluded, time(200));
    await flush();
    const restored = tab(1, { active: true });
    collector.updated(1, { url: restored.url }, restored, time(300));
    await flush();
    const navigation = events().find((event) => event.kind === "navigated")!;
    assert.strictEqual(navigation.previousTabKey, null);
    assert.strictEqual(navigation.focusedDurationMs, null);
    collector.activated({ tabId: 2, windowId: 1 }, time(600));
    await flush();
    assert.strictEqual(events().pop()?.previousTabKey, "tab-1");
    assert.strictEqual(events().pop()?.focusedDurationMs, null);
  });

  it("starts intervals only for active navigation in the focused window", async () => {
    for (const extra of [
      { active: false, windowId: 1 },
      { active: true, windowId: 2 },
    ]) {
      collector.reset();
      const background = tab(1, extra);
      collector.updated(1, { url: background.url }, background, time(100));
      await flush();
      collector.activated({ tabId: 2, windowId: 1 }, time(200));
      await flush();
      assert.strictEqual(events().pop()?.previousTabKey, null);
    }
    collector.reset();
    const active = tab(1, { active: true });
    collector.updated(1, { url: active.url }, active, time(300));
    await flush();
    collector.activated({ tabId: 2, windowId: 1 }, time(500));
    await flush();
    assert.strictEqual(events().pop()?.previousTabKey, "tab-1");
    assert.strictEqual(events().pop()?.focusedDurationMs, null);
  });

  it("does not resurrect an observation after asynchronous identity work crossed a boundary", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const identify = context.services.identity.identify.bind(
      context.services.identity
    );
    context.services.identity.identify = async (...args) => {
      await wait;
      return identify(...args);
    };
    collector.created(tabs.get(1)!, time(100));
    const task = tasks.shift()!(context);
    await Promise.resolve();
    collector.reset();
    release();
    await task;
    collector.removed(1, time(200));
    await flush();
    assert.strictEqual(written.length, 0);
  });

  it("preserves the tab instance on explicit replacement and removes it on close", async () => {
    collector.created(tabs.get(1)!, time(100));
    await flush();
    tabs.set(5, tab(5, { url: tabs.get(1)!.url }));
    collector.replaced(5, 1, time(200));
    await flush();
    const replacement = events().find((event) => event.kind === "replaced")!;
    assert.strictEqual(replacement.tabKey, "tab-1");
    collector.removed(5, time(300));
    await flush();
    assert.strictEqual(
      events().find((event) => event.kind === "closed")?.tabKey,
      "tab-1"
    );
    assert.strictEqual(mappings.has(5), false);
  });
});
