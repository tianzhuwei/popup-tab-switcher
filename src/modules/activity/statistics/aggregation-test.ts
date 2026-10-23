import assert from "assert";
import {
  aggregateBrowsingStatistics,
  IStatisticsSnapshot,
  statisticsWindow,
} from "./aggregation";
import type { IBehaviorEvent, IPageRecord } from "../contracts";
import type { IHistoryPageSummary, IHistoryVisit } from "../history/contracts";

export const NOW = Date.parse("2026-10-23T12:00:00Z");
const DAY = 86_400_000;
export function snapshot(): IStatisticsSnapshot {
  return {
    control: {
      key: "control",
      schemaVersion: 1,
      dataEpoch: "epoch",
      collectionRevision: 1,
      collectionEnabled: true,
      identityVersion: "1",
      createdAt: NOW - DAY,
      updatedAt: NOW,
      observationSeq: 0,
    },
    events: [],
    visits: [],
    pages: [],
    summaries: [],
    historyStatus: "complete",
    evicted: {},
    scanned: { events: 0, historyVisits: 0 },
    truncated: { events: false, historyVisits: false, metadata: false },
  };
}
export function page(key: string, domain = "example.com"): IPageRecord {
  return {
    recordVersion: 1,
    dataEpoch: "epoch",
    collectionRevision: 1,
    createdAt: NOW - 30 * DAY,
    pageKey: key,
    identityVersion: "1",
    title: "Title",
    domain,
    firstSeenAt: NOW - 30 * DAY,
    lastSeenAt: NOW - 1,
  };
}
export function event(overrides: Partial<IBehaviorEvent> = {}): IBehaviorEvent {
  return {
    recordVersion: 1,
    dataEpoch: "epoch",
    collectionRevision: 1,
    createdAt: NOW - 1,
    eventId: "e",
    kind: "activated",
    runtimeSessionId: "session",
    workerRunId: "worker",
    producerId: "producer",
    producerSeq: 0,
    occurredAt: NOW - 1,
    receivedAt: NOW - 1,
    timeQuality: "estimated",
    tabKey: "tab",
    pageKey: "new",
    windowId: 1,
    previousTabKey: null,
    previousPageKey: null,
    activationCause: "browser_unknown",
    relatedDecisionId: null,
    actionId: null,
    focusedDurationMs: null,
    durationQuality: "unknown",
    navigationKind: null,
    eligibilityVersion: "1",
    ...overrides,
  };
}
export function visit(overrides: Partial<IHistoryVisit> = {}): IHistoryVisit {
  return {
    recordVersion: 1,
    dataEpoch: "epoch",
    collectionRevision: 1,
    createdAt: NOW - 1,
    visitKey: "visit",
    source: "chrome_history",
    sourceVisitId: "1",
    pageKey: "new",
    visitTime: NOW - 1,
    availableAt: NOW - 1,
    transition: "link",
    isLocal: true,
    ...overrides,
  };
}
const history = { enabled: true, permission: true };
function read(s: IStatisticsSnapshot, asOf = NOW) {
  return aggregateBrowsingStatistics(
    s,
    { days: 1, timeZone: "UTC" },
    asOf,
    history
  );
}

describe("Read-only browsing statistics aggregation", () => {
  it("preserves a known zero duration while unknown or interrupted intervals stay null", () => {
    const s = snapshot();
    s.pages = [page("old"), page("new")];
    s.events = [
      event({
        previousPageKey: "old",
        focusedDurationMs: 0,
        durationQuality: "estimated",
      }),
    ];
    const result = read(s);
    assert.strictEqual(result.totals.focusedMs, 0);
    assert.strictEqual(result.totals.knownIntervals, 1);
    const day = result.daily.find(
      (bucket) => NOW - 1 >= bucket.from && NOW - 1 < bucket.to
    )!;
    assert.strictEqual(day.focusedMs, 0);
    assert.strictEqual(day.knownIntervals, 1);
    s.events = [event({ workerRunId: "restarted", focusedDurationMs: null })];
    assert.strictEqual(read(s).totals.focusedMs, null);
    assert.strictEqual(read(s).totals.knownIntervals, 0);
  });
  it("does not count a positive interval ending exactly at the range start", () => {
    const s = snapshot();
    s.pages = [page("old", "old.example.com")];
    s.events = [
      event({
        kind: "window_blur",
        occurredAt: NOW - DAY,
        previousPageKey: "old",
        focusedDurationMs: 1_000,
        durationQuality: "estimated",
      }),
    ];
    const result = read(s);
    assert.strictEqual(result.totals.focusedMs, null);
    assert.strictEqual(result.totals.knownIntervals, 0);
    assert.strictEqual(result.sites.length, 0);
    assert(
      result.daily.every(
        (day) => day.focusedMs === null && day.knownIntervals === 0
      )
    );
  });
  it("does not reconstruct dwell from timestamps or claim complete coverage", () => {
    const s = snapshot();
    s.events = [
      event({ occurredAt: NOW - 10_000 }),
      event({ eventId: "later" }),
    ];
    const result = read(s);
    assert.strictEqual(result.totals.focusedMs, null);
    assert(
      result.coverage.reasons.includes("collection_gaps_not_reconstructed")
    );
    assert(
      result.coverage.reasons.includes(
        "open_and_worker_interrupted_intervals_not_counted"
      )
    );
  });
  it("validates rolling ranges and timezones without a client clock", () => {
    assert.deepStrictEqual(
      statisticsWindow({ days: 7, timeZone: "UTC" }, NOW),
      { from: NOW - 7 * DAY, to: NOW, timeZone: "UTC" }
    );
    assert.throws(() => statisticsWindow({ days: 2 } as never, NOW));
    assert.throws(() =>
      statisticsWindow({ days: 1, timeZone: "wrong/timezone" }, NOW)
    );
  });
  it("attributes a completed transition to its previous page and clips the range", () => {
    const s = snapshot();
    s.pages = [page("old", "old.example.com"), page("new", "new.example.com")];
    s.events = [
      event({
        occurredAt: NOW - DAY + 1_000,
        previousPageKey: "old",
        focusedDurationMs: 2_000,
        durationQuality: "estimated",
      }),
    ];
    const result = read(s);
    assert.strictEqual(result.totals.focusedMs, 1_000);
    assert.strictEqual(result.totals.activations, 1);
    assert.strictEqual(
      result.sites.find((r) => r.domain === "old.example.com")!.focusedMs,
      1_000
    );
    assert.strictEqual(
      result.sites.find((r) => r.domain === "new.example.com")!.focusedMs,
      null
    );
  });
  it("counts navigation history separately from tab activations and never loading callbacks", () => {
    const s = snapshot();
    s.pages = [page("new")];
    s.events = [event(), event({ eventId: "navigation", kind: "navigated" })];
    s.visits = [visit()];
    const result = read(s);
    assert.strictEqual(result.totals.activations, 1);
    assert.strictEqual(result.totals.historyVisits, 1);
    assert.strictEqual(result.totals.focusedMs, null);
  });
  it("ignores future, stale-epoch and outside-window evidence", () => {
    const s = snapshot();
    s.pages = [page("new")];
    s.events = [
      event({ occurredAt: NOW }),
      event({ occurredAt: NOW - DAY - 1 }),
      event({ dataEpoch: "old" }),
      event({ createdAt: NOW + 1 }),
    ];
    s.visits = [
      visit({ availableAt: NOW + 1 }),
      visit({ visitTime: NOW }),
      visit({ dataEpoch: "old" }),
    ];
    assert.strictEqual(read(s).totals.activations, 0);
    assert.strictEqual(read(s).totals.historyVisits, 0);
  });
  it("uses summary hostname fallback without treating summary buckets as raw visits", () => {
    const s = snapshot();
    s.summaries = [
      {
        ...page("new"),
        source: "chrome_history",
        featureVersion: "history-prior-v1",
        dailyVisits: [{ day: NOW - DAY, count: 99, lastVisitTime: NOW - 1 }],
        firstVisitDay: NOW - DAY,
        coverageFrom: NOW - DAY,
        coverageTo: NOW,
        availableAt: NOW - 1,
        updatedAt: NOW - 1,
      } as IHistoryPageSummary,
    ];
    s.events = [event()];
    s.visits = [visit()];
    const result = read(s);
    assert.strictEqual(result.sites[0].historyVisits, 1);
    assert.strictEqual(result.sites[0].domain, "example.com");
    for (const access of [
      { enabled: false, permission: true },
      { enabled: true, permission: false },
    ]) {
      const unavailable = aggregateBrowsingStatistics(
        s,
        { days: 1, timeZone: "UTC" },
        NOW,
        access
      );
      assert.strictEqual(unavailable.sites.length, 0);
      assert.strictEqual(unavailable.coverage.unattributed.activations, 1);
      assert.strictEqual(unavailable.totals.historyVisits, null);
    }
  });
  it("reports unattributed evidence and unavailable history without fabricating durations", () => {
    const s = snapshot();
    s.events = [
      event({
        previousPageKey: "old",
        focusedDurationMs: 100,
        durationQuality: "estimated",
      }),
    ];
    const result = aggregateBrowsingStatistics(
      s,
      { days: 1, timeZone: "UTC" },
      NOW,
      { enabled: false, permission: true }
    );
    assert.strictEqual(result.totals.historyVisits, null);
    assert.strictEqual(result.coverage.unattributed.activations, 1);
    assert.strictEqual(result.coverage.unattributed.focusedMs, 100);
    assert.strictEqual(result.coverage.partial, true);
    assert(result.coverage.reasons.includes("missing_page_metadata"));
    assert.strictEqual(result.sites.length, 0);
  });
  it("splits a known interval at local midnight", () => {
    const s = snapshot();
    s.pages = [page("old")];
    s.events = [
      event({
        occurredAt: Date.parse("2026-10-23T00:30:00Z"),
        previousPageKey: "old",
        focusedDurationMs: 3_600_000,
        durationQuality: "estimated",
      }),
    ];
    const result = read(s);
    assert.deepStrictEqual(
      result.daily.map((d) => d.focusedMs),
      [1_800_000, 1_800_000]
    );
  });
  it("uses DST-safe local days while keeping a rolling 168-hour total", () => {
    const asOf = Date.parse("2026-11-03T12:00:00Z");
    const result = aggregateBrowsingStatistics(
      snapshot(),
      { days: 7, timeZone: "America/New_York" },
      asOf,
      history
    );
    const fallBack = result.daily.find((d) => d.date === "2026-11-01")!;
    assert.strictEqual(fallBack.to - fallBack.from, 25 * 3_600_000);
    assert.strictEqual(result.to - result.from, 7 * DAY);
    assert.strictEqual(
      result.daily.reduce((sum, d) => sum + d.to - d.from, 0),
      7 * DAY
    );
  });
  it("bounds site responses but preserves totals for all observed sites", () => {
    const s = snapshot();
    for (let i = 0; i < 201; i++) {
      s.pages.push(page(String(i), `site${i}.example.com`));
      s.events.push(event({ eventId: String(i), pageKey: String(i) }));
    }
    const result = read(s);
    assert.strictEqual(result.sites.length, 200);
    assert.strictEqual(result.totals.siteCount, 201);
    assert.strictEqual(result.totals.activations, 201);
    assert.strictEqual(result.coverage.truncated.sites, true);
  });
});

function focusedSnapshot(): IStatisticsSnapshot {
  const s = snapshot();
  s.focusContext = {
    dataEpoch: "epoch",
    collectionRevision: 1,
    runtimeSessionId: "session",
  };
  s.focusLedger = {
    key: "focusLedger",
    recordVersion: 1,
    dataEpoch: "epoch",
    collectionRevision: 1,
    runtimeSessionId: "session",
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
      pageKey: "current",
      domain: "current.example.com",
      intervalId: "interval",
      startedAt: NOW - 60_000,
      confirmedThrough: NOW - 1_000,
    },
  };
  return s;
}

describe("Durable foreground statistics", () => {
  it("adds a current interval with domain fallback and no synthetic activations", () => {
    const s = focusedSnapshot();
    const result = read(s);
    assert.strictEqual(result.totals.focusedMs, 60_000);
    assert.strictEqual(result.totals.activations, 0);
    assert.strictEqual(result.totals.historyVisits, 0);
    assert.strictEqual(result.sites[0].domain, "current.example.com");
    assert.strictEqual(result.sites[0].focusedMs, 60_000);
    assert.strictEqual(result.totals.knownIntervals, 1);
    assert(result.coverage.reasons.includes("current_interval_live_tail"));
    assert(!result.coverage.reasons.includes("no_observations"));
    assert.deepStrictEqual(
      read(s),
      result,
      "repeated reads must never mutate or double-accrue"
    );
  });

  it("preserves confirmed evidence while suppressing failed, stale, off or foreign-session tails", () => {
    for (const modify of [
      (s: IStatisticsSnapshot) => {
        s.focusContext = null;
      },
      (s: IStatisticsSnapshot) => {
        s.focusContext!.runtimeSessionId = "restarted-browser";
      },
      (s: IStatisticsSnapshot) => {
        s.focusContext!.collectionRevision = 2;
      },
      (s: IStatisticsSnapshot) => {
        s.control.collectionEnabled = false;
      },
      (s: IStatisticsSnapshot) => {
        s.control.collectionRevision = 2;
      },
      (s: IStatisticsSnapshot) => {
        s.focusContext!.dataEpoch = "cleared";
      },
    ]) {
      const s = focusedSnapshot();
      modify(s);
      assert.strictEqual(read(s).totals.focusedMs, 59_000);
      assert(!read(s).coverage.reasons.includes("current_interval_live_tail"));
    }
    const s = focusedSnapshot();
    s.focusLedger!.observedAt = NOW - 180_000;
    s.focusLedger!.trackingSinceAt = NOW - 300_000;
    s.focusLedger!.current!.startedAt = NOW - 300_000;
    s.focusLedger!.current!.confirmedThrough = NOW - 180_000;
    assert.strictEqual(read(s).totals.focusedMs, 120_000);
  });

  it("rejects future cutoffs, invalid intervals and foreign-epoch ledgers", () => {
    for (const modify of [
      (s: IStatisticsSnapshot) => {
        s.focusLedger!.dataEpoch = "previous";
      },
      (s: IStatisticsSnapshot) => {
        s.focusLedger!.trackingSinceAt = NOW + 1;
      },
      (s: IStatisticsSnapshot) => {
        s.focusLedger!.current!.confirmedThrough = NOW + 1;
      },
    ]) {
      const s = focusedSnapshot();
      modify(s);
      assert.strictEqual(read(s).totals.focusedMs, null);
    }
  });

  it("keeps the legacy cutoff when a newer checkpoint races the query clock", () => {
    const s = focusedSnapshot();
    s.focusLedger!.trackingSinceAt = 1000;
    s.focusLedger!.observedAt = 3100;
    s.focusLedger!.current = null;
    s.events = [
      event({
        occurredAt: 2000,
        createdAt: 2000,
        focusedDurationMs: 1000,
        durationQuality: "estimated",
        previousPageKey: "old",
      }),
      event({
        kind: "focus_interval",
        eventId: "focus:old",
        occurredAt: 2000,
        createdAt: 2000,
        focusedDurationMs: 1000,
        durationQuality: "estimated",
        previousPageKey: "old",
      }),
    ];
    assert.strictEqual(read(s, 3000).totals.focusedMs, 1000);
    assert.strictEqual(read(s, 3000).totals.knownIntervals, 1);
    s.events = s.events.slice(0, 1);
    for (const ledger of [
      { ...s.focusLedger!, trackingSinceAt: 3100 },
      { ...s.focusLedger!, dataEpoch: "foreign" },
    ]) {
      s.focusLedger = ledger;
      assert.strictEqual(
        read(s, 3000).totals.focusedMs,
        1000,
        "invalid cutoff must not remove legacy time"
      );
    }
  });

  it("clips a newer confirmed interval prefix to asOf without extrapolating", () => {
    const s = focusedSnapshot();
    s.focusLedger!.observedAt = NOW + 1000;
    s.focusLedger!.current!.confirmedThrough = NOW + 1000;
    const result = read(s);
    assert.strictEqual(result.totals.focusedMs, 60_000);
    assert(!result.coverage.reasons.includes("current_interval_live_tail"));
    s.focusLedger!.current!.startedAt = NOW + 1;
    assert.strictEqual(read(s).totals.focusedMs, null);
  });

  it("clips overlapping legacy durations and counts closed endpoint exactly at asOf", () => {
    const s = focusedSnapshot();
    s.pages = [page("legacy", "legacy.example.com")];
    s.events = [
      event({
        previousPageKey: "legacy",
        occurredAt: NOW - 30_000,
        focusedDurationMs: 60_000,
        durationQuality: "estimated",
      }),
    ];
    const before = read(s);
    assert.strictEqual(before.totals.focusedMs, 90_000);
    s.events.push(
      event({
        kind: "focus_interval",
        eventId: "focus:interval",
        previousPageKey: "current",
        occurredAt: NOW,
        focusedDurationMs: 60_000,
        durationQuality: "estimated",
      })
    );
    s.pages.push(page("current", "current.example.com"));
    s.focusLedger!.observedAt = NOW;
    s.focusLedger!.current = null;
    const after = read(s);
    assert.strictEqual(after.totals.focusedMs, before.totals.focusedMs);
    assert.strictEqual(after.totals.activations, before.totals.activations);
    assert.strictEqual(
      after.totals.knownIntervals,
      before.totals.knownIntervals
    );
    assert.strictEqual(
      after.sites.find((row) => row.domain === "legacy.example.com")!.focusedMs,
      30_000
    );
  });

  it("splits a confirmed current interval over local dates and clips rolling range", () => {
    const s = focusedSnapshot();
    s.focusLedger!.trackingSinceAt = NOW - 2 * DAY;
    s.focusLedger!.current!.startedAt = NOW - 2 * DAY;
    const result = aggregateBrowsingStatistics(
      s,
      { days: 1, timeZone: "America/New_York" },
      NOW,
      history
    );
    assert.strictEqual(result.totals.focusedMs, DAY);
    assert.strictEqual(
      result.daily.reduce((sum, d) => sum + (d.focusedMs || 0), 0),
      DAY
    );
    assert(result.daily.length > 1);
  });
});
