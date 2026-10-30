import assert from "assert";
import { webcrypto } from "crypto";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { ActivityRepository } from "../repository";
import { readProducerState } from "../repository-test-helpers";
import { ACTIVITY_DATABASE_VERSION, IActivityDatabase } from "../database";
import type { IActivityControl } from "../contracts";
import type { IFocusTarget } from "./contracts";

const START = 1_000_000_000_000;
const session = { runtimeSessionId: "browser", workerRunId: "worker" };
const target: IFocusTarget = {
  tabId: 1,
  windowId: 1,
  tabKey: "tab",
  pageKey: "page",
  domain: "example.com",
};
let sequence = 0;

describe("Durable focused-time storage", () => {
  let descriptor: PropertyDescriptor | undefined;
  let repository: ActivityRepository;
  let control: IActivityControl;
  let now: number;
  let name: string;
  before(() => {
    descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
  });
  after(() => {
    if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor);
    else Reflect.deleteProperty(globalThis, "crypto");
  });
  beforeEach(async () => {
    now = START;
    name = `focus-ledger-${sequence++}`;
    repository = new ActivityRepository({ name, now: () => now });
    control = await repository.setCollectionEnabled(true);
  });
  afterEach(() => repository.close());
  async function observe(
    offset: number,
    next: IFocusTarget | null = target,
    worker = session
  ) {
    now = START + offset;
    return repository.observeFocus(control, worker, next, {
      at: now,
      monotonic: offset,
    });
  }
  async function events() {
    const db = await openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION);
    const result = await db.getAll("events");
    db.close();
    return result;
  }

  it("clears only old time evidence once and preserves other events across restart", async () => {
    await observe(0);
    await observe(60_000, null);
    const oldInterval = (await events())[0];
    const { __bytes, ...oldEvent } = oldInterval;
    await repository.write(control, {
      events: [
        {
          ...oldEvent,
          eventId: "ordinary",
          kind: "activated",
          producerId: "ordinary",
          eligibilityVersion: "1",
        },
      ],
    });
    await observe(70_000);
    const db = await openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION);
    await db.delete("meta", "activeTimeReset");
    db.close();
    repository.close();
    repository = new ActivityRepository({ name, now: () => now });
    const restored = await repository.getControl();
    assert.strictEqual(restored.dataEpoch, control.dataEpoch);
    assert.strictEqual(restored.collectionEnabled, true);
    const remaining = await events();
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].eventId, "ordinary");
    assert.strictEqual(remaining[0].focusedDurationMs, null);
    assert.strictEqual(
      (await repository.getDiagnosticStatus()).usage!.counts.events,
      1
    );
    assert.strictEqual(await repository.getFocusState(), null);
    await observe(80_000);
    await observe(90_000, null);
    repository.close();
    repository = new ActivityRepository({ name, now: () => now });
    await repository.initialize();
    assert.strictEqual(
      (await events()).length,
      2,
      "new intervals survive later restarts"
    );
  });

  it("seals only the last confirmed prefix when idle was discovered after a missed event", async () => {
    await observe(0);
    await observe(60_000);
    now = START + 90_000;
    await repository.observeFocus(
      control,
      session,
      null,
      { at: now, monotonic: 90_000 },
      true
    );
    assert.strictEqual((await events())[0].focusedDurationMs, 60_000);
    assert.strictEqual((await repository.getFocusState())!.current, null);
  });

  it("persists a single checkpoint ledger and atomically emits one stable completed event", async () => {
    const first = await observe(0);
    await observe(60_000);
    assert.strictEqual((await events()).length, 0);
    assert.strictEqual(
      (await repository.getFocusState())!.current!.confirmedThrough,
      START + 60_000
    );
    const next = await observe(90_000, null);
    const stored = await events();
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].focusedDurationMs, 90_000);
    assert.strictEqual(
      stored[0].eventId,
      `focus:${first!.current!.intervalId}`
    );
    assert.strictEqual(next!.current, null);
    await observe(90_000, null);
    assert.strictEqual((await events()).length, 1);
    assert.strictEqual(
      (await repository.getFocusState())!.version,
      next!.version
    );
    const usage = (await repository.getDiagnosticStatus()).usage!;
    assert.strictEqual(usage.counts.events, 1);
    assert(usage.logicalBytes > stored[0].__bytes);
    assert.strictEqual(
      (await readProducerState(
        name,
        stored[0].runtimeSessionId,
        stored[0].producerId
      ))!.highestSeq,
      0
    );
  });
  it("recovers a checkpoint after repository/worker restart without counting browser downtime", async () => {
    await observe(0);
    const confirmed = await observe(60_000);
    repository.close();
    repository = new ActivityRepository({ name, now: () => now });
    const resumed = await observe(90_000, target, {
      ...session,
      workerRunId: "next-worker",
    });
    assert.strictEqual(
      resumed!.current!.intervalId,
      confirmed!.current!.intervalId
    );
    assert.strictEqual(resumed!.current!.confirmedThrough, START + 90_000);
    await observe(100_000, null, {
      runtimeSessionId: "next-browser",
      workerRunId: "third-worker",
    });
    assert.strictEqual((await events())[0].focusedDurationMs, 90_000);
    assert.strictEqual((await repository.getFocusState())!.current, null);
  });
  it("seals only confirmed time on pause, rejects old revision tasks and retains the cutoff on resume", async () => {
    const initial = await observe(0);
    await observe(60_000);
    now = START + 100_000;
    const paused = await repository.setCollectionEnabled(false);
    assert.strictEqual((await events())[0].focusedDurationMs, 60_000);
    assert.strictEqual((await repository.getFocusState())!.current, null);
    assert.strictEqual(await observe(101_000), null);
    assert.strictEqual(
      paused.collectionRevision,
      control.collectionRevision + 1
    );
    control = await repository.setCollectionEnabled(true);
    const resumed = await observe(120_000);
    assert.strictEqual(resumed!.trackingSinceAt, initial!.trackingSinceAt);
    assert.strictEqual(resumed!.current!.startedAt, START + 120_000);
  });
  it("rolls back both event and state on budget failure, then safely retries", async () => {
    await observe(0);
    await observe(60_000);
    const before = await repository.getFocusState();
    const usage = (await repository.getDiagnosticStatus()).usage!;
    const budget = repository.limits.maxBytes;
    repository.limits.maxBytes = usage.logicalBytes;
    await assert.rejects(() => observe(90_000, null), /capacity/);
    assert.deepStrictEqual(await repository.getFocusState(), before);
    assert.strictEqual((await events()).length, 0);
    assert.strictEqual(
      (await repository.getDiagnosticStatus()).usage!.logicalBytes,
      usage.logicalBytes
    );
    repository.limits.maxBytes = budget;
    await observe(90_000, null);
    assert.strictEqual((await events()).length, 1);
    assert.strictEqual((await events())[0].focusedDurationMs, 90_000);
  });
  it("stops collection at capacity while preserving its confirmed prefix for a later seal", async () => {
    await observe(0);
    await observe(60_000);
    const before = await repository.getFocusState();
    const budget = repository.limits.maxBytes;
    repository.limits.maxBytes = (
      await repository.getDiagnosticStatus()
    ).usage!.logicalBytes;
    now = START + 100_000;
    const stopped = await repository.setCollectionEnabled(false);
    assert.deepStrictEqual(await repository.getFocusState(), before);
    assert.strictEqual(
      (await repository.getControl()).collectionEnabled,
      false
    );
    assert.strictEqual(
      stopped.collectionRevision,
      control.collectionRevision + 1
    );
    assert.strictEqual((await events()).length, 0);
    assert.strictEqual(await observe(110_000), null);
    repository.limits.maxBytes = budget;
    control = await repository.setCollectionEnabled(true);
    const resumed = await observe(200_000);
    assert.strictEqual(resumed!.current!.startedAt, START + 200_000);
    assert.strictEqual((await events()).length, 1);
    assert.strictEqual((await events())[0].focusedDurationMs, 60_000);
    assert.strictEqual((await events())[0].occurredAt, START + 60_000);
    await observe(200_000);
    assert.strictEqual((await events()).length, 1);
  });
  it("learning clear deletes the durable ledger and rejects stale epochs", async () => {
    await observe(0);
    await observe(60_000);
    await repository.clearLearningData(control.dataEpoch);
    assert.strictEqual(await repository.getFocusState(), null);
    assert.strictEqual(await observe(90_000), null);
    assert.strictEqual((await events()).length, 0);
  });
  it("serializes duplicate and out-of-order observations without duplicate completed evidence", async () => {
    await observe(0);
    now = START + 60_000;
    await Promise.all([
      repository.observeFocus(control, session, target, {
        at: now,
        monotonic: 60_000,
      }),
      repository.observeFocus(control, session, target, {
        at: now,
        monotonic: 60_000,
      }),
    ]);
    await observe(90_000, null);
    assert.strictEqual(await observe(50_000), null);
    assert.strictEqual((await repository.getFocusState())!.current, null);
    assert.strictEqual((await events()).length, 1);
  });
});
