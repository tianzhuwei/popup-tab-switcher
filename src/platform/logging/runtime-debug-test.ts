import assert from "assert";
import {
  RUNTIME_DEBUG_ENABLED_KEY,
  RUNTIME_DEBUG_EPOCH_KEY,
  RUNTIME_DEBUG_LOG_KEY,
  RUNTIME_DEBUG_MAX_BYTES,
  RUNTIME_DEBUG_MAX_RECORDS,
  RuntimeDebugMessage,
  runtimeDebugBytes,
  sanitizeRuntimeDebugError,
  sanitizeRuntimeDebugRecords,
} from "./runtime-debug-contracts";
import type { IRuntimeDebugRecord } from "./runtime-debug-contracts";
import {
  RuntimeDebugStore,
  createRuntimeDebugHandlers,
} from "./runtime-debug-store";
import {
  createRuntimeDebugTraceId,
  initializeRuntimeDebug,
  isRuntimeDebugEnabled,
  recordRuntimeDebug,
  recordRuntimeError,
  setRuntimeDebugSink,
  setRuntimeDebugState,
} from "./runtime-debug";

const id = "11111111-1111-4111-8111-111111111111";
const fixture = (time = 1): IRuntimeDebugRecord => ({
  time,
  event: "popup_opened",
  scope: "content",
  level: "info",
});

describe("host presence debug records", () => {
  it("keeps only approved outcomes and drops page details", () => {
    const records = sanitizeRuntimeDebugRecords([
      {
        ...fixture(),
        event: "host_presence_checked",
        reason: "present",
        url: "https://private.example/secret",
      },
      {
        ...fixture(),
        event: "host_presence_checked",
        reason: "not_checked",
        title: "private",
      },
      {
        ...fixture(),
        event: "host_presence_checked",
        reason: "private page text",
      },
    ]);
    assert.deepStrictEqual(
      records.map((record) => record.reason),
      ["present", "not_checked", undefined]
    );
    assert(!JSON.stringify(records).includes("private"));
  });
});
function memory(initial: Record<string, unknown> = {}) {
  const values = { ...initial };
  const writes: Record<string, unknown>[] = [];
  const reads: string[][] = [];
  return {
    values,
    writes,
    reads,
    storage: {
      get: async (key?: string | string[]) => {
        const keys =
          typeof key === "string" ? [key] : key || Object.keys(values);
        reads.push(keys);
        return Object.fromEntries(
          keys
            .filter((name) => name in values)
            .map((name) => [name, values[name]])
        );
      },
      set: async (items: Record<string, unknown>) => {
        writes.push(items);
        Object.assign(values, items);
      },
      remove: async (key: string) => {
        delete values[key];
      },
    } as unknown as chrome.storage.StorageArea,
  };
}

function createStore(
  local = memory(),
  session = memory(),
  update = (_enabled: boolean, _epoch: string) => {}
) {
  return new RuntimeDebugStore({
    local: local.storage,
    session: session.storage,
    update,
  });
}

describe("Runtime Debug privacy and bounded session storage", () => {
  it("drops unknown fields, unsafe strings and non-extension stack frames", () => {
    const error = new TypeError(
      "secret-key https://private.test/doc?token=secret"
    );
    error.stack =
      "TypeError: secret-key\n at fn (https://private.test/script.js:1:2)\n at secret (chrome-extension://mine/content.js:123:4)\n at fn (chrome-extension://other/background.js:5:6)";
    const records = sanitizeRuntimeDebugRecords([
      {
        ...fixture(),
        url: "https://private.test",
        key: "secret-key",
        reason: "secret-key",
        documentId: "secret-key",
        error: {
          ...sanitizeRuntimeDebugError(error, "mine"),
          message: error.message,
        },
      },
    ]);
    assert.deepStrictEqual(records[0].error, {
      name: "TypeError",
      category: "other",
      frames: ["content.js:123:4"],
    });
    assert(!JSON.stringify(records).includes("secret"));
    assert(!JSON.stringify(records).includes("private"));
    assert.strictEqual(
      sanitizeRuntimeDebugError(
        new Error("Extension context invalidated"),
        "mine"
      ).category,
      "context_invalidated"
    );
    assert.deepStrictEqual(
      sanitizeRuntimeDebugRecords([{ ...fixture(), event: "arbitrary" }]),
      []
    );
  });

  it("enforces both count and exact UTF-8 byte limits, retaining the newest records", () => {
    assert.strictEqual(
      sanitizeRuntimeDebugRecords(
        Array.from({ length: 1100 }, (_, time) => fixture(time))
      ).length,
      RUNTIME_DEBUG_MAX_RECORDS
    );
    const heavy = {
      ...fixture(),
      traceId: id,
      popupId: id,
      documentId: id,
      tabId: Number.MAX_SAFE_INTEGER,
      windowId: Number.MAX_SAFE_INTEGER,
      frameId: Number.MAX_SAFE_INTEGER,
      attempt: Number.MAX_SAFE_INTEGER,
      revision: Number.MAX_SAFE_INTEGER,
      generation: Number.MAX_SAFE_INTEGER,
      durationMs: 86400000,
      isOpen: true,
      isVisible: true,
      isSettingsDemo: true,
      isDisposed: true,
      isMounted: true,
      isConnected: true,
      hasFocus: true,
      isHidden: true,
      hasPointer: true,
      isGroupingBusy: true,
      hasDeferredBlur: true,
      gesturePending: true,
      reason: "inactive_document",
      trigger: "shortcut",
      position: "mouse",
      error: {
        name: "ReferenceError",
        category: "context_invalidated",
        frames: Array(8).fill("diagnostics/index.js:12345678:12345678"),
      },
    };
    const input = Array.from({ length: 1000 }, (_, time) => ({
      ...heavy,
      time,
    }));
    assert(
      runtimeDebugBytes(input as IRuntimeDebugRecord[]) >
        RUNTIME_DEBUG_MAX_BYTES
    );
    const output = sanitizeRuntimeDebugRecords(input);
    assert(output.length < 1000);
    assert(runtimeDebugBytes(output) <= RUNTIME_DEBUG_MAX_BYTES);
    assert.strictEqual(output[output.length - 1].time, 999);
  });

  it("does no writes while disabled and batches accepted operations", async () => {
    const local = memory(),
      session = memory();
    const store = createStore(local, session);
    await store.initialize();
    store.append([fixture()]);
    assert.strictEqual((await store.status()).count, 0);
    assert.strictEqual(session.writes.length, 0);
    assert.strictEqual(local.writes.length, 0);
    await store.setEnabled(true);
    store.append([fixture(1)]);
    store.append([fixture(2)]);
    assert.strictEqual(session.writes.length, 1); // Explicit enable persists its epoch.
    assert.strictEqual((await store.status()).count, 2);
    assert.strictEqual(session.writes.length, 2);
    assert.strictEqual(local.values[RUNTIME_DEBUG_ENABLED_KEY], true);
  });

  it("restores persisted records after a worker wake and clears delayed client batches", async () => {
    const local = memory({ [RUNTIME_DEBUG_ENABLED_KEY]: true }),
      session = memory({ [RUNTIME_DEBUG_LOG_KEY]: [fixture()] });
    const make = () => createStore(local, session);
    const store = make();
    await store.initialize();
    const oldEpoch = (await store.state()).epoch;
    store.append([fixture(2)], oldEpoch);
    await store.clear();
    store.append([fixture(3)], oldEpoch);
    assert.strictEqual((await store.status()).count, 0);
    store.append([fixture(4)], (await store.state()).epoch);
    await store.flush();
    const restored = make();
    assert.deepStrictEqual(
      (await restored.export()).map((record) => record.time),
      [4]
    );
    assert.strictEqual(
      (await restored.state()).epoch,
      (await store.state()).epoch
    );
  });

  it("defers disabled log reads until diagnostics needs the saved records", async () => {
    const local = memory(),
      session = memory({
        [RUNTIME_DEBUG_LOG_KEY]: [fixture()],
        [RUNTIME_DEBUG_EPOCH_KEY]: id,
      });
    const store = createStore(local, session);
    await store.initialize();
    assert.deepStrictEqual(await store.state(), { enabled: false, epoch: id });
    store.append([fixture(2)], id);
    await store.flush();
    assert.deepStrictEqual(session.reads, [[RUNTIME_DEBUG_EPOCH_KEY]]);
    assert.deepStrictEqual(await store.export(), [fixture()]);
    assert.strictEqual((await store.status()).count, 1);
    assert.deepStrictEqual(session.reads, [
      [RUNTIME_DEBUG_EPOCH_KEY],
      [RUNTIME_DEBUG_LOG_KEY],
    ]);
    assert.strictEqual(session.writes.length, 0);
  });

  it("clears deferred logs without restoring them", async () => {
    const session = memory({ [RUNTIME_DEBUG_LOG_KEY]: [fixture()] });
    const store = createStore(memory(), session);
    assert.strictEqual((await store.clear()).count, 0);
    assert.deepStrictEqual(await store.export(), []);
    assert.deepStrictEqual(session.reads, [[RUNTIME_DEBUG_EPOCH_KEY]]);
    assert.deepStrictEqual(session.values[RUNTIME_DEBUG_LOG_KEY], []);
  });

  it("preserves deferred logs when enabling and retries a failed restoration", async () => {
    const local = memory(),
      session = memory({ [RUNTIME_DEBUG_LOG_KEY]: [fixture()] });
    const store = createStore(local, session);
    await store.initialize();
    const get = session.storage.get;
    session.storage.get = (async () => {
      throw new Error("unavailable");
    }) as chrome.storage.StorageArea["get"];
    await assert.rejects(store.setEnabled(true));
    assert.strictEqual((await store.state()).enabled, false);
    assert.strictEqual(local.writes.length, 0);
    session.storage.get = get;
    await store.setEnabled(true);
    store.append([fixture(2)], (await store.state()).epoch);
    await store.flush();
    assert.deepStrictEqual(await store.export(), [fixture(), fixture(2)]);
  });

  it("rotates the client epoch across disable/re-enable and retries failed initialization", async () => {
    const local = memory(),
      session = memory();
    let fail = true;
    local.storage.get = (async () => {
      if (fail) {
        fail = false;
        throw new Error("unavailable");
      }
      return local.values;
    }) as chrome.storage.StorageArea["get"];
    const updates: string[] = [];
    const store = createStore(local, session, (_enabled, epoch) =>
      updates.push(epoch)
    );
    await assert.rejects(store.initialize());
    await store.setEnabled(true);
    const first = (await store.state()).epoch;
    await store.setEnabled(false);
    await store.setEnabled(true);
    const current = (await store.state()).epoch;
    assert.notStrictEqual(first, current);
    store.append([fixture()], first);
    assert.strictEqual((await store.status()).count, 0);
    store.append([fixture(2)], current);
    assert.strictEqual((await store.status()).count, 1);
    assert.strictEqual(updates[updates.length - 1], current);
  });

  it("keeps the current client epoch if clearing session storage fails", async () => {
    const local = memory({ [RUNTIME_DEBUG_ENABLED_KEY]: true }),
      session = memory();
    const store = createStore(local, session);
    await store.initialize();
    const epoch = (await store.state()).epoch;
    const originalSet = session.storage.set;
    session.storage.set = (async () => {
      throw new Error("unavailable");
    }) as chrome.storage.StorageArea["set"];
    await assert.rejects(store.clear());
    assert.strictEqual((await store.state()).epoch, epoch);
    session.storage.set = originalSet;
    store.append([fixture()], epoch);
    assert.strictEqual((await store.status()).count, 1);
  });

  it("cancels pending disabled batches and keeps clear after an in-flight write final", async () => {
    const local = memory({ [RUNTIME_DEBUG_ENABLED_KEY]: true }),
      session = memory();
    let release: () => void = () => {};
    let started: () => void = () => {};
    const writing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const originalSet = session.storage.set;
    let hold = true;
    session.storage.set = (async (items: Record<string, unknown>) => {
      if (hold) {
        hold = false;
        started();
        await gate;
      }
      await originalSet(items);
    }) as chrome.storage.StorageArea["set"];
    const store = createStore(local, session);
    await store.initialize();
    store.append([fixture()]);
    const flushing = store.flush();
    await writing;
    const clearing = store.clear();
    release();
    await Promise.all([flushing, clearing]);
    assert.deepStrictEqual(session.values[RUNTIME_DEBUG_LOG_KEY], []);
    store.append([fixture(2)]);
    await store.setEnabled(false);
    assert.strictEqual((await store.status()).count, 0);
  });
});

describe("Runtime Debug client lifecycle", () => {
  let saved: (PropertyDescriptor | undefined)[];
  let listeners: Set<
    (message: unknown, sender: chrome.runtime.MessageSender) => void
  >;
  let sent: { type: string; records?: IRuntimeDebugRecord[]; epoch?: string }[];
  let cleanups: (() => void)[];
  beforeEach(() => {
    saved = ["chrome", "addEventListener", "removeEventListener"].map((key) =>
      Object.getOwnPropertyDescriptor(globalThis, key)
    );
    listeners = new Set();
    sent = [];
    cleanups = [];
    Object.defineProperties(globalThis, {
      chrome: {
        configurable: true,
        value: {
          runtime: {
            id: "mine",
            onMessage: {
              addListener: (
                fn: typeof listeners extends Set<infer T> ? T : never
              ) => listeners.add(fn),
              removeListener: (
                fn: typeof listeners extends Set<infer T> ? T : never
              ) => listeners.delete(fn),
            },
            sendMessage: (
              message: typeof sent[number],
              callback?: (value: unknown) => void
            ) => {
              sent.push(message);
              queueMicrotask(() =>
                callback?.({ ok: true, value: { enabled: false, epoch: id } })
              );
            },
          },
        },
      },
      addEventListener: { configurable: true, value: () => {} },
      removeEventListener: { configurable: true, value: () => {} },
    });
  });
  afterEach(() => {
    for (const cleanup of cleanups.reverse()) cleanup();
    ["chrome", "addEventListener", "removeEventListener"].forEach(
      (key, index) => {
        if (saved[index]) Object.defineProperty(globalThis, key, saved[index]!);
        else Reflect.deleteProperty(globalThis, key);
      }
    );
  });
  it("shares listeners, emits nothing when disabled, flushes lifecycle evidence on final dispose", async () => {
    const first = initializeRuntimeDebug("content"),
      second = initializeRuntimeDebug("gesture");
    cleanups.push(first, second);
    await Promise.resolve();
    assert.strictEqual(listeners.size, 1);
    assert.strictEqual(isRuntimeDebugEnabled(), false);
    recordRuntimeDebug("popup_opened");
    assert.strictEqual(sent.length, 1); // Initialization state query only.
    for (const listener of listeners)
      listener(
        {
          type: RuntimeDebugMessage.RuntimeDebugStateChanged,
          enabled: true,
          epoch: id,
        },
        { id: "mine" }
      );
    recordRuntimeDebug("host_disconnected");
    first();
    assert.strictEqual(listeners.size, 1);
    second();
    assert.strictEqual(listeners.size, 0);
    const append = sent.find(
      (message) => message.type === RuntimeDebugMessage.AppendRuntimeDebug
    );
    assert.strictEqual(append?.records?.[0].event, "host_disconnected");
    assert.strictEqual(append?.epoch, id);
  });
  it("buffers at most 50 worker-wake events and discards them if Debug is off", () => {
    cleanups.push(initializeRuntimeDebug("background"));
    const records: IRuntimeDebugRecord[] = [];
    setRuntimeDebugSink((batch) => records.push(...batch));
    assert(createRuntimeDebugTraceId());
    for (let i = 0; i < 70; i++)
      recordRuntimeDebug("command_received", { attempt: i });
    setRuntimeDebugState(false, id);
    assert.strictEqual(records.length, 0);
    assert.strictEqual(createRuntimeDebugTraceId(), undefined);
  });
  it("retains opted-in wake events and sanitizes errors", () => {
    cleanups.push(initializeRuntimeDebug("background"));
    const records: IRuntimeDebugRecord[] = [];
    setRuntimeDebugSink((batch) => records.push(...batch));
    for (let i = 0; i < 70; i++)
      recordRuntimeDebug("command_received", { attempt: i });
    setRuntimeDebugState(true, id);
    assert.strictEqual(records.length, 50);
    assert.strictEqual(records[0].attempt, 20);
    recordRuntimeError("handler_failed", new Error("secret api key"));
    assert(!JSON.stringify(records).includes("secret"));
  });
});

describe("Runtime Debug message access", () => {
  it("restricts controls/exports to diagnostics and attributes content records to its sender", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    const local = memory(),
      session = memory();
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: {
          id: "mine",
          getURL: (path: string) => `chrome-extension://mine/${path}`,
          sendMessage: (_message: unknown, callback?: () => void) =>
            callback?.(),
        },
        storage: { local: local.storage, session: session.storage },
        tabs: { query: async () => [] },
      },
    });
    try {
      const handlers = createRuntimeDebugHandlers();
      const sender: chrome.runtime.MessageSender = {
        id: "mine",
        frameId: 0,
        url: "https://example.test/",
        tab: { id: 7, windowId: 8 } as chrome.tabs.Tab,
      };
      const diagnostics = {
        ...sender,
        url: "chrome-extension://mine/diagnostics/index.html",
      };
      assert.deepStrictEqual(
        await handlers[RuntimeDebugMessage.ExportRuntimeDebug](
          { type: RuntimeDebugMessage.ExportRuntimeDebug },
          sender
        ),
        { ok: false, code: "denied" }
      );
      assert.deepStrictEqual(
        await handlers[RuntimeDebugMessage.GetRuntimeDebugState](
          { type: RuntimeDebugMessage.GetRuntimeDebugState },
          { ...sender, id: "other" }
        ),
        { ok: false, code: "denied" }
      );
      assert.deepStrictEqual(
        await handlers[RuntimeDebugMessage.GetRuntimeDebugState](
          { type: RuntimeDebugMessage.GetRuntimeDebugState },
          {
            ...sender,
            tab: { ...sender.tab, incognito: true } as chrome.tabs.Tab,
          }
        ),
        { ok: false, code: "denied" }
      );
      await handlers[RuntimeDebugMessage.SetRuntimeDebugEnabled](
        { type: RuntimeDebugMessage.SetRuntimeDebugEnabled, enabled: true },
        diagnostics
      );
      const state = await handlers[RuntimeDebugMessage.GetRuntimeDebugState](
        { type: RuntimeDebugMessage.GetRuntimeDebugState },
        sender
      );
      assert(state.ok);
      await handlers[RuntimeDebugMessage.AppendRuntimeDebug](
        {
          type: RuntimeDebugMessage.AppendRuntimeDebug,
          records: [
            {
              ...fixture(),
              scope: "background",
              tabId: 999,
              windowId: 999,
              key: "secret",
            },
          ],
          epoch: state.ok ? state.value.epoch : "",
        },
        sender
      );
      const result = await handlers[RuntimeDebugMessage.ExportRuntimeDebug](
        { type: RuntimeDebugMessage.ExportRuntimeDebug },
        diagnostics
      );
      assert(result.ok);
      if (result.ok) {
        assert.strictEqual(result.value.records[0].tabId, 7);
        assert.strictEqual(result.value.records[0].windowId, 8);
        assert.strictEqual(result.value.records[0].scope, "content");
        assert(!JSON.stringify(result).includes("secret"));
      }
      await handlers[RuntimeDebugMessage.ClearRuntimeDebug](
        { type: RuntimeDebugMessage.ClearRuntimeDebug },
        diagnostics
      );
      // Hold the older state broadcast's tab query while another control completes.
      await new Promise((resolve) => setTimeout(resolve, 0));
      let release: (tabs: chrome.tabs.Tab[]) => void = () => {};
      const blocked = new Promise<chrome.tabs.Tab[]>((resolve) => {
        release = resolve;
      });
      let queries = 0;
      const delivered: boolean[] = [];
      Object.assign(chrome.tabs, {
        query: () => (++queries === 1 ? blocked : Promise.resolve([{ id: 9 }])),
        sendMessage: async (_tab: number, message: { enabled: boolean }) => {
          delivered.push(message.enabled);
        },
      });
      await handlers[RuntimeDebugMessage.SetRuntimeDebugEnabled](
        { type: RuntimeDebugMessage.SetRuntimeDebugEnabled, enabled: false },
        diagnostics
      );
      await handlers[RuntimeDebugMessage.SetRuntimeDebugEnabled](
        { type: RuntimeDebugMessage.SetRuntimeDebugEnabled, enabled: true },
        diagnostics
      );
      assert.strictEqual(queries, 1);
      release([{ id: 9 } as chrome.tabs.Tab]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepStrictEqual(delivered, [false, true]);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "chrome", descriptor);
      else Reflect.deleteProperty(globalThis, "chrome");
    }
  });
});
