import assert from "assert";
import { SettingsService } from "../settings/service";
import type { IPageGestureSettings } from "./contracts";
import { pageGestureSettings } from "./gesture-settings";

interface IEvent {
  addListener: (listener: (...args: unknown[]) => void) => void;
  emit: (...args: unknown[]) => void;
}

function event(): IEvent {
  const listeners: ((...args: unknown[]) => void)[] = [];
  return {
    addListener: (listener) => listeners.push(listener),
    emit: (...args) => listeners.forEach((listener) => listener(...args)),
  };
}

describe("Shared page gesture registration", () => {
  const modulePath = require.resolve("./pinch-registration");
  const sessionKey = "pinchGestureInitialized";
  const version = "registration-test";
  const hold = pageGestureSettings({ isHoldGestureEnabled: true });
  let originalGlobals: (PropertyDescriptor | undefined)[];
  let originalCache: (PropertyDescriptor | undefined)[];
  let originalModule: NodeModule | undefined;
  let registration: typeof import("./pinch-registration");
  let permission: boolean;
  let registered: boolean;
  let registrations: number;
  let unregistrations: number;
  let injections: number[];
  let queries: { url?: unknown; active?: boolean }[];
  let notifications: { tabId: number; settings: IPageGestureSettings }[];
  let ready: Set<number>;
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let events: Record<string, IEvent>;
  const globalNames = ["chrome", "PRODUCTION"] as const;
  const cacheNames = ["settingsCache", "settingsInitialization"] as const;
  const tabs = [
    {
      id: 1,
      url: "https://first.example/article",
      active: true,
      status: "complete",
    },
    {
      id: 2,
      url: "https://second.example/",
      active: false,
      status: "complete",
    },
    { id: 3, url: "chrome://extensions/", active: false, status: "complete" },
  ];

  function storage(values: Record<string, unknown>) {
    return {
      get: async (key: string) => ({ [key]: values[key] }),
      set: async (update: Record<string, unknown>) =>
        Object.assign(values, update),
      remove: async (key: string) => {
        delete values[key];
      },
    };
  }

  function loadWorker() {
    delete require.cache[modulePath];
    registration = require("./pinch-registration");
  }

  async function settle(check: () => boolean) {
    for (let turn = 0; turn < 40 && !check(); turn++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.ok(check(), "Gesture registration did not settle");
  }

  function allReady() {
    const saved = session[sessionKey] as { retryTabIds?: number[] } | undefined;
    return ready.has(1) && ready.has(2) && saved?.retryTabIds?.length === 0;
  }

  function latest(tabId: number) {
    return notifications.filter((entry) => entry.tabId === tabId).slice(-1)[0]
      ?.settings;
  }

  beforeEach(() => {
    originalGlobals = globalNames.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    originalCache = cacheNames.map((name) =>
      Object.getOwnPropertyDescriptor(SettingsService, name)
    );
    Object.assign(SettingsService, {
      settingsCache: undefined,
      settingsInitialization: undefined,
    });
    originalModule = require.cache[modulePath];
    permission = true;
    registered = false;
    registrations = 0;
    unregistrations = 0;
    injections = [];
    queries = [];
    notifications = [];
    ready = new Set();
    session = {};
    local = { settings: { ...hold, themeMode: "dark" } };
    events = Object.fromEntries(
      [
        "storage",
        "permission",
        "activated",
        "updated",
        "replaced",
        "removed",
        "focus",
      ].map((name) => [name, event()])
    );
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, writable: true, value: true },
      chrome: {
        configurable: true,
        writable: true,
        value: {
          runtime: { getManifest: () => ({ version }) },
          storage: {
            session: storage(session),
            local: storage(local),
            onChanged: events.storage,
          },
          permissions: {
            contains: async () => permission,
            onRemoved: events.permission,
          },
          tabs: {
            query: async (query: { url?: unknown; active?: boolean }) => {
              queries.push(query);
              return query.active ? tabs.filter((tab) => tab.active) : tabs;
            },
            get: async (id: number) => tabs.find((tab) => tab.id === id),
            sendMessage: async (
              tabId: number,
              message: { type: string; settings: IPageGestureSettings }
            ) => {
              assert.strictEqual(message.type, "SetPageGestureSettings");
              notifications.push({ tabId, settings: { ...message.settings } });
            },
            onActivated: events.activated,
            onUpdated: events.updated,
            onReplaced: events.replaced,
            onRemoved: events.removed,
          },
          windows: { onFocusChanged: events.focus, WINDOW_ID_NONE: -1 },
          scripting: {
            getRegisteredContentScripts: async () =>
              registered ? [{ id: "popup-tab-switcher-pinch" }] : [],
            registerContentScripts: async () => {
              registered = true;
              registrations++;
            },
            unregisterContentScripts: async () => {
              registered = false;
              unregistrations++;
            },
            executeScript: async (options: {
              target: { tabId: number };
              files?: string[];
            }) => {
              const tabId = options.target.tabId;
              if (options.files) {
                injections.push(tabId);
                ready.add(tabId);
              }
              return [
                { result: ready.has(tabId), documentId: `document-${tabId}` },
              ];
            },
          },
        },
      },
    });
    loadWorker();
  });

  afterEach(async () => {
    try {
      await registration.setPageGestures(pageGestureSettings());
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      if (originalModule) require.cache[modulePath] = originalModule;
      else delete require.cache[modulePath];
      cacheNames.forEach((name, index) => {
        const descriptor = originalCache[index];
        if (descriptor)
          Object.defineProperty(SettingsService, name, descriptor);
        else Reflect.deleteProperty(SettingsService, name);
      });
      globalNames.forEach((name, index) => {
        const descriptor = originalGlobals[index];
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      });
    }
  });

  it("registers and initializes hold-only gestures without enabling pinch or restricted pages", async () => {
    await registration.setPageGestures(hold);
    await settle(allReady);
    assert.strictEqual(registrations, 1);
    assert.deepStrictEqual(injections.sort(), [1, 2]);
    assert.deepStrictEqual(latest(1), hold);
    assert.deepStrictEqual(latest(2), hold);
    assert.ok(!notifications.some((entry) => entry.tabId === 3));
  });

  it("keeps shared registration when either independent trigger remains enabled", async () => {
    await registration.setPageGestures({
      ...hold,
      isPinchGestureEnabled: true,
    });
    await settle(allReady);
    await registration.setPageGestures(hold);
    await settle(() => latest(2)?.isPinchGestureEnabled === false);
    assert.deepStrictEqual(latest(1), hold);
    const pinchOnly = {
      ...hold,
      isPinchGestureEnabled: true,
      isHoldGestureEnabled: false,
    };
    await registration.setPageGestures(pinchOnly);
    await settle(() => latest(2)?.isHoldGestureEnabled === false);
    assert.deepStrictEqual(latest(1), pinchOnly);
    assert.strictEqual(registered, true);
    assert.strictEqual(registrations, 1);
    assert.strictEqual(unregistrations, 0);
    assert.deepStrictEqual(injections.sort(), [1, 2]);
  });

  it("propagates a duration update to ready documents without reinjecting listeners", async () => {
    await registration.setPageGestures(hold);
    await settle(allReady);
    await registration.setPageGestures({ ...hold, holdGestureDelay: 900 });
    await settle(() => latest(2)?.holdGestureDelay === 900);
    assert.deepStrictEqual(latest(1), { ...hold, holdGestureDelay: 900 });
    assert.deepStrictEqual(injections.sort(), [1, 2]);
    assert.strictEqual(registrations, 1);
  });

  it("unregisters and notifies live documents when both triggers are turned off", async () => {
    await registration.setPageGestures(hold);
    await settle(allReady);
    await registration.setPageGestures(pageGestureSettings());
    assert.strictEqual(registered, false);
    assert.strictEqual(unregistrations, 1);
    assert.deepStrictEqual(latest(1), pageGestureSettings());
    assert.deepStrictEqual(latest(2), pageGestureSettings());
    assert.strictEqual(session[sessionKey], undefined);
  });

  it("refuses to activate gestures without website access", async () => {
    permission = false;
    await assert.rejects(
      registration.setPageGestures(hold),
      /Website access is required/
    );
    assert.strictEqual(registered, false);
    assert.strictEqual(registrations, 0);
    assert.strictEqual(injections.length, 0);
  });

  it("reuses saved registration after a worker restart without scanning all tabs", async () => {
    await registration.setPageGestures(hold);
    await settle(allReady);
    queries = [];
    notifications = [];
    loadWorker();
    await registration.setPageGestures(hold);
    assert.strictEqual(queries.filter((query) => query.url).length, 0);
    assert.deepStrictEqual(
      notifications.map((entry) => entry.tabId),
      [1]
    );
    assert.deepStrictEqual(injections.sort(), [1, 2]);
    assert.strictEqual(registrations, 1);
  });

  it("disables both triggers on permission revocation and retains unrelated preferences", async () => {
    local.settings = {
      ...hold,
      isPinchGestureEnabled: true,
      holdGestureDelay: 900,
      themeMode: "dark",
    };
    registration.initPageGestures();
    await settle(allReady);
    assert.strictEqual(latest(1).isPinchGestureEnabled, true);
    assert.strictEqual(latest(1).isHoldGestureEnabled, true);
    permission = false;
    events.permission.emit({ origins: ["http://*/*", "https://*/*"] });
    await settle(
      () =>
        (local.settings as IPageGestureSettings).isHoldGestureEnabled === false
    );
    assert.strictEqual(registered, false);
    assert.strictEqual(session[sessionKey], undefined);
    assert.deepStrictEqual(latest(1), pageGestureSettings());
    assert.strictEqual(
      (local.settings as { themeMode: string }).themeMode,
      "dark"
    );
    assert.strictEqual(
      (local.settings as IPageGestureSettings).isPinchGestureEnabled,
      false
    );
    assert.strictEqual(
      (local.settings as IPageGestureSettings).holdGestureDelay,
      900
    );
  });
});
