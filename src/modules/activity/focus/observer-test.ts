import assert from "assert";
import { FocusAlarmScheduler, FocusObserver } from "./observer";
import type { IActivityContext } from "../collection";
import type { IFocusTarget, IFocusTime } from "./contracts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Foreground checkpoint observation ordering", () => {
  let observer: FocusObserver;
  let context: IActivityContext;
  let window: chrome.windows.Window;
  let writes: unknown[];
  let observations: { target: IFocusTarget | null; time: IFocusTime }[];
  let clock: IFocusTime;
  let active: boolean[];
  let windowRead: () => Promise<chrome.windows.Window>;
  let permitted: boolean;
  let idle: chrome.idle.IdleState;
  const tab = {
    id: 1,
    windowId: 2,
    active: true,
    url: "https://example.com/read",
    title: "Public page",
  } as chrome.tabs.Tab;
  const target: IFocusTarget = {
    tabId: 1,
    windowId: 2,
    tabKey: "tab",
    pageKey: "page",
    domain: "example.com",
  };

  beforeEach(() => {
    writes = [];
    observations = [];
    active = [];
    permitted = true;
    idle = "active";
    clock = { at: 1000, monotonic: 100 };
    window = {
      id: 2,
      focused: true,
      tabs: [{ ...tab }],
    } as chrome.windows.Window;
    windowRead = async () => window;
    context = {
      control: { dataEpoch: "epoch", collectionRevision: 1 },
      session: { runtimeSessionId: "session", workerRunId: "worker" },
      services: {
        identity: {
          identify: async () => ({
            pageKey: "page",
            identityVersion: "1",
            title: "Public page",
            domain: "example.com",
          }),
        },
        runtime: { getTabKey: async () => "tab" },
        repository: {
          write: async (_token: unknown, batch: unknown) => {
            writes.push(batch);
            return { status: "written" };
          },
          getFocusState: async () => ({ current: target }),
          observeFocus: async (
            _token: unknown,
            _session: unknown,
            value: IFocusTarget | null,
            time: IFocusTime
          ) => {
            observations.push({ target: value, time });
            return { current: value };
          },
        },
      },
    } as unknown as IActivityContext;
    observer = new FocusObserver({
      request: async (task) => (permitted ? task(context) : null),
      readWindow: () => windowRead(),
      readIdle: async () => idle,
      now: () => ({ ...clock }),
      onFocus: (value) => active.push(value),
    });
  });

  it("seeds actual public focus without fabricating an activation and returns its session", async () => {
    assert.deepStrictEqual(await observer.prepare(), {
      dataEpoch: "epoch",
      collectionRevision: 1,
      runtimeSessionId: "session",
    });
    assert.deepStrictEqual(observations, [{ target, time: clock }]);
    assert.strictEqual(writes.length, 1);
    assert(!JSON.stringify(writes).includes("https://"));
    assert.deepStrictEqual(active, [true]);
  });
  it("stops at confirmed time while idle or locked and resumes only when active", async () => {
    const confirmedOnly: boolean[] = [];
    context.services.repository.observeFocus = async (
      _token,
      _session,
      value,
      time,
      confirmed
    ) => {
      observations.push({ target: value, time });
      confirmedOnly.push(!!confirmed);
      return { current: value } as never;
    };
    for (const state of ["idle", "locked", "active"] as const) {
      idle = state;
      await observer.prepare();
    }
    assert.deepStrictEqual(
      observations.map((entry) => entry.target),
      [null, null, target]
    );
    assert.deepStrictEqual(confirmedOnly, [true, true, false]);
  });
  it("does not read Chrome when collection does not admit the checkpoint", async () => {
    permitted = false;
    windowRead = async () => {
      throw new Error("must not read");
    };
    assert.strictEqual(await observer.prepare(), null);
    assert.strictEqual(observations.length, 0);
  });
  it("ends focus at excluded, incognito and unfocused window boundaries", async () => {
    for (const change of [
      { focused: false },
      { tabs: [{ ...tab, url: "chrome://settings" }] },
      { tabs: [{ ...tab, incognito: true }] },
    ]) {
      window = { ...window, focused: true, tabs: [{ ...tab }], ...change };
      await observer.prepare();
      assert.strictEqual(observations[observations.length - 1].target, null);
    }
    assert.strictEqual(writes.length, 0);
  });
  it("rejects a focus snapshot overtaken by an original Chrome event", async () => {
    const waiting = deferred<chrome.windows.Window>();
    windowRead = () => waiting.promise;
    const result = observer.prepare();
    observer.changed();
    waiting.resolve(window);
    assert.strictEqual(await result, null);
    assert.strictEqual(observations.length, 0);
    assert.strictEqual(writes.length, 0);
  });
  it("rejects identity work overtaken by an original event or collection boundary", async () => {
    const waiting =
      deferred<
        Awaited<ReturnType<typeof context.services.identity.identify>>
      >();
    const started = deferred<void>();
    context.services.identity.identify = async () => {
      started.resolve();
      return waiting.promise;
    };
    const result = observer.prepare();
    await started.promise;
    observer.changed();
    waiting.resolve({
      dataEpoch: "epoch",
      collectionRevision: 1,
      pageKey: "page",
      identityVersion: "1",
      title: "Public page",
      domain: "example.com",
    });
    assert.strictEqual(await result, null);
    assert.strictEqual(observations.length, 0);
    assert.strictEqual(writes.length, 0);
  });
  it("keeps unrelated-tab closes from ending foreground focus after worker recovery", async () => {
    assert.strictEqual(await observer.record(context, null, clock, 9), false);
    assert.strictEqual(observations.length, 0);
    assert.strictEqual(await observer.record(context, null, clock, 1), true);
    assert.deepStrictEqual(observations, [{ target: null, time: clock }]);
  });
  it("contains persistence failures so original collection can continue", async () => {
    context.services.repository.observeFocus = async () => {
      throw new Error("storage");
    };
    assert.strictEqual(await observer.record(context, target, clock), false);
    assert.deepStrictEqual(active, []);
    assert.strictEqual(await observer.prepare(), null);
  });
});

describe("Foreground checkpoint alarm scheduling", () => {
  it("creates only one alarm and removes it when foreground collection stops", async () => {
    let enabled = true;
    let alarm: unknown;
    let starts = 0;
    let stops = 0;
    const scheduler = new FocusAlarmScheduler({
      enabled: () => enabled,
      get: async () => alarm,
      start: () => {
        starts++;
        alarm = {};
      },
      stop: async () => {
        stops++;
        alarm = undefined;
      },
    });
    await scheduler.update();
    await scheduler.update();
    assert.strictEqual(starts, 1);
    enabled = false;
    await scheduler.update();
    assert.strictEqual(stops, 1);
    assert.strictEqual(alarm, undefined);
  });
  it("does not start an alarm after an asynchronous lookup crosses a pause", async () => {
    let enabled = true;
    let starts = 0;
    const lookup = deferred<unknown>();
    const scheduler = new FocusAlarmScheduler({
      enabled: () => enabled,
      get: () => lookup.promise,
      start: () => {
        starts++;
      },
      stop: async () => undefined,
    });
    const pending = scheduler.update();
    await Promise.resolve();
    enabled = false;
    lookup.resolve(undefined);
    await pending;
    assert.strictEqual(starts, 0);
  });
  it("serializes a pending clear before a resumed collection creates an alarm", async () => {
    let enabled = false;
    const cleared = deferred<void>();
    const calls: string[] = [];
    const scheduler = new FocusAlarmScheduler({
      enabled: () => enabled,
      get: async () => undefined,
      start: () => {
        calls.push("start");
      },
      stop: async () => {
        calls.push("stop");
        await cleared.promise;
      },
    });
    const stopping = scheduler.update();
    await Promise.resolve();
    enabled = true;
    const starting = scheduler.update();
    cleared.resolve();
    await Promise.all([stopping, starting]);
    assert.deepStrictEqual(calls, ["stop", "start"]);
  });
  it("retries on a later observation after an alarm API failure", async () => {
    let fail = true;
    let starts = 0;
    const scheduler = new FocusAlarmScheduler({
      enabled: () => true,
      get: async () => {
        if (fail) throw new Error("alarm unavailable");
        return undefined;
      },
      start: () => {
        starts++;
      },
      stop: async () => undefined,
    });
    await scheduler.update();
    fail = false;
    await scheduler.update();
    assert.strictEqual(starts, 1);
  });
});
