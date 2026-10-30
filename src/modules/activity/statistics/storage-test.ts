import assert from "assert";
import { webcrypto } from "crypto";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { ActivityRepository } from "../repository";
import {
  ACTIVITY_DATABASE_VERSION,
  ActivityDatabase,
  IActivityDatabase,
} from "../database";
import type { IFocusLedger } from "../focus/contracts";
import { readBrowsingStatistics } from "./storage";
import { event, page, visit, NOW } from "./aggregation-test";

let sequence = 0;

describe("Browsing statistics snapshot storage", () => {
  let descriptor: PropertyDescriptor | undefined;
  let repository: ActivityRepository;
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
    name = `statistics-snapshot-${sequence++}`;
    repository = new ActivityRepository({ name, now: () => NOW });
    await repository.initialize();
    await repository.setCollectionEnabled(true);
  });
  afterEach(() => repository.close());
  async function seed() {
    const control = await repository.getControl();
    const db = await openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION);
    const tx = db.transaction(
      ["events", "pages", "historyVisits"],
      "readwrite"
    );
    for (const source of [
      event({
        eventId: "valid",
      }),
      event({
        eventId: "focus:valid",
        kind: "focus_interval",
        eligibilityVersion: "focus-v2",
        focusedDurationMs: 1_000,
        durationQuality: "estimated",
        previousPageKey: "old",
      }),
      event({ eventId: "future", occurredAt: NOW + 1 }),
      event({ eventId: "foreign" }),
    ]) {
      await tx.objectStore("events").put({
        ...source,
        producerId: source.eventId,
        dataEpoch:
          source.eventId === "foreign" ? "old-epoch" : control.dataEpoch,
        __bytes: 1,
      });
    }
    for (const source of [
      page("new", "new.example.com"),
      page("old", "old.example.com"),
    ])
      await tx
        .objectStore("pages")
        .put({ ...source, dataEpoch: control.dataEpoch, __bytes: 1 });
    await tx
      .objectStore("historyVisits")
      .put({ ...visit(), dataEpoch: control.dataEpoch, __bytes: 1 });
    await tx.done;
    db.close();
  }
  it("reads the durable interval in the same snapshot and retains prefixes without live context", async () => {
    const control = await repository.getControl();
    const db = await openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION);
    const ledger: IFocusLedger = {
      key: "focusLedger",
      recordVersion: 1,
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      runtimeSessionId: "current-session",
      workerRunId: "worker",
      trackingSinceAt: NOW - 60_000,
      version: 1,
      observedAt: NOW - 1_000,
      monotonic: 59_000,
      retiredWorkerRunIds: [],
      current: {
        tabId: 1,
        windowId: 1,
        tabKey: "tab",
        pageKey: "unresolved",
        domain: "active.example.com",
        intervalId: "current",
        startedAt: NOW - 60_000,
        confirmedThrough: NOW - 1_000,
      },
    };
    await db.put("meta", ledger);
    const access = { enabled: false, permission: false };
    const query = { days: 1 as const, timeZone: "UTC" };
    const context = {
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      runtimeSessionId: "current-session",
    };
    const live = await repository.getBrowsingStatistics(query, access, context);
    assert.strictEqual(live.totals.focusedMs, 60_000);
    assert.strictEqual(live.sites[0].domain, "active.example.com");
    assert.strictEqual(live.totals.activations, 0);
    assert.strictEqual(live.totals.historyVisits, null);
    assert.strictEqual(
      (await repository.getBrowsingStatistics(query, access)).totals.focusedMs,
      59_000
    );
    assert.deepStrictEqual(await db.get("meta", "focusLedger"), ledger);
    assert.strictEqual(await db.count("events"), 0);
    // Atomically sealing the interval removes its ledger prefix and adds one event.
    const tx = db.transaction(["meta", "events", "pages"], "readwrite");
    await tx
      .objectStore("meta")
      .put({ ...ledger, current: null, observedAt: NOW });
    await tx.objectStore("events").put({
      ...event({
        kind: "focus_interval",
        eligibilityVersion: "focus-v2",
        eventId: "focus:current",
        producerId: "focus:current",
        previousPageKey: "unresolved",
        occurredAt: NOW,
        focusedDurationMs: 60_000,
        durationQuality: "estimated",
        createdAt: NOW,
      }),
      dataEpoch: control.dataEpoch,
      __bytes: 1,
    });
    await tx.objectStore("pages").put({
      ...page("unresolved", "active.example.com"),
      dataEpoch: control.dataEpoch,
      __bytes: 1,
    });
    await tx.done;
    const sealed = await repository.getBrowsingStatistics(
      query,
      access,
      context
    );
    assert.strictEqual(sealed.totals.focusedMs, live.totals.focusedMs);
    assert.strictEqual(sealed.totals.knownIntervals, 1);
    assert.strictEqual(sealed.coverage.scanned.events, 1);
    db.close();
  });

  it("queries exact indexed ranges, filters foreign epochs and preserves all stored records", async () => {
    await seed();
    const before = await repository.getDiagnosticStatus();
    const result = await repository.getBrowsingStatistics(
      { days: 1, timeZone: "UTC" },
      { enabled: true, permission: true }
    );
    assert.strictEqual(result.asOf, NOW);
    assert.strictEqual(
      result.dataEpoch,
      (await repository.getControl()).dataEpoch
    );
    assert.strictEqual(result.totals.activations, 1);
    assert.strictEqual(result.totals.historyVisits, 1);
    assert.strictEqual(result.totals.focusedMs, 1_000);
    assert.strictEqual(result.coverage.scanned.events, 3);
    const db = await openDB(name, ACTIVITY_DATABASE_VERSION);
    assert.strictEqual(await db.count("events"), 4);
    db.close();
    assert.deepStrictEqual(
      (await repository.getDiagnosticStatus()).usage,
      before.usage
    );
  });
  it("skips history reads when disabled and returns null instead of an available-source count", async () => {
    await seed();
    const result = await repository.getBrowsingStatistics(
      { days: 1 },
      { enabled: false, permission: true }
    );
    assert.strictEqual(result.totals.historyVisits, null);
    assert.strictEqual(result.coverage.scanned.historyVisits, 0);
  });
  it("never opens a history-summary store read when history is disabled or permission is revoked", async () => {
    await seed();
    const db = await openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION);
    const guarded = {
      transaction(stores: Parameters<ActivityDatabase["transaction"]>[0]) {
        const tx = db.transaction(stores);
        return {
          done: tx.done,
          abort: () => tx.abort(),
          objectStore(store: string) {
            assert.notStrictEqual(
              store,
              "historySummaries",
              "unavailable history must not be read"
            );
            return tx.objectStore(store as "events");
          },
        };
      },
    } as unknown as ActivityDatabase;
    for (const access of [
      { enabled: false, permission: true },
      { enabled: true, permission: false },
    ]) {
      const result = await readBrowsingStatistics(
        guarded,
        { days: 1, timeZone: "UTC" },
        NOW,
        access
      );
      assert.strictEqual(result.totals.historyVisits, null);
    }
    db.close();
  });
  it("returns a new empty epoch after learning clear", async () => {
    await seed();
    const previous = await repository.getControl();
    await repository.clearLearningData(previous.dataEpoch);
    const result = await repository.getBrowsingStatistics(
      { days: 30, timeZone: "UTC" },
      { enabled: false, permission: false }
    );
    assert.notStrictEqual(result.dataEpoch, previous.dataEpoch);
    assert.strictEqual(result.totals.activations, 0);
    assert.strictEqual(result.totals.focusedMs, null);
    assert(result.coverage.reasons.includes("no_observations"));
  });
  it("rejects unsupported range/timezone before opening a scan", async () => {
    await assert.rejects(() =>
      repository.getBrowsingStatistics({ days: 8 } as never, {
        enabled: false,
        permission: false,
      })
    );
    await assert.rejects(() =>
      repository.getBrowsingStatistics(
        { days: 1, timeZone: "invalid" },
        { enabled: false, permission: false }
      )
    );
  });
  it("bounds metadata reads and reports unattributed counts when that cap is reached", async () => {
    await seed();
    const control = await repository.getControl();
    const db = await openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION);
    const tx = db.transaction(["pages", "events"], "readwrite");
    for (let index = 0; index < 1_001; index++)
      await tx.objectStore("pages").put({
        ...page(`a-${String(index).padStart(4, "0")}`),
        dataEpoch: control.dataEpoch,
        __bytes: 1,
      });
    await tx.objectStore("events").put({
      ...event({
        eventId: "unknown-metadata",
        producerId: "metadata",
        pageKey: "new",
      }),
      dataEpoch: control.dataEpoch,
      __bytes: 1,
    });
    await tx.done;
    db.close();
    const result = await repository.getBrowsingStatistics(
      { days: 1, timeZone: "UTC" },
      { enabled: false, permission: false }
    );
    assert.strictEqual(result.coverage.truncated.metadata, true);
    assert.strictEqual(result.totals.activations, 2);
    assert.strictEqual(result.coverage.unattributed.activations, 2);
    assert(result.coverage.reasons.includes("scan_truncated"));
  });
});
