import assert from "assert";
import type * as PreviewService from "./service";
import { SettingsService } from "../settings/service";

const CACHE_KEY = "tabPreviewCache";
const SESSIONS_KEY = "tabPreviewSessions";
const USAGE_KEY = "tabPreviewUsage";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Tab preview startup", () => {
  const globalNames = [
    "chrome",
    "PRODUCTION",
    "setTimeout",
    "clearTimeout",
  ] as const;
  let originalGlobals: (PropertyDescriptor | undefined)[];
  let service: typeof PreviewService;
  let local: Record<string, unknown>;
  let session: Record<string, unknown>;
  let localReads: (string | string[])[];
  let sessionReads: number;
  let tabQueries: number;
  let permissionReads: number;
  let permission: boolean;
  let readSettings: () => Promise<Record<string, unknown>>;
  let readSession: () => Promise<Record<string, unknown>>;
  let containsPermission: () => Promise<boolean>;
  let startup: () => void;
  let permissionRemoved: () => void;
  const tab = {
    id: 1,
    windowId: 1,
    url: "https://example.com/",
    active: true,
    status: "complete",
  } as chrome.tabs.Tab;
  const preview = {
    tabId: tab.id,
    url: tab.url,
    dataUrl: "data:image/jpeg;base64,test",
    width: 100,
    height: 80,
    capturedAt: Date.now(),
    lastUsed: Date.now(),
  };

  function select(values: Record<string, unknown>, keys: string | string[]) {
    return Object.fromEntries(
      (typeof keys === "string" ? [keys] : keys).map((key) => [
        key,
        values[key],
      ])
    );
  }

  function remove(values: Record<string, unknown>, keys: string[]) {
    for (const key of keys) delete values[key];
    return Promise.resolve();
  }

  beforeEach(() => {
    originalGlobals = globalNames.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    local = {
      settings: { isTabPreviewEnabled: true },
      [CACHE_KEY]: [{ ...preview }],
      [USAGE_KEY]: { 1: preview.lastUsed },
    };
    session = {
      [CACHE_KEY]: [{ ...preview }],
      [USAGE_KEY]: {},
      [SESSIONS_KEY]: [
        {
          token: "restored-token",
          ownerTabId: tab.id,
          ownerUrl: tab.url,
          tabIds: [tab.id],
          expiresAt: Date.now() + 60_000,
        },
      ],
    };
    localReads = [];
    sessionReads = 0;
    tabQueries = 0;
    permissionReads = 0;
    permission = true;
    readSettings = async () => select(local, "settings");
    readSession = async () => ({ ...session });
    containsPermission = async () => permission;
    const event = { addListener: () => {} };
    const globals = {
      PRODUCTION: true,
      // Captures are outside startup restoration and must not run in these tests.
      setTimeout: () => 1,
      clearTimeout: () => {},
      chrome: {
        runtime: {
          onStartup: {
            addListener: (listener: () => void) => (startup = listener),
          },
        },
        storage: {
          onChanged: event,
          local: {
            setAccessLevel: async () => {},
            get: async (keys: string | string[]) => {
              localReads.push(keys);
              return keys === "settings" ? readSettings() : select(local, keys);
            },
            set: async (values: Record<string, unknown>) =>
              Object.assign(local, values),
            remove: (keys: string[]) => remove(local, keys),
            getBytesInUse: async () => 0,
          },
          session: {
            get: () => {
              sessionReads += 1;
              return readSession();
            },
            set: async (values: Record<string, unknown>) =>
              Object.assign(session, values),
            remove: (keys: string[]) => remove(session, keys),
          },
        },
        tabs: {
          onActivated: event,
          onUpdated: event,
          onRemoved: event,
          onReplaced: event,
          query: async () => {
            tabQueries += 1;
            return [tab];
          },
          get: async () => tab,
        },
        windows: { onFocusChanged: event },
        permissions: {
          onRemoved: {
            addListener: (listener: () => void) =>
              (permissionRemoved = listener),
          },
          contains: () => {
            permissionReads += 1;
            return containsPermission();
          },
        },
      },
    };
    for (const name of globalNames) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: globals[name],
      });
    }
    delete require.cache[require.resolve("./service")];
    service = require("./service");
  });

  afterEach(() => {
    delete require.cache[require.resolve("./service")];
    globalNames.forEach((name, index) => {
      const descriptor = originalGlobals[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  async function idle() {
    await service.getAvailableTabPreviewIds([]);
  }

  function assertCleared() {
    assert.strictEqual(local[CACHE_KEY], undefined);
    assert.strictEqual(local[USAGE_KEY], undefined);
    assert.strictEqual(session[CACHE_KEY], undefined);
    assert.strictEqual(session[SESSIONS_KEY], undefined);
    assert.strictEqual(session[USAGE_KEY], undefined);
  }

  for (const [reason, enabled, granted, permissionReadsExpected] of [
    ["disabled", false, true, 0],
    ["missing permission", true, false, 1],
  ] as const) {
    it(`cleans ${reason} caches without reading screenshots, sessions or tabs`, async () => {
      local.settings = { isTabPreviewEnabled: enabled };
      permission = granted;
      service.initTabPreviews();
      await idle();
      assert.deepStrictEqual(localReads, ["settings"]);
      assert.strictEqual(sessionReads, 0);
      assert.strictEqual(tabQueries, 0);
      assert.strictEqual(permissionReads, permissionReadsExpected);
      assertCleared();
    });
  }

  it("retains local screenshots and popup tokens on extension reload", async () => {
    service.initTabPreviews();
    assert.deepStrictEqual(await service.getAvailableTabPreviewIds([tab]), [1]);
    assert.deepStrictEqual(localReads, ["settings", [CACHE_KEY, USAGE_KEY]]);
    assert.strictEqual(sessionReads, 1);
    assert.strictEqual(tabQueries, 1);
    assert.deepStrictEqual(
      await service.readTabPreview("restored-token", 1, 1),
      {
        dataUrl: preview.dataUrl,
        width: preview.width,
        height: preview.height,
        capturedAt: preview.capturedAt,
      }
    );
    assert.strictEqual(session[CACHE_KEY], undefined);
  });

  for (const saveFails of [false, true]) {
    it(`clears revoked previews when saving settings ${
      saveFails ? "fails" : "succeeds"
    }`, async () => {
      const getSettings = SettingsService.getSettings;
      SettingsService.getSettings = async () =>
        ({
          isTabPreviewEnabled: true,
          update: async (changes) => {
            if (saveFails) throw new Error("storage unavailable");
            local.settings = changes;
          },
        } as Awaited<ReturnType<typeof getSettings>>);
      try {
        service.initTabPreviews();
        assert.deepStrictEqual(await service.getAvailableTabPreviewIds([tab]), [
          1,
        ]);
        permission = false;
        permissionRemoved();
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.deepStrictEqual(
          await service.getAvailableTabPreviewIds([tab]),
          []
        );
        assertCleared();
        assert.deepStrictEqual(local.settings, {
          isTabPreviewEnabled: saveFails,
        });
      } finally {
        SettingsService.getSettings = getSettings;
      }
    });
  }

  it("migrates legacy session screenshots when no local cache exists", async () => {
    delete local[CACHE_KEY];
    service.initTabPreviews();
    assert.deepStrictEqual(await service.getAvailableTabPreviewIds([tab]), [1]);
    assert.deepStrictEqual(local[CACHE_KEY], [preview]);
    assert.strictEqual(session[CACHE_KEY], undefined);
  });

  it("clears on browser startup without restoring or reading old screenshots", async () => {
    const settings = deferred<Record<string, unknown>>();
    readSettings = () => settings.promise;
    service.initTabPreviews();
    startup();
    settings.resolve({ settings: { isTabPreviewEnabled: true } });
    await idle();
    assert.strictEqual(sessionReads, 0);
    assert.strictEqual(tabQueries, 0);
    assertCleared();
  });

  it("honors an enable while the initial disabled settings read is pending", async () => {
    const settings = deferred<Record<string, unknown>>();
    readSettings = () => settings.promise;
    service.initTabPreviews();
    await service.setTabPreviewsEnabled(true);
    settings.resolve({ settings: { isTabPreviewEnabled: false } });
    assert.deepStrictEqual(await service.getAvailableTabPreviewIds([tab]), [1]);
    assert.strictEqual(sessionReads, 1);
  });

  it("rechecks an old permission snapshot after a concurrent new grant", async () => {
    const oldPermission = deferred<boolean>();
    containsPermission = () => oldPermission.promise;
    service.initTabPreviews();
    await new Promise<void>((resolve) => setImmediate(resolve));
    containsPermission = async () => true;
    await service.setTabPreviewsEnabled(true);
    oldPermission.resolve(false);
    assert.deepStrictEqual(await service.getAvailableTabPreviewIds([tab]), [1]);
  });

  for (const change of ["enable", "disable and reenable", "browser startup"]) {
    const retainsCache = change === "enable";
    it(`${change} during a deferred cache read ${
      retainsCache ? "retains" : "clears"
    } previews`, async () => {
      const cache = deferred<Record<string, unknown>>();
      readSession = () => cache.promise;
      service.initTabPreviews();
      await new Promise<void>((resolve) => setImmediate(resolve));
      let disabling: Promise<void> | undefined;
      if (change === "browser startup") startup();
      else {
        if (change === "disable and reenable") {
          disabling = service.setTabPreviewsEnabled(false);
        }
        await service.setTabPreviewsEnabled(true);
      }
      cache.resolve({ ...session });
      await disabling;
      assert.deepStrictEqual(
        await service.getAvailableTabPreviewIds([tab]),
        retainsCache ? [1] : []
      );
      if (!retainsCache) assertCleared();
    });
  }

  it("keeps previews unavailable after a storage read failure", async () => {
    readSession = async () => {
      throw new Error("storage unavailable");
    };
    service.initTabPreviews();
    assert.deepStrictEqual(await service.getAvailableTabPreviewIds([tab]), []);
    assert.deepStrictEqual(local[CACHE_KEY], [preview]);
  });
});
