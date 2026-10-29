import "fake-indexeddb/auto";
import assert from "assert";
import { webcrypto } from "crypto";
import { deleteDB } from "idb";
import { ACTIVITY_DATABASE_NAME } from "./database";
import type { getActivityService as GetService } from "./service";

describe("Activity storage assembly", () => {
  const names = ["chrome", "crypto"] as const;
  let originals: (PropertyDescriptor | undefined)[];
  let services: Awaited<ReturnType<typeof GetService>>;
  let session: Record<string, unknown>;

  beforeEach(async () => {
    await deleteDB(ACTIVITY_DATABASE_NAME);
    originals = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    session = {};
    services = null;
    Object.defineProperties(globalThis, {
      crypto: { configurable: true, value: webcrypto },
      chrome: {
        configurable: true,
        value: {
          storage: {
            session: {
              get: async () => structuredClone(session),
              set: async (values: Record<string, unknown>) => {
                Object.assign(session, structuredClone(values));
              },
            },
          },
        },
      },
    });
    delete require.cache[require.resolve("./service")];
  });

  afterEach(async () => {
    services?.repository.close();
    await deleteDB(ACTIVITY_DATABASE_NAME);
    delete require.cache[require.resolve("./service")];
    names.forEach((name, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  it("initializes once without enabling collection or accessing existing settings", async () => {
    const { getActivityService, getActivityStorageStatus } =
      require("./service") as typeof import("./service");
    const first = getActivityService();
    assert.strictEqual(first, getActivityService());
    services = await first;
    assert(services);
    assert.strictEqual(
      (await services.repository.getControl()).collectionEnabled,
      false
    );
    assert.deepStrictEqual(await services.repository.getPendingPage(), {
      decisions: [],
      predictions: [],
      nextDecision: null,
      nextPrediction: null,
    });
    assert.deepStrictEqual(Object.keys(session), ["activityRuntime"]);
    assert.deepStrictEqual(getActivityStorageStatus(), {
      state: "ready",
      code: null,
    });
  });

  it("contains startup failures, closes its connection and exposes only a safe code", async () => {
    chrome.storage.session.get = (() =>
      Promise.reject(
        new Error("private-storage-error")
      )) as typeof chrome.storage.session.get;
    const { getActivityService, getActivityStorageStatus } =
      require("./service") as typeof import("./service");
    assert.strictEqual(await getActivityService(), null);
    assert.deepStrictEqual(getActivityStorageStatus(), {
      state: "unavailable",
      code: "initialization_failed",
    });
    // Deleting the test DB also verifies that the failed startup released it.
    await deleteDB(ACTIVITY_DATABASE_NAME);
  });

  it("retries a failed startup on a later call and shares the recovered service", async () => {
    let reads = 0;
    chrome.storage.session.get = (async () => {
      if (++reads === 1) throw new Error("temporary storage failure");
      return structuredClone(session);
    }) as typeof chrome.storage.session.get;
    const { getActivityService, getActivityStorageStatus } =
      require("./service") as typeof import("./service");
    const failed = getActivityService();
    assert.strictEqual(getActivityService(), failed);
    assert.strictEqual(await failed, null);
    assert.strictEqual(reads, 1);

    const retry = getActivityService();
    assert.notStrictEqual(retry, failed);
    assert.strictEqual(getActivityService(), retry);
    services = await retry;
    assert(services);
    assert.strictEqual(reads, 2);
    assert.strictEqual(await getActivityService(), services);
    assert.deepStrictEqual(getActivityStorageStatus(), {
      state: "ready",
      code: null,
    });
    assert.strictEqual(
      (await services.repository.getControl()).collectionEnabled,
      false
    );
  });

  it("rotates page and tab identities together at an explicit clear boundary", async () => {
    const { getActivityService } =
      require("./service") as typeof import("./service");
    services = await getActivityService();
    assert(services);
    const token = await services.repository.setCollectionEnabled(true);
    const tab = { id: 7, url: "https://example.com/a?x=1", title: "Example" };
    const before = await services.identity.identify(tab, token);
    const tabKey = await services.runtime.getTabKey(7, token);
    const sessionBefore = await services.runtime.initialize(token);
    assert(before && tabKey && sessionBefore);

    const next = await services.repository.clearLearningData();
    assert.strictEqual(await services.identity.identify(tab, token), null);
    assert.strictEqual(await services.runtime.getTabKey(7, token), null);
    const after = await services.identity.identify(tab, next);
    assert(after);
    assert.notStrictEqual(after.pageKey, before.pageKey);
    assert.notStrictEqual(await services.runtime.getTabKey(7, next), tabKey);
    assert.strictEqual(
      (await services.runtime.initialize(next))?.runtimeSessionId,
      sessionBefore.runtimeSessionId
    );
  });
});
