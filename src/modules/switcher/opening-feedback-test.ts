import assert from "assert";
import { beginPopupOpening, getPopupOpeningFailure } from "./opening-feedback";
import { SettingsService } from "../settings/service";
import { defaultSettings } from "../settings/config";

describe("Popup opening feedback", () => {
  let original: PropertyDescriptor | undefined;
  let originalSettings: typeof SettingsService.getSettings;
  let saved: Record<string, unknown>;
  let badges: string[];
  let notices: { text: string; order: number }[];
  let writes: number;
  const flush = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };
  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    originalSettings = SettingsService.getSettings;
    saved = {};
    badges = [];
    notices = [];
    writes = 0;
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        storage: {
          session: {
            get: async () => saved,
            set: async (items: Record<string, unknown>) => {
              writes++;
              saved = { ...saved, ...items };
            },
          },
        },
        action: {
          setBadgeText: async ({ text }: { text: string }) => {
            badges.push(text);
          },
          setBadgeBackgroundColor: async () => {},
          setTitle: async () => {},
        },
        scripting: {
          executeScript: async ({ args }: { args: typeof notices }) => {
            notices.push(args[0]);
            return [];
          },
        },
      },
    });
    Object.assign(SettingsService, {
      getSettings: async () => defaultSettings,
    });
  });
  afterEach(async () => {
    await flush();
    Object.assign(SettingsService, { getSettings: originalSettings });
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  it("stores a bounded failure and shows one notice, then clears on success", async () => {
    beginPopupOpening(1)(false);
    await flush();
    assert.strictEqual(badges.pop(), "!");
    assert.strictEqual(notices.length, 1);
    assert.strictEqual((await getPopupOpeningFailure(1))!.code, "connection");
    beginPopupOpening(1)(false);
    await flush();
    assert.strictEqual(
      notices.length,
      1,
      "repeated failures do not stack notices"
    );
    beginPopupOpening(1)(true);
    await flush();
    assert.strictEqual(badges.pop(), "");
    assert.strictEqual(notices[notices.length - 1].text, "");
    assert.strictEqual(await getPopupOpeningFailure(1), null);
  });
  it("does not let an older failure overwrite a newer success or report cancellations", async () => {
    const old = beginPopupOpening(2);
    const current = beginPopupOpening(2);
    current(true);
    old(false);
    beginPopupOpening(3)(false, true);
    await flush();
    assert.strictEqual(writes, 0);
    assert.deepStrictEqual(badges, []);
    assert.deepStrictEqual(notices, []);
  });
  it("keeps ordinary successful openings silent without writes", async () => {
    beginPopupOpening(4)(true);
    await flush();
    assert.strictEqual(writes, 0);
    assert.deepStrictEqual(notices, []);
  });
  it("clears an older pending indicator when a newer request succeeds", async () => {
    const originalTimer = globalThis.setTimeout;
    let pending: (() => void) | undefined;
    globalThis.setTimeout = ((callback: () => void, delay: number) => {
      assert.strictEqual(delay, 700);
      pending = callback;
      return 0;
    }) as typeof setTimeout;
    try {
      const old = beginPopupOpening(5);
      pending!();
      await flush();
      assert.strictEqual(badges.pop(), "…");
      beginPopupOpening(5)(true);
      old(false);
      await flush();
      assert.strictEqual(badges.pop(), "");
      assert.strictEqual(await getPopupOpeningFailure(5), null);
    } finally {
      globalThis.setTimeout = originalTimer;
    }
  });
  it("still shows the page notice when the toolbar badge API fails", async () => {
    chrome.action.setBadgeText = async () => {
      throw new Error("Badge unavailable");
    };
    beginPopupOpening(6)(false);
    await flush();
    assert.strictEqual(notices.length, 1);
    assert.strictEqual((await getPopupOpeningFailure(6))!.code, "connection");
  });
  it("projects only safe fields and ignores stale or unknown failure entries", async () => {
    saved.popupOpeningFailures = [
      { tabId: 1, time: Date.now(), code: "permission", apiKey: "secret" },
      { tabId: 2, time: Date.now() - 700000, code: "connection" },
      { tabId: 3, time: Date.now(), code: "secret" },
    ];
    assert.deepStrictEqual(
      Object.keys((await getPopupOpeningFailure(1))!).sort(),
      ["code", "tabId", "time"]
    );
    assert.strictEqual(await getPopupOpeningFailure(2), null);
    assert.strictEqual(await getPopupOpeningFailure(3), null);
  });
});
