import assert from "assert";
import { createDecisionTrace } from "./decision-trace";
import type {
  IDecisionReceipt,
  ITraceAttempt,
  ITraceBinding,
} from "../../modules/activity/trace-contracts";

const binding = (decisionId: string): ITraceBinding => ({
  decisionId,
  dataEpoch: "epoch",
  collectionRevision: 3,
});
const presentation = (ids = [1, 2]) => ({
  reason: "initial" as const,
  orderedTabIds: ids,
  selectedTabId: ids[0],
  protectedReasonsByTab: {},
  displayProbabilities: { "1": 0.75 },
  rankingTrace: {
    inferenceId: "inference",
    source: "remote" as const,
    cacheAgeMs: 0,
  },
  renderedCount: ids.length,
  listTruncated: false,
});
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("Local decision facts", () => {
  let id: number;
  let clock: number;
  let attempts: ITraceAttempt[];
  let receipts: IDecisionReceipt[];
  let begin: (attempt: ITraceAttempt) => Promise<ITraceBinding | null>;
  let record: (receipt: IDecisionReceipt) => Promise<boolean>;

  beforeEach(() => {
    id = 0;
    clock = 10;
    attempts = [];
    receipts = [];
    begin = async (attempt) => {
      attempts.push({ ...attempt });
      return binding(attempt.decisionId);
    };
    record = async (receipt) => {
      receipts.push(structuredClone(receipt));
      return true;
    };
  });

  function trace() {
    return createDecisionTrace({
      begin: (attempt) => begin(attempt),
      record: (receipt) => record(receipt),
      createId: () => String(++id),
      now: () => clock + 1000,
      monotonicNow: () => clock,
    });
  }

  it("records displayed probabilities only for ordinary rows after pinning", async () => {
    const local = trace();
    local.begin("opening", "shortcut");
    local.presentation({
      ...presentation([1, 2, 3, 4]),
      protectedReasonsByTab: {
        "1": ["current"],
        "2": ["previous"],
        "3": ["pinned"],
        "4": [],
      },
      displayProbabilities: { "1": 0.1, "2": 0.1, "3": 0.3, "4": 0.5 },
    });
    await flush();
    const receipt = receipts[0];
    assert.strictEqual(receipt.kind, "presentation");
    if (receipt.kind !== "presentation")
      throw new Error("Expected presentation");
    assert.deepStrictEqual(receipt.displayProbabilities, { "4": 0.5 });
    assert.deepStrictEqual(receipt.orderedTabIds, [1, 2, 3, 4]);
  });

  it("starts once immediately and buffers real facts until binding without delaying selection", async () => {
    let release!: (value: ITraceBinding) => void;
    begin = (attempt) => {
      attempts.push({ ...attempt });
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const local = trace();
    local.begin("opening", "shortcut");
    local.begin("opening", "shortcut");
    assert.strictEqual(attempts.length, 1);
    local.presentation(presentation());
    local.count("keyboardSteps");
    const selection = local.selection(2, "space", 1);
    assert(selection);
    assert.strictEqual(selection.token, null);
    assert.strictEqual(selection.confirmationMethod, "space");
    local.end("cancelled", "unknown");
    assert.strictEqual(receipts.length, 0);
    release(binding("opening"));
    await flush();
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.kind),
      ["presentation", "selection"]
    );
    assert.strictEqual(receipts[1].eventId, selection.eventId);
    assert.deepStrictEqual(receipts[1].token, {
      dataEpoch: "epoch",
      collectionRevision: 3,
    });
    assert.strictEqual(local.probe().isOpen, false);
  });

  it("keeps the original first-lock time when it happens before the first DOM receipt", async () => {
    const local = trace();
    local.begin("opening", "pinch");
    clock = 12;
    local.lock("pointer");
    local.lock("keyboard");
    clock = 20;
    local.presentation(presentation());
    await flush();
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.kind),
      ["presentation", "lock"]
    );
    const lock = receipts[1];
    assert.strictEqual(lock.kind, "lock");
    if (lock.kind !== "lock") throw new Error("Expected lock");
    assert.strictEqual(lock.reason, "pointer");
    assert.strictEqual(lock.occurredAt, 1012);
    assert.strictEqual(lock.elapsedMs, 2);
    assert(lock.producerSeq < receipts[0].producerSeq);
  });

  it("retries the same immutable attempt and fact IDs without replaying browser actions", async () => {
    let starts = 0;
    begin = async (attempt) => {
      attempts.push({ ...attempt });
      if (++starts === 1) throw new Error("Lost attempt acknowledgement");
      return binding(attempt.decisionId);
    };
    let writes = 0;
    record = async (receipt) => {
      receipts.push(structuredClone(receipt));
      if (++writes === 1) throw new Error("Lost fact acknowledgement");
      return true;
    };
    const local = trace();
    local.begin("opening", "shortcut");
    local.selection(2, "click", null);
    await flush();
    assert.deepStrictEqual(attempts[0], attempts[1]);
    assert.deepStrictEqual(receipts[0], receipts[1]);
    assert.strictEqual(receipts.length, 2);
    assert.strictEqual(local.selection(1, "enter", 0), undefined);
  });

  it("bounds snapshots and revisions and does not claim an unrecorded display at confirmation", async () => {
    const local = trace();
    local.begin("opening", "shortcut");
    const snapshot = presentation(
      Array.from({ length: 201 }, (_, index) => index + 1)
    );
    local.presentation(snapshot);
    snapshot.orderedTabIds[0] = 999;
    snapshot.displayProbabilities["1"] = 0;
    for (let revision = 1; revision <= 128; revision++)
      local.presentation(presentation());
    const selection = local.selection(2, "enter", 1);
    assert.strictEqual(selection?.displayRevision, null);
    assert.strictEqual(selection?.displayedIndex, null);
    await flush();
    const first = receipts[0];
    assert.strictEqual(first.kind, "presentation");
    if (first.kind !== "presentation") throw new Error("Expected presentation");
    assert.strictEqual(first.orderedTabIds.length, 200);
    assert.strictEqual(first.orderedTabIds[0], 1);
    assert.strictEqual(first.displayProbabilities["1"], 0.75);
    assert.strictEqual(first.renderedCount, 201);
    assert.strictEqual(first.listTruncated, true);
    assert.strictEqual(
      receipts.filter((receipt) => receipt.kind === "presentation").length,
      128
    );
  });

  it("targets late ranking facts at a closed owner without changing a newer opening", async () => {
    const local = trace();
    local.begin("old", "shortcut");
    local.end("cancelled", "escape");
    local.begin("new", "pinch");
    local.rejectedRanking(presentation().rankingTrace, "closed", "old");
    await flush();
    const rejected = receipts.find(
      (receipt) => receipt.kind === "ranking_not_applied"
    );
    assert.strictEqual(rejected?.decisionId, "old");
    assert.strictEqual(local.probe().decisionId, "new");
    assert.strictEqual(local.probe().isOpen, true);
    assert.strictEqual(
      receipts.filter((receipt) => receipt.kind === "ended").length,
      1
    );
  });

  it("returns selection metadata before sending its retryable receipt", async () => {
    const local = trace();
    local.begin("opening", "shortcut");
    await flush();
    const selection = local.selection(2, "click", null);
    assert(selection);
    assert.strictEqual(receipts.length, 0);
    // The controller sends its one functional action synchronously here.
    const actionId = selection.actionId;
    await flush();
    assert.strictEqual(receipts[0].kind, "selection");
    assert.strictEqual(receipts[0].eventId, selection.eventId);
    if (receipts[0].kind === "selection")
      assert.strictEqual(receipts[0].actionId, actionId);
  });

  it("keeps grouping nonterminal and contains denied or failed telemetry", async () => {
    begin = async () => null;
    const disabled = trace();
    disabled.begin("disabled", "shortcut");
    disabled.action("grouping", true);
    await flush();
    assert.strictEqual(receipts.length, 0);
    assert.strictEqual(disabled.probe().isOpen, true);
    begin = async () => {
      throw new Error("Context replaced");
    };
    const failed = trace();
    assert.doesNotThrow(() => failed.begin("failed", "shortcut"));
    assert.doesNotThrow(() => failed.end("interrupted", "pagehide"));
    await flush();
    assert.strictEqual(receipts.length, 0);
  });
});
