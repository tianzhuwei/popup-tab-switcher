import assert from "assert";
import { webcrypto } from "crypto";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { ActivityRepository, emptyUsage } from "../repository";
import type { IActivityControl } from "../contracts";
import { ActivityStorageError } from "../database";
import {
  HISTORY_DAY,
  IHistoryImportState,
  IHistoryPageImport,
} from "./contracts";

const NOW = 20_000 * HISTORY_DAY + 12 * 60 * 60_000;
let sequence = 0;

describe("Source-separated browser history persistence", () => {
  let descriptor: PropertyDescriptor | undefined;
  let repository: ActivityRepository;
  let control: IActivityControl;
  let now: number;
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
    now = NOW;
    repository = new ActivityRepository({
      name: `history-storage-${sequence++}`,
      now: () => now,
    });
    await repository.initialize();
    control = await repository.setCollectionEnabled(true);
  });
  afterEach(() => repository.close());
  function page(
    overrides: Partial<IHistoryPageImport> = {}
  ): IHistoryPageImport {
    return {
      pageKey: "1:page",
      identityVersion: "1",
      title: "Example",
      domain: "example.com",
      from: Math.floor(NOW / HISTORY_DAY) * HISTORY_DAY - 29 * HISTORY_DAY,
      to: NOW,
      importedAt: now,
      visits: [
        {
          visitId: "1",
          visitTime: NOW - HISTORY_DAY + 0.25,
          transition: "link",
          isLocal: true,
        },
        {
          visitId: "2",
          visitTime: NOW - 14 * HISTORY_DAY,
          transition: "typed",
          isLocal: true,
        },
      ],
      ...overrides,
    };
  }
  function state(): IHistoryImportState {
    return {
      key: "historyImport",
      source: "chrome_history",
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      status: "running",
      from: NOW - 30 * HISTORY_DAY,
      to: NOW,
      cursor: 1,
      processedPageIds: ["page-source-1"],
      pagesProcessed: 1,
      visitsImported: 2,
      pagesSkipped: 0,
      truncated: false,
      updatedAt: now,
      lastError: null,
    };
  }

  it("replaces complete windows idempotently and calculates versioned daily priors", async () => {
    assert(await repository.replaceHistoryPage(control, page()));
    assert(await repository.replaceHistoryPage(control, page()));
    const summary = await repository.getHistorySummary("1:page");
    if (!summary) throw new Error("Expected history summary");
    assert.strictEqual(summary.visits7d, 1);
    assert.strictEqual(summary.visits30d, 2);
    assert.strictEqual(summary.dailyVisits.length, 2);
    assert(
      Math.abs(summary.decayedVisits - (Math.pow(0.5, 1 / 14) + 0.5)) < 1e-9
    );
    const status = await repository.getHistoryStatus();
    assert.strictEqual(status.visits, 2);
    assert.strictEqual(status.summaries, 1);
    assert.strictEqual(
      (await repository.getDiagnosticStatus()).usage!.counts.events,
      0
    );
    assert.strictEqual(
      await repository.getHistorySummary("1:page", NOW - 1),
      null
    );
  });

  it("snapshots the collection token and page before waiting for storage", async () => {
    const token = { ...control };
    const input = page();
    const pending = repository.replaceHistoryPage(token, input);
    token.collectionRevision++;
    input.visits.push({
      visitId: "3",
      visitTime: NOW - 1,
      transition: "link",
      isLocal: true,
    });
    input.title = "Changed later";
    assert.strictEqual(await pending, true);
    const summary = (await repository.getHistorySummary("1:page"))!;
    assert.strictEqual(summary.title, "Example");
    assert.strictEqual(summary.visits30d, 2);
    const stored = (await repository.get("historyVisits", "chrome_history:1"))!;
    assert.strictEqual("key" in stored, false);
    assert.strictEqual("collectionEnabled" in stored, false);
  });

  it("does not double-count after raw retention eviction and preserves older summaries", async () => {
    await repository.replaceHistoryPage(control, page());
    now = NOW + 31 * HISTORY_DAY;
    await repository.runMaintenance();
    assert.strictEqual((await repository.getHistoryStatus()).visits, 0);
    assert.strictEqual(
      (await repository.getHistorySummary("1:page"))!.dailyVisits.length,
      2
    );
    // Reimporting the same authoritative window cannot add the counts a second time.
    await repository.replaceHistoryPage(control, page({ importedAt: now }));
    assert.strictEqual((await repository.getHistoryStatus()).visits, 0);
    assert.strictEqual(
      (await repository.getHistorySummary("1:page"))!.dailyVisits.reduce(
        (s, b) => s + b.count,
        0
      ),
      2
    );
    await repository.replaceHistoryPage(
      control,
      page({
        from: Math.floor(now / HISTORY_DAY) * HISTORY_DAY - 29 * HISTORY_DAY,
        to: now,
        importedAt: now,
        visits: [
          {
            visitId: "3",
            visitTime: now - 1,
            transition: "link",
            isLocal: true,
          },
        ],
      })
    );
    const summary = (await repository.getHistorySummary("1:page"))!;
    assert.strictEqual(
      summary.dailyVisits.reduce((s, b) => s + b.count, 0),
      3
    );
    assert.strictEqual(summary.visits30d, 1);
    now += 181 * HISTORY_DAY;
    await repository.runMaintenance();
    assert.strictEqual((await repository.getHistoryStatus()).summaries, 0);
  });

  it("prunes expired daily buckets while keeping recent evidence for the same page", async () => {
    await repository.replaceHistoryPage(control, page());
    now = NOW + 160 * HISTORY_DAY;
    await repository.replaceHistoryPage(
      control,
      page({
        from: Math.floor(now / HISTORY_DAY) * HISTORY_DAY - 29 * HISTORY_DAY,
        to: now,
        importedAt: now,
        visits: [
          {
            visitId: "3",
            visitTime: now - 1,
            transition: "link",
            isLocal: true,
          },
        ],
      })
    );
    assert.strictEqual(
      (await repository.get("historySummaries", "1:page"))!.dailyVisits.length,
      3
    );
    now += 20 * HISTORY_DAY;
    await repository.runMaintenance();
    const stored = (await repository.get("historySummaries", "1:page"))!;
    assert.strictEqual(stored.dailyVisits.length, 1);
    assert.strictEqual(stored.dailyVisits[0].count, 1);
    assert.strictEqual(stored.firstVisitDay, stored.dailyVisits[0].day);
  });

  it("rejects old epochs, paused writes, unknown transitions and conflicting source identities", async () => {
    const paused = await repository.setCollectionEnabled(false);
    assert.strictEqual(
      await repository.replaceHistoryPage(paused, page()),
      false
    );
    control = await repository.setCollectionEnabled(true);
    assert(await repository.replaceHistoryPage(control, page()));
    await assert.rejects(
      repository.replaceHistoryPage(control, page({ pageKey: "1:other" })),
      (e: unknown) => e instanceof ActivityStorageError && e.code === "conflict"
    );
    await assert.rejects(
      repository.replaceHistoryPage(
        control,
        page({
          visits: [
            {
              visitId: "3",
              visitTime: NOW - 1,
              transition: "bogus",
              isLocal: true,
            },
          ],
        })
      ),
      (e: unknown) =>
        e instanceof ActivityStorageError && e.code === "invalid_record"
    );
    await repository.clearLearningData(control.dataEpoch);
    assert.strictEqual(
      await repository.replaceHistoryPage(control, page()),
      false
    );
    assert.strictEqual(
      await repository.setHistoryState(control, state()),
      false
    );
    assert.strictEqual((await repository.getHistoryStatus()).visits, 0);
  });

  it("removes page evidence, summaries and source checkpoints within the same budget", async () => {
    await repository.replaceHistoryPage(control, page());
    await repository.setHistoryState(control, state());
    const status = await repository.getHistoryStatus();
    assert(status.state && !("processedPageIds" in status.state));
    const before = (await repository.getDiagnosticStatus()).usage!.logicalBytes;
    assert(before > 0);
    control = await repository.setCollectionEnabled(false);
    assert(await repository.deleteHistoryPages(control, ["1:page"]));
    assert.strictEqual(await repository.getHistorySummary("1:page"), null);
    assert(await repository.clearHistoryData(control));
    assert.strictEqual(await repository.getHistoryState(), null);
    assert.strictEqual(
      (await repository.getDiagnosticStatus()).usage!.logicalBytes,
      0
    );
  });

  it("admits newer pages at raw and summary caps without growing or double-counting", async () => {
    repository.close();
    repository = new ActivityRepository({
      name: `history-capped-${sequence++}`,
      now: () => now,
      limits: { maxHistoryVisits: 2, maxHistorySummaries: 1 },
    });
    await repository.initialize();
    control = await repository.setCollectionEnabled(true);
    await repository.replaceHistoryPage(control, page());
    // Same updatedAt tests that the newly admitted page wins a timestamp tie.
    const next = page({
      pageKey: "1:other",
      visits: [
        { visitId: "3", visitTime: NOW - 2, transition: "link", isLocal: true },
        { visitId: "4", visitTime: NOW - 1, transition: "link", isLocal: true },
      ],
    });
    assert(await repository.replaceHistoryPage(control, next));
    assert.strictEqual(await repository.getHistorySummary("1:page"), null);
    assert.strictEqual(
      (await repository.getHistorySummary("1:other"))!.visits30d,
      2
    );
    const first = await repository.getHistoryStatus();
    assert.strictEqual(first.visits, 2);
    assert.strictEqual(first.summaries, 1);
    assert.strictEqual(
      await repository.get("historyVisits", "chrome_history:1"),
      undefined
    );
    assert(await repository.replaceHistoryPage(control, next));
    assert.strictEqual(
      (await repository.getHistorySummary("1:other"))!.visits30d,
      2
    );
    assert.strictEqual((await repository.getHistoryStatus()).visits, 2);
    const usage = (await repository.getDiagnosticStatus()).usage!;
    assert.strictEqual(usage.evicted.historyVisits_count, 2);
    assert.strictEqual(usage.evicted.historySummaries_count, 1);
    assert.strictEqual(usage.counts.events, 0);
  });

  it("makes bounded space from history alone under byte pressure", async () => {
    repository.close();
    repository = new ActivityRepository({
      name: `history-byte-pressure-${sequence++}`,
      now: () => now,
      limits: { maxBytes: 1_000 },
    });
    await repository.initialize();
    control = await repository.setCollectionEnabled(true);
    assert(await repository.replaceHistoryPage(control, page()));
    assert(
      await repository.replaceHistoryPage(
        control,
        page({
          pageKey: "1:other",
          visits: [
            {
              visitId: "3",
              visitTime: NOW - 1,
              transition: "link",
              isLocal: true,
            },
          ],
        })
      )
    );
    assert.strictEqual(
      (await repository.getHistorySummary("1:other"))!.visits30d,
      1
    );
    const status = await repository.getDiagnosticStatus();
    assert(status.usage!.logicalBytes <= 1_000);
    assert(status.usage!.evicted.history_bytes > 0);
    assert.strictEqual(status.usage!.counts.events, 0);
  });

  it("rolls back a source batch atomically when it exceeds capacity", async () => {
    repository.close();
    repository = new ActivityRepository({
      name: `history-tiny-${sequence++}`,
      now: () => now,
      limits: { maxBytes: 400 },
    });
    await repository.initialize();
    control = await repository.setCollectionEnabled(true);
    await assert.rejects(
      repository.replaceHistoryPage(control, page()),
      (e: unknown) => e instanceof ActivityStorageError && e.code === "capacity"
    );
    const status = await repository.getHistoryStatus();
    assert.strictEqual(status.visits, 0);
    assert.strictEqual(status.summaries, 0);
    assert.strictEqual(
      (await repository.getDiagnosticStatus()).usage!.logicalBytes,
      0
    );
  });

  it("bounds Diagnostics summary inspection and rejects unavailable historical features", async () => {
    await repository.replaceHistoryPage(control, page());
    await repository.replaceHistoryPage(
      control,
      page({
        pageKey: "1:other",
        visits: [
          {
            visitId: "3",
            visitTime: NOW - 1,
            transition: "link",
            isLocal: true,
          },
        ],
      })
    );
    assert.strictEqual((await repository.getHistorySummaries(1)).length, 1);
    assert.strictEqual(
      (await repository.getHistorySummaries(20, NOW - 1)).length,
      0
    );
    await assert.rejects(
      repository.getHistorySummaries(21),
      (e: unknown) =>
        e instanceof ActivityStorageError && e.code === "invalid_record"
    );
    const cleared = await repository.clearLearningData(control.dataEpoch);
    assert.strictEqual((await repository.getHistorySummaries()).length, 0);
    assert.strictEqual(await repository.getHistoryState(), null);
    assert.notStrictEqual(cleared.dataEpoch, control.dataEpoch);
  });

  it("upgrades v2 without changing the epoch, identity or existing usage", async () => {
    const name = `history-migrate-${sequence++}`;
    const old = await openDB(name, 2, {
      upgrade(db) {
        db.createObjectStore("meta", { keyPath: "key" });
        for (const [store, keyPath] of [
          ["events", "eventId"],
          ["pages", "pageKey"],
          ["decisions", "decisionId"],
          ["predictions", "inferenceId"],
          ["presentations", ["decisionId", "displayRevision"]],
          ["outcomes", "decisionId"],
          ["logs", "logId"],
        ] as const)
          db.createObjectStore(store, { keyPath: keyPath as string });
      },
    });
    const secret = await crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const usage = emptyUsage(now);
    delete (usage.counts as Partial<typeof usage.counts>).historyVisits;
    delete (usage.counts as Partial<typeof usage.counts>).historySummaries;
    usage.counts.events = 7;
    usage.logicalBytes = 100;
    await old.put("meta", control);
    await old.put("meta", {
      key: "identity",
      dataEpoch: control.dataEpoch,
      identityVersion: "1",
      secret,
    });
    await old.put("meta", usage);
    old.close();
    repository.close();
    repository = new ActivityRepository({ name, now: () => now });
    const upgraded = await repository.initialize();
    assert.strictEqual(upgraded.dataEpoch, control.dataEpoch);
    const status = await repository.getHistoryStatus();
    assert.strictEqual(status.visits, 0);
    assert.strictEqual(status.summaries, 0);
    const db = await openDB(name);
    const migratedUsage = await db.get("meta", "usage");
    assert.strictEqual(migratedUsage.counts.events, 7);
    assert.strictEqual(migratedUsage.logicalBytes, 100);
    db.close();
  });
});
