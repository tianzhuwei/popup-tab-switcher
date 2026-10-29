import assert from "assert";
import { recordPopupOpeningDiagnostic } from "./opening-diagnostics";
import type { PopupOpeningStage } from "./opening-diagnostics";

describe("Popup opening session diagnostics", () => {
  let originalChrome: PropertyDescriptor | undefined;
  let saved: Record<string, unknown>;
  let writes: number;
  let fail: boolean;
  let concurrent: number;
  let maximumConcurrent: number;

  beforeEach(() => {
    originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    saved = {};
    writes = concurrent = maximumConcurrent = 0;
    fail = false;
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        storage: {
          session: {
            async get() {
              concurrent++;
              maximumConcurrent = Math.max(maximumConcurrent, concurrent);
              await Promise.resolve();
              return { ...saved };
            },
            async set(value: Record<string, unknown>) {
              await Promise.resolve();
              concurrent--;
              if (fail)
                throw new Error(
                  "private URL and credentials must not be stored"
                );
              writes++;
              saved = value;
            },
          },
        },
      },
    });
  });

  afterEach(async () => {
    // Wait for the recorder's serialized work before restoring the test globals.
    await recordPopupOpeningDiagnostic("invalid" as PopupOpeningStage);
    if (originalChrome)
      Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  it("serializes concurrent failures and retains only the latest 20", async () => {
    const records = Array.from({ length: 25 }, (_, id) =>
      recordPopupOpeningDiagnostic("probe_uncertain", id, id + 1)
    );
    assert.strictEqual(writes, 0);
    await Promise.all(records);
    const retained = saved.popupOpeningDiagnostics as { tabId: number }[];
    assert.strictEqual(retained.length, 20);
    assert.deepStrictEqual(
      retained.map(({ tabId }) => tabId),
      Array.from({ length: 20 }, (_, id) => id + 5)
    );
    assert.strictEqual(maximumConcurrent, 1);
  });

  it("allowlists stages and fields, including when sanitizing existing values", async () => {
    saved.popupOpeningDiagnostics = [
      {
        stage: "delivery_failed",
        time: 1,
        tabId: 2,
        url: "secret",
        error: "secret",
        key: "secret",
      },
      { stage: "private URL", time: 2 },
      { stage: "probe_uncertain", time: Infinity },
    ];
    await recordPopupOpeningDiagnostic("private error" as PopupOpeningStage, 2);
    assert.strictEqual(writes, 0);
    await recordPopupOpeningDiagnostic("initialization_failed", -5, NaN);
    const retained = saved.popupOpeningDiagnostics as Record<string, unknown>[];
    assert.deepStrictEqual(retained[0], {
      stage: "delivery_failed",
      time: 1,
      tabId: 2,
    });
    assert.deepStrictEqual(Object.keys(retained[1]).sort(), ["stage", "time"]);
    assert(!JSON.stringify(saved).includes("secret"));
  });

  it("ignores unavailable storage and recovers after a failed write", async () => {
    fail = true;
    await recordPopupOpeningDiagnostic("probe_missing", 1);
    assert.strictEqual(writes, 0);
    fail = false;
    await recordPopupOpeningDiagnostic("initialization_ready", 1);
    assert.strictEqual(writes, 1);
    delete (chrome as unknown as { storage?: unknown }).storage;
    await recordPopupOpeningDiagnostic("delivery_failed", 1);
    assert.strictEqual(writes, 1);
  });
});
