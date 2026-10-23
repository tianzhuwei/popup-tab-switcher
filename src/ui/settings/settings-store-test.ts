import assert from "assert";
import { defaultSettings } from "../../modules/settings/config";
import type {
  ISettings,
  ISettingsClient,
} from "../../modules/settings/contracts";
import { createSettingsStore } from "./settings-store";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function fixture() {
  let saved = { ...defaultSettings };
  let listener = () => {};
  let previews = 0;
  let unsubscribed = false;
  const client: ISettingsClient = {
    update: async (options) => {
      saved = { ...saved, ...options };
    },
    reset: async () => {
      saved = { ...defaultSettings };
    },
    getSettingsObject: async () => ({ ...saved }),
    preview: () => previews++,
    subscribe: (callback) => {
      listener = callback;
      return () => {
        unsubscribed = true;
      };
    },
  };
  const settings = createSettingsStore({
    initialSettings: { ...saved },
    settingsService: client,
    areShortcutsEnabled: true,
    isShortcutsBannerVisible: false,
  });
  return {
    ...settings,
    client,
    changed: () => listener(),
    save: (options: Partial<ISettings>) => {
      saved = { ...saved, ...options };
    },
    get previews() {
      return previews;
    },
    get unsubscribed() {
      return unsubscribed;
    },
  };
}

describe("settings store synchronization", () => {
  it("applies external settings without opening the preview", async () => {
    const f = fixture();
    f.save({ themeMode: "dark" });
    f.changed();
    await flush();
    assert.strictEqual(f.store.settings.themeMode, "dark");
    assert.strictEqual(f.previews, 0);
  });

  it("discards a slow external read after a local write", async () => {
    const f = fixture();
    const old = deferred<ISettings>();
    const get = f.client.getSettingsObject;
    f.client.getSettingsObject = () => {
      f.client.getSettingsObject = get;
      return old.promise;
    };
    f.changed();
    await f.setSettingsOptions({ themeMode: "dark" });
    old.resolve({ ...defaultSettings, themeMode: "light" });
    await flush();
    assert.strictEqual(f.store.settings.themeMode, "dark");
    assert.strictEqual(f.previews, 1);
  });

  it("defers external refreshes while writes and reset are queued", async () => {
    const f = fixture();
    const gate = deferred<void>();
    const update = f.client.update;
    f.client.update = async (options) => {
      await gate.promise;
      await update(options);
    };
    const first = f.setSettingsOptions({ themeMode: "dark" });
    const second = f.restoreDefaultSettings();
    f.save({ themeMode: "light" });
    f.changed();
    await flush();
    assert.strictEqual(f.store.isSaving, true);
    gate.resolve();
    await Promise.all([first, second]);
    assert.strictEqual(f.store.isSaving, false);
    assert.strictEqual(f.store.settings.themeMode, defaultSettings.themeMode);
    assert.strictEqual(f.previews, 1);
  });

  it("rolls back a failed write, exposes its error, and allows retry", async () => {
    const f = fixture();
    const update = f.client.update;
    f.client.update = async () => {
      throw new Error("Permission denied");
    };
    await assert.rejects(
      f.setSettingsOptions({ themeMode: "dark" }),
      /Permission denied/
    );
    assert.strictEqual(f.store.settings.themeMode, defaultSettings.themeMode);
    assert.strictEqual(f.store.error, "Permission denied");
    assert.strictEqual(f.store.isSaving, false);
    assert.strictEqual(f.previews, 0);
    f.client.update = update;
    await f.setSettingsOptions({ themeMode: "dark" });
    assert.strictEqual(f.store.error, null);
    assert.strictEqual(f.store.settings.themeMode, "dark");
  });

  it("ignores stale external responses and disposes only its subscription", async () => {
    const f = fixture();
    const old = deferred<ISettings>();
    const get = f.client.getSettingsObject;
    f.client.getSettingsObject = () => {
      f.client.getSettingsObject = get;
      return old.promise;
    };
    f.changed();
    f.save({ themeMode: "dark" });
    f.changed();
    await flush();
    old.resolve({ ...defaultSettings, themeMode: "light" });
    await flush();
    assert.strictEqual(f.store.settings.themeMode, "dark");
    f.dispose();
    f.save({ themeMode: "light" });
    f.changed();
    await flush();
    assert.strictEqual(f.unsubscribed, true);
    assert.strictEqual(f.store.settings.themeMode, "dark");
  });

  it("keeps saving visible if another write queues during deferred refresh", async () => {
    const f = fixture();
    const refresh = deferred<ISettings>();
    const secondWrite = deferred<void>();
    const get = f.client.getSettingsObject;
    let reads = 0;
    f.client.getSettingsObject = async () => {
      if (++reads === 2) return refresh.promise;
      return get();
    };
    const first = f.setSettingsOptions({ themeMode: "dark" });
    f.changed();
    await flush();
    const update = f.client.update;
    f.client.update = async (options) => {
      await secondWrite.promise;
      await update(options);
    };
    const second = f.setSettingsOptions({ themeMode: "light" });
    refresh.resolve({ ...defaultSettings, themeMode: "dark" });
    await flush();
    assert.strictEqual(f.store.isSaving, true);
    secondWrite.resolve();
    await Promise.all([first, second]);
    assert.strictEqual(f.store.isSaving, false);
    assert.strictEqual(f.store.settings.themeMode, "light");
  });

  it("handles failed external reads without unhandled rejection", async () => {
    const f = fixture();
    const get = f.client.getSettingsObject;
    f.client.getSettingsObject = async () => {
      throw new Error("Worker unavailable");
    };
    f.changed();
    await flush();
    assert.strictEqual(f.store.error, "Worker unavailable");
    f.client.getSettingsObject = get;
    f.changed();
    await flush();
    assert.strictEqual(f.store.error, null);
  });
});
