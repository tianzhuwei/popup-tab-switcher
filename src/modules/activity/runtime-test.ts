import assert from "assert";
import { webcrypto } from "crypto";
import { ActivityRuntime } from "./runtime";

const FIRST_EPOCH = "10000000-0000-4000-8000-000000000001";
const SECOND_EPOCH = "10000000-0000-4000-8000-000000000002";

describe("Activity runtime identities", () => {
  let originalCrypto: PropertyDescriptor | undefined;
  let values: Record<string, unknown>;
  let writes: number;
  let control: {
    dataEpoch: string;
    collectionRevision: number;
    collectionEnabled: boolean;
  };
  let beforeSet: () => Promise<void>;

  before(() => {
    originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
  });

  after(() => {
    if (originalCrypto) {
      Object.defineProperty(globalThis, "crypto", originalCrypto);
    } else {
      Reflect.deleteProperty(globalThis, "crypto");
    }
  });

  beforeEach(() => {
    values = { otherFeature: "untouched" };
    writes = 0;
    control = {
      dataEpoch: FIRST_EPOCH,
      collectionRevision: 1,
      collectionEnabled: true,
    };
    beforeSet = async () => {};
  });

  function runtime() {
    return new ActivityRuntime(
      { getControl: async () => ({ ...control }) },
      {
        get: async (key) => ({ [key]: structuredClone(values[key]) }),
        set: async (items) => {
          await beforeSet();
          writes += 1;
          Object.assign(values, structuredClone(items));
        },
      }
    );
  }

  it("survives worker suspension but gives each worker a new ID", async () => {
    const first = runtime();
    const firstIds = await first.initialize(control);
    const key = await first.getTabKey(7, control);
    const second = runtime();
    const secondIds = await second.initialize(control);
    assert(firstIds && secondIds && key);
    assert.strictEqual(secondIds.runtimeSessionId, firstIds.runtimeSessionId);
    assert.notStrictEqual(secondIds.workerRunId, firstIds.workerRunId);
    assert.strictEqual(await second.getTabKey(7, control), key);
    // Cached lookups and resumed reads do not rewrite the whole map.
    assert.strictEqual(writes, 2);
    assert.strictEqual(values.otherFeature, "untouched");
  });

  it("starts a new session after session storage is cleared", async () => {
    const first = await runtime().initialize(control);
    values = {};
    const second = await runtime().initialize(control);
    assert.notStrictEqual(first?.runtimeSessionId, second?.runtimeSessionId);
  });

  it("serializes instance creation and preserves explicit replacement only", async () => {
    const instance = runtime();
    const [first, same, other] = await Promise.all([
      instance.getTabKey(10, control),
      instance.getTabKey(10, control),
      instance.getTabKey(11, control),
    ]);
    assert(first && other);
    assert.strictEqual(first, same);
    assert.notStrictEqual(first, other);
    assert.strictEqual(await instance.replaceTab(12, 10, control), true);
    assert.strictEqual(await instance.getTabKey(12, control), first);
    assert.strictEqual(await instance.replaceTab(13, 999, control), false);
    assert.strictEqual(await instance.removeTab(12, control), true);
    assert.notStrictEqual(await instance.getTabKey(12, control), first);
    const otherBefore = await instance.getTabKey(11, control);
    await instance.reconcileTabs([12], control);
    assert.notStrictEqual(await instance.getTabKey(11, control), otherBefore);
  });

  it("resets mappings at collection boundaries without changing session ID", async () => {
    const instance = runtime();
    const firstIds = await instance.initialize(control);
    const first = await instance.getTabKey(1, control);
    control.collectionRevision += 1;
    control.collectionEnabled = false;
    assert.strictEqual(await instance.getTabKey(1, control), null);
    control.collectionRevision += 1;
    control.collectionEnabled = true;
    const resumed = await instance.getTabKey(1, control);
    assert.notStrictEqual(first, resumed);
    control.dataEpoch = SECOND_EPOCH;
    const afterClear = await instance.getTabKey(1, control);
    assert.notStrictEqual(resumed, afterClear);
    assert.strictEqual(
      (await instance.initialize(control))?.runtimeSessionId,
      firstIds?.runtimeSessionId
    );
  });

  it("rejects late writes and does not publish their old identity", async () => {
    const instance = runtime();
    const oldToken = { ...control };
    beforeSet = async () => {
      control.dataEpoch = SECOND_EPOCH;
    };
    assert.strictEqual(await instance.getTabKey(5, oldToken), null);
    beforeSet = async () => {};
    const next = await instance.getTabKey(5, control);
    const saved = values.activityRuntime as { dataEpoch: string };
    assert(next);
    assert.strictEqual(saved.dataEpoch, SECOND_EPOCH);
    assert.strictEqual(await instance.getTabKey(5, oldToken), null);
  });

  it("recovers after storage failure without acknowledging an identity", async () => {
    const instance = runtime();
    beforeSet = async () => {
      throw new Error("storage unavailable");
    };
    await assert.rejects(instance.getTabKey(5, control), /storage unavailable/);
    assert.strictEqual(values.activityRuntime, undefined);
    beforeSet = async () => {};
    assert(await instance.getTabKey(5, control));
  });

  it("rejects invalid tab IDs and resets malformed own storage only", async () => {
    values.activityRuntime = {
      recordVersion: 1,
      runtimeSessionId: "malformed",
      dataEpoch: FIRST_EPOCH,
      collectionRevision: 1,
      tabKeys: [[5, "bad"]],
    };
    const instance = runtime();
    assert(await instance.initialize(control));
    for (const id of [-1, Infinity, NaN, 1.5]) {
      assert.strictEqual(await instance.getTabKey(id, control), null);
    }
    assert.strictEqual(await instance.replaceTab(-1, 5, control), false);
    assert.strictEqual(await instance.reconcileTabs([NaN], control), false);
    assert.strictEqual(values.otherFeature, "untouched");
    assert(await instance.getTabKey(5, control));
  });

  it("refuses new mappings at the cap without evicting live identities", async () => {
    const sessionId = "20000000-0000-4000-8000-000000000001";
    const pairs = Array.from({ length: 2_000 }, (_, id) => [
      id,
      `30000000-0000-4000-8000-${id.toString(16).padStart(12, "0")}`,
    ]);
    values.activityRuntime = {
      recordVersion: 1,
      runtimeSessionId: sessionId,
      dataEpoch: FIRST_EPOCH,
      collectionRevision: 1,
      tabKeys: pairs,
    };
    const instance = runtime();
    assert.strictEqual(await instance.getTabKey(2_000, control), null);
    assert.strictEqual(await instance.getTabKey(0, control), pairs[0][1]);
    assert.strictEqual(writes, 0);
  });
});
