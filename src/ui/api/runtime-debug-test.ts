import assert from "assert";
import {
  clearRuntimeDebugLog,
  downloadRuntimeDebugLog,
  getRuntimeDebugStatus,
  setRuntimeDebugEnabled,
} from "./runtime-debug";
import { RuntimeDebugMessage } from "../../platform/logging/runtime-debug-contracts";

describe("Runtime debug client", () => {
  const names = ["chrome", "document", "setTimeout"] as const;
  let descriptors: (PropertyDescriptor | undefined)[];
  let originalCreate: typeof URL.createObjectURL;
  let originalRevoke: typeof URL.revokeObjectURL;
  let requests: Record<string, unknown>[];
  let response: unknown;
  let runtimeError: { message: string } | undefined;
  let exported: Blob | undefined;
  let anchor: { href: string; download: string; click(): void; remove(): void };
  let clicks: number;
  let removals: number;
  let revocations: string[];

  beforeEach(() => {
    descriptors = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    originalCreate = URL.createObjectURL;
    originalRevoke = URL.revokeObjectURL;
    const realSetTimeout = setTimeout;
    requests = [];
    response = undefined;
    runtimeError = undefined;
    exported = undefined;
    clicks = 0;
    removals = 0;
    revocations = [];
    anchor = {
      href: "",
      download: "",
      click: () => clicks++,
      remove: () => removals++,
    };
    URL.createObjectURL = (value) => {
      exported = value as Blob;
      return "blob:runtime-debug";
    };
    URL.revokeObjectURL = (url) => revocations.push(url);
    Object.defineProperties(globalThis, {
      chrome: {
        configurable: true,
        value: {
          runtime: {
            getManifest: () => ({ version: "20261029.6" }),
            get lastError() {
              return runtimeError;
            },
            sendMessage(
              message: Record<string, unknown>,
              callback: (value: unknown) => void
            ) {
              requests.push(message);
              callback(response);
            },
          },
        },
      },
      document: {
        configurable: true,
        value: {
          createElement: () => anchor,
          body: { appendChild() {} },
        },
      },
      setTimeout: {
        configurable: true,
        value: (callback: () => void, delay: number) => {
          if (delay === 1000) {
            callback();
            return 0;
          }
          return realSetTimeout(callback, delay);
        },
      },
    });
  });

  afterEach(() => {
    names.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it("keeps runtime controls independent of learning/settings credentials", async () => {
    const status = { enabled: false, count: 0, bytes: 2 };
    response = { ok: true, value: status };
    assert.strictEqual(await getRuntimeDebugStatus(), status);
    assert.strictEqual(await setRuntimeDebugEnabled(true), status);
    assert.strictEqual(await clearRuntimeDebugLog(), status);
    assert.deepStrictEqual(requests, [
      { type: RuntimeDebugMessage.GetRuntimeDebugStatus },
      { type: RuntimeDebugMessage.SetRuntimeDebugEnabled, enabled: true },
      { type: RuntimeDebugMessage.ClearRuntimeDebug },
    ]);
  });

  it("downloads valid empty JSON without clipboard access or extra metadata", async () => {
    response = {
      ok: true,
      value: {
        records: [],
        apiKey: "private-key",
        url: "https://private.test",
      },
    };
    assert.strictEqual(await downloadRuntimeDebugLog(), 0);
    assert.strictEqual(clicks, 1);
    assert.strictEqual(removals, 1);
    assert.deepStrictEqual(revocations, ["blob:runtime-debug"]);
    assert.match(anchor.download, /^tab-switcher-runtime-debug-.*\.json$/);
    assert.strictEqual(exported!.type, "application/json");
    const data = JSON.parse(await exported!.text());
    assert.deepStrictEqual(Object.keys(data), [
      "schemaVersion",
      "extensionVersion",
      "exportedAt",
      "records",
    ]);
    assert.strictEqual(data.schemaVersion, 1);
    assert.strictEqual(data.extensionVersion, "20261029.6");
    assert(Number.isFinite(Date.parse(data.exportedAt)));
    assert.deepStrictEqual(data.records, []);
    assert(!JSON.stringify(data).includes("private"));
  });

  it("reports safe access errors and never downloads a failed response", async () => {
    response = { ok: false, code: "denied", secret: "private-key" };
    await assert.rejects(downloadRuntimeDebugLog(), /Open Diagnostics/);
    response = undefined;
    await assert.rejects(getRuntimeDebugStatus(), /unavailable/);
    runtimeError = { message: "private-key https://private.test" };
    await assert.rejects(getRuntimeDebugStatus(), (error: Error) => {
      assert.match(error.message, /unavailable/);
      assert(!error.message.includes("private"));
      return true;
    });
    assert.strictEqual(clicks, 0);
    assert.strictEqual(exported, undefined);
  });

  it("sanitizes exported records again instead of forwarding arbitrary fields", async () => {
    response = {
      ok: true,
      value: {
        records: [
          {
            time: 100,
            event: "popup_opened",
            scope: "content",
            level: "info",
            hasFocus: true,
            title: "private title",
            apiKey: "private-key",
            error: {
              name: "TypeError",
              category: "other",
              message: "private error details",
              frames: ["content.js:10:20", "https://private.test/app.js:1:2"],
            },
          },
          { time: 200, event: "private event", scope: "content" },
        ],
      },
    };
    assert.strictEqual(await downloadRuntimeDebugLog(), 1);
    const data = JSON.parse(await exported!.text());
    assert.deepStrictEqual(data.records, [
      {
        time: 100,
        event: "popup_opened",
        scope: "content",
        level: "info",
        hasFocus: true,
        error: {
          name: "TypeError",
          category: "other",
          frames: ["content.js:10:20"],
        },
      },
    ]);
    assert(!JSON.stringify(data).includes("private"));
  });

  it("releases the download anchor and object URL if clicking fails", async () => {
    response = { ok: true, value: { records: [] } };
    anchor.click = () => {
      throw new Error("Download failed");
    };
    await assert.rejects(downloadRuntimeDebugLog(), /Download failed/);
    assert.strictEqual(removals, 1);
    assert.deepStrictEqual(revocations, ["blob:runtime-debug"]);
  });
});
