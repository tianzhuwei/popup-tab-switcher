import assert from "assert";
import { ActivityCollection } from "./collection";
import type { IActivityControl } from "./contracts";
import type { IActivityServices } from "./service";

describe("Activity collection boundaries", () => {
  let control: IActivityControl;
  let revision: number;
  let reconciled: number;
  let services: IActivityServices;
  let collection: ActivityCollection;

  beforeEach(() => {
    control = {
      key: "control",
      schemaVersion: 1,
      dataEpoch: "epoch",
      collectionRevision: 0,
      collectionEnabled: false,
      identityVersion: "1",
      createdAt: 0,
      updatedAt: 0,
      observationSeq: 0,
    };
    revision = reconciled = 0;
    services = {
      repository: {
        getControl: async () => ({ ...control }),
        setCollectionEnabled: async (enabled: boolean) => {
          if (control.collectionEnabled !== enabled)
            control = {
              ...control,
              collectionEnabled: enabled,
              collectionRevision: control.collectionRevision + 1,
            };
          return { ...control };
        },
        getConfigRevision: async () => revision,
        advanceConfigRevision: async () => ++revision,
      },
      runtime: {
        initialize: async () => ({
          runtimeSessionId: "session",
          workerRunId: "worker",
        }),
        reconcileTabs: async () => {
          reconciled++;
          return true;
        },
      },
    } as unknown as IActivityServices;
    collection = new ActivityCollection(
      async () => services,
      async () => []
    );
  });

  it("reconciles before admitting queued work and does not enable collection by initialization alone", async () => {
    const order: string[] = [];
    collection.initialize({
      recover: async () => {
        order.push("recover");
      },
    });
    assert.strictEqual(await collection.request(async () => "disabled"), null);
    collection.setEnabled(true);
    const result = collection.request(async (context) => {
      order.push("record");
      return context.control.collectionRevision;
    });
    assert.strictEqual(collection.isEnabled(), true);
    assert.strictEqual(await result, 1);
    assert.strictEqual(reconciled, 1);
    assert.deepStrictEqual(order, ["recover", "record"]);
  });

  it("invalidates immediately on pause and rejects a running old-round callback after resume", async () => {
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    collection.initialize({});
    collection.setEnabled(true);
    await collection.whenIdle();
    const generation = collection.getGeneration();
    const old = collection.request(async (context) => {
      started();
      await waiting;
      return context.control.collectionRevision;
    });
    await starting;
    collection.setEnabled(false);
    assert(collection.getGeneration() > generation);
    assert.strictEqual(collection.getToken(), null);
    collection.setEnabled(true);
    release();
    assert.strictEqual(await old, null);
    await collection.whenIdle();
    assert.strictEqual(
      await collection.request(
        async (context) => context.control.collectionRevision
      ),
      3
    );
  });

  it("bounds pending work and resolves discarded requests rather than leaving promises hanging", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    collection.initialize({});
    collection.setEnabled(true);
    await collection.whenIdle();
    const held = collection.request(async () => {
      await waiting;
      return 1;
    });
    await Promise.resolve();
    let ran = 0;
    const queued = Array.from({ length: 150 }, () =>
      collection.request(async () => ++ran)
    );
    assert(collection.getStatus().dropped > 0);
    release();
    await held;
    const results = await Promise.all(queued);
    assert(ran <= 128);
    assert(results.some((value) => value === null));
  });

  it("keeps configuration revisions ordered and advances them while paused", async () => {
    collection.initialize({});
    collection.setEnabled(true);
    const before = collection.request(
      async (context) => context.configRevision
    );
    collection.advanceConfigRevision();
    const after = collection.request(async (context) => context.configRevision);
    assert.strictEqual(await before, 0);
    assert.strictEqual(await after, 1);
    collection.setEnabled(false);
    collection.advanceConfigRevision();
    await collection.whenIdle();
    collection.setEnabled(true);
    assert.strictEqual(
      await collection.request(async (context) => context.configRevision),
      2
    );
  });

  it("contains storage and recovery errors with a bounded diagnostic code", async () => {
    collection.initialize({
      recover: async () => {
        throw new Error("private-url-or-secret");
      },
    });
    collection.setEnabled(true);
    assert.strictEqual(
      await collection.request(async () => "unreachable"),
      null
    );
    assert.strictEqual(collection.getStatus().code, "activity_unavailable");
    assert.strictEqual(collection.getStatus().failures, 1);
  });

  it("reconciles a new epoch without admitting the task from before the clear", async () => {
    collection.initialize({});
    collection.setEnabled(true);
    await collection.whenIdle();
    let ran = false;
    control = {
      ...control,
      dataEpoch: "new-epoch",
      collectionRevision: control.collectionRevision + 1,
    };
    assert.strictEqual(
      await collection.request(async () => {
        ran = true;
        return true;
      }),
      null
    );
    await collection.whenIdle();
    assert.strictEqual(ran, false);
    assert.strictEqual(
      await collection.request(async (context) => context.control.dataEpoch),
      "new-epoch"
    );
    assert.strictEqual(reconciled, 2);
  });
});
