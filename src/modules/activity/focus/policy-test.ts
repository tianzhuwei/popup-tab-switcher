import assert from "assert";
import { advanceFocus, pauseFocus } from "./policy";
import type { IFocusLedger, IFocusTarget } from "./contracts";

const token = { dataEpoch: "epoch", collectionRevision: 1 };
const session = { runtimeSessionId: "browser", workerRunId: "worker-a" };
const target: IFocusTarget = {
  tabId: 1,
  windowId: 1,
  tabKey: "tab",
  pageKey: "page",
  domain: "example.com",
};
function observe(
  previous: IFocusLedger | null,
  at: number,
  next: IFocusTarget | null = target,
  worker = "worker-a",
  monotonic = at,
  runtimeSessionId = "browser"
) {
  return advanceFocus(
    previous,
    token,
    { runtimeSessionId, workerRunId: worker },
    next,
    { at, monotonic },
    `interval-${at}-${worker}`,
    at
  )!;
}

describe("Durable focus interval policy", () => {
  it("checkpoints the same interval without emitting per-minute events", () => {
    const initial = observe(null, 1_000);
    const next = observe(initial.ledger, 61_000);
    assert.strictEqual(next.event, null);
    assert.strictEqual(
      next.ledger.current!.intervalId,
      initial.ledger.current!.intervalId
    );
    assert.strictEqual(next.ledger.current!.startedAt, 1_000);
    assert.strictEqual(next.ledger.current!.confirmedThrough, 61_000);
  });
  it("seals at the one-minute idle transition and starts a fresh interval on activity", () => {
    const first = observe(null, 1_000);
    const idle = observe(first.ledger, 61_000, null);
    assert.strictEqual(idle.event!.focusedDurationMs, 60_000);
    assert.strictEqual(idle.ledger.current, null);
    const resumed = observe(idle.ledger, 300_000);
    assert.strictEqual(resumed.event, null);
    assert.strictEqual(resumed.ledger.current!.startedAt, 300_000);
    const closed = observe(resumed.ledger, 320_000, null);
    assert.strictEqual(closed.event!.focusedDurationMs, 20_000);
  });
  it("seals a foreground transition exactly once, including a genuine zero duration", () => {
    const first = observe(null, 1_000);
    const next = observe(first.ledger, 1_000, {
      ...target,
      tabId: 2,
      tabKey: "tab-two",
    });
    assert.strictEqual(next.event!.focusedDurationMs, 0);
    assert.strictEqual(next.event!.previousPageKey, target.pageKey);
    assert.strictEqual(next.event!.kind, "focus_interval");
    const duplicate = observe(next.ledger, 1_000, {
      ...target,
      tabId: 2,
      tabKey: "tab-two",
    });
    assert.strictEqual(duplicate.event, null);
    assert.strictEqual(duplicate.ledger.version, next.ledger.version);
  });
  it("continues a recently verified interval across a worker restart in the same browser session", () => {
    const current = observe(observe(null, 1_000).ledger, 61_000);
    const next = observe(current.ledger, 91_000, target, "worker-b", 1);
    assert.strictEqual(next.event, null);
    assert.strictEqual(next.ledger.current!.startedAt, 1_000);
    assert.strictEqual(next.ledger.current!.confirmedThrough, 91_000);
    assert.strictEqual(observe(next.ledger, 92_000, target, "worker-a"), null);
  });
  it("seals only the known prefix after a missed alarm or a new browser session", () => {
    const current = observe(observe(null, 1_000).ledger, 61_000);
    const delayed = observe(current.ledger, 300_000);
    assert.strictEqual(delayed.event!.focusedDurationMs, 60_000);
    assert.strictEqual(delayed.event!.occurredAt, 61_000);
    assert.strictEqual(delayed.ledger.current!.startedAt, 300_000);
    const restarted = observe(
      current.ledger,
      91_000,
      null,
      "worker-b",
      0,
      "new-browser"
    );
    assert.strictEqual(restarted.event!.focusedDurationMs, 60_000);
    assert.strictEqual(restarted.ledger.current, null);
  });
  it("does not count wall/monotonic clock anomalies or reverse-clock overlaps", () => {
    const current = observe(observe(null, 1_000).ledger, 61_000);
    const slept = observe(current.ledger, 100_000, target, "worker-a", 62_000);
    assert.strictEqual(slept.event!.focusedDurationMs, 60_000);
    assert.strictEqual(slept.ledger.current!.startedAt, 100_000);
    const reversed = observe(
      current.ledger,
      20_000,
      target,
      "worker-a",
      62_000
    );
    assert.strictEqual(reversed.ledger.current, null);
    assert.strictEqual(reversed.event!.occurredAt, 61_000);
    const stillBack = observe(
      reversed.ledger,
      30_000,
      target,
      "worker-a",
      63_000
    );
    assert.strictEqual(stillBack.ledger.current, null);
    assert.strictEqual(stillBack.event, null);
    assert.strictEqual(
      observe(current.ledger, 90_000, target, "worker-a", 60_000),
      null
    );
  });
  it("pauses without inventing an unconfirmed tail and preserves the tracking cutoff", () => {
    const current = observe(observe(null, 1_000).ledger, 61_000);
    const paused = pauseFocus(current.ledger, 110_000);
    assert.strictEqual(paused.event!.focusedDurationMs, 60_000);
    assert.strictEqual(paused.ledger.current, null);
    assert.strictEqual(paused.ledger.trackingSinceAt, 1_000);
    const resumed = advanceFocus(
      paused.ledger,
      { ...token, collectionRevision: 3 },
      session,
      target,
      { at: 150_000, monotonic: 150_000 },
      "resumed",
      150_000
    )!;
    assert.strictEqual(resumed.ledger.trackingSinceAt, 1_000);
    assert.strictEqual(resumed.ledger.current!.startedAt, 150_000);
  });
  it("rejects malformed metadata and keeps the ledger bounded across workers", () => {
    assert.throws(() => observe(null, NaN));
    assert.throws(() =>
      observe(null, 1_000, {
        ...target,
        domain: "https://example.com/private?token=secret",
      })
    );
    let current = observe(null, 1_000).ledger;
    for (let i = 1; i <= 25; i++)
      current = observe(current, 1_000 + i, target, `worker-${i}`, 0).ledger;
    assert.strictEqual(current.retiredWorkerRunIds.length, 16);
  });
});
