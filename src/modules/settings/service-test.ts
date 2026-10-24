import assert from "assert";
import { SettingsService } from "./service";

describe("Settings service startup", () => {
  const globalNames = ["chrome", "PRODUCTION"] as const;
  let originalGlobals: (PropertyDescriptor | undefined)[];
  let reads: number;
  let readSettings: () => Promise<Record<string, unknown>>;
  let writeSettings: (values: Record<string, unknown>) => Promise<void>;

  function resetCache() {
    Object.assign(SettingsService, {
      settingsCache: undefined,
      settingsInitialization: undefined,
    });
  }

  beforeEach(() => {
    originalGlobals = globalNames.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    resetCache();
    reads = 0;
    writeSettings = async () => {};
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, writable: true, value: true },
      chrome: {
        configurable: true,
        writable: true,
        value: {
          storage: {
            local: {
              get: () => {
                reads += 1;
                return readSettings();
              },
              set: (values: Record<string, unknown>) => writeSettings(values),
            },
          },
        },
      },
    });
  });

  afterEach(() => {
    resetCache();
    globalNames.forEach((name, index) => {
      const descriptor = originalGlobals[index];
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, name);
      }
    });
  });

  it("shares the pending read and live settings across callers", async () => {
    let resolveRead!: (value: Record<string, unknown>) => void;
    readSettings = () =>
      new Promise((resolve) => {
        resolveRead = resolve;
      });
    const first = SettingsService.getSettings();
    const second = SettingsService.getSettings();
    assert.strictEqual(reads, 1);
    resolveRead({ settings: { numberOfTabsToShow: 12 } });
    const [firstSettings, secondSettings] = await Promise.all([first, second]);
    assert.strictEqual(firstSettings, secondSettings);
    await firstSettings.update({ numberOfTabsToShow: 4 });
    const cached = await SettingsService.getSettings();
    assert.strictEqual(cached, firstSettings);
    assert.strictEqual(cached.numberOfTabsToShow, 4);
    assert.strictEqual(reads, 1);
  });

  it("rejects concurrent readers together and allows retry after failure", async () => {
    const failure = new Error("Settings read failed");
    let rejectRead!: (reason: Error) => void;
    readSettings = () =>
      new Promise((_resolve, reject) => {
        rejectRead = reject;
      });
    const results = Promise.allSettled([
      SettingsService.getSettings(),
      SettingsService.getSettings(),
    ]);
    rejectRead(failure);
    for (const result of await results) {
      assert.strictEqual(result.status, "rejected");
      if (result.status === "rejected") {
        assert.strictEqual(result.reason, failure);
      }
    }
    assert.strictEqual(reads, 1);
    readSettings = async () => ({ settings: { numberOfTabsToShow: 9 } });
    assert.strictEqual(
      (await SettingsService.getSettings()).numberOfTabsToShow,
      9
    );
    assert.strictEqual(reads, 2);
  });

  it("keeps saved values after failed updates and resets, then accepts a retry", async () => {
    readSettings = async () => ({ settings: { numberOfTabsToShow: 9 } });
    const settings = await SettingsService.getSettings();
    const before = settings.getSettingsObject();
    writeSettings = async () => {
      throw new Error("storage unavailable");
    };
    await assert.rejects(
      settings.update({ numberOfTabsToShow: 3, isPinchGestureEnabled: true }),
      /storage unavailable/
    );
    assert.deepStrictEqual(settings.getSettingsObject(), before);
    await assert.rejects(settings.reset(), /storage unavailable/);
    assert.deepStrictEqual(settings.getSettingsObject(), before);
    writeSettings = async () => {};
    await settings.update({ numberOfTabsToShow: 4 });
    assert.strictEqual(settings.numberOfTabsToShow, 4);
  });

  it("serializes saves without exposing pending values or dropping later changes", async () => {
    readSettings = async () => ({ settings: { numberOfTabsToShow: 9 } });
    const settings = await SettingsService.getSettings();
    const writes: Record<string, unknown>[] = [];
    let release!: () => void;
    writeSettings = async (values) => {
      writes.push(values);
      if (writes.length === 1)
        await new Promise<void>((resolve) => (release = resolve));
    };
    const first = settings.update({ numberOfTabsToShow: 4 });
    const second = settings.update({ isHoverSelectingTab: true });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(settings.numberOfTabsToShow, 9);
    release();
    await Promise.all([first, second]);
    assert.strictEqual(writes.length, 2);
    assert.strictEqual(settings.numberOfTabsToShow, 4);
    assert.strictEqual(settings.isHoverSelectingTab, true);
    assert.deepStrictEqual(writes[1], {
      settings: settings.getSettingsObject(),
    });
  });

  it("adds an off hold gesture and 650ms delay to existing settings without changing pinch", async () => {
    readSettings = async () => ({
      settings: { isPinchGestureEnabled: true, themeMode: "dark" },
    });
    const settings = await SettingsService.getSettings();
    assert.strictEqual(settings.isHoldGestureEnabled, false);
    assert.strictEqual(settings.holdGestureDelay, 650);
    assert.strictEqual(settings.isPinchGestureEnabled, true);
    assert.strictEqual(settings.themeMode, "dark");
    assert.strictEqual(settings.getSettingsObject().holdGestureDelay, 650);
  });

  it("repairs invalid hold settings on startup and bounds later duration saves", async () => {
    readSettings = async () => ({
      settings: { isHoldGestureEnabled: "true", holdGestureDelay: NaN },
    });
    const writes: Record<string, unknown>[] = [];
    writeSettings = async (values) => {
      writes.push(values);
    };
    const settings = await SettingsService.getSettings();
    assert.strictEqual(settings.isHoldGestureEnabled, false);
    assert.strictEqual(settings.holdGestureDelay, 650);
    assert.strictEqual(writes.length, 1);
    for (const [value, expected] of [
      [399, 400],
      [1201, 1200],
      [650.6, 651],
      [Infinity, 650],
    ]) {
      await settings.update({ holdGestureDelay: value });
      assert.strictEqual(settings.holdGestureDelay, expected);
      assert.strictEqual(
        (writes[writes.length - 1].settings as { holdGestureDelay: number })
          .holdGestureDelay,
        expected
      );
    }
  });

  it("saves hold independently, retains its last good settings on failure and resets it explicitly", async () => {
    readSettings = async () => ({ settings: { isPinchGestureEnabled: true } });
    const settings = await SettingsService.getSettings();
    await settings.update({
      isHoldGestureEnabled: true,
      holdGestureDelay: 900,
    });
    assert.strictEqual(settings.isHoldGestureEnabled, true);
    assert.strictEqual(settings.holdGestureDelay, 900);
    assert.strictEqual(settings.isPinchGestureEnabled, true);
    writeSettings = async () => {
      throw new Error("storage unavailable");
    };
    await assert.rejects(
      settings.update({ holdGestureDelay: 400 }),
      /storage unavailable/
    );
    assert.strictEqual(settings.holdGestureDelay, 900);
    writeSettings = async () => {};
    await settings.update({ isHoldGestureEnabled: false });
    assert.strictEqual(settings.isPinchGestureEnabled, true);
    assert.strictEqual(settings.holdGestureDelay, 900);
    await settings.reset();
    assert.strictEqual(settings.isHoldGestureEnabled, false);
    assert.strictEqual(settings.holdGestureDelay, 650);
  });
});
