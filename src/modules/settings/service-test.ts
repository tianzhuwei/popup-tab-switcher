import assert from "assert";
import { SettingsService } from "./service";

describe("Settings service startup", () => {
  const globalNames = ["chrome", "PRODUCTION"] as const;
  let originalGlobals: (PropertyDescriptor | undefined)[];
  let reads: number;
  let readSettings: () => Promise<Record<string, unknown>>;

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
              set: async () => {},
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
});
