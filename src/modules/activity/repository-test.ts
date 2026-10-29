import assert from "assert";
import { webcrypto } from "crypto";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { ActivityRepository } from "./repository";
import { readProducerState } from "./repository-test-helpers";
import { ACTIVITY_DATABASE_VERSION, ActivityStorageError } from "./database";
import type {
  IActivityControl,
  IBehaviorEvent,
  IDecisionRecord,
  IDiagnosticLog,
  IInferenceRecord,
  IPresentationRecord,
} from "./contracts";

const NOW = 1_000_000_000_000;
let sequence = 0;
const versions = {
  extensionVersion: "20261022.2",
  featureVersion: "1",
  policyVersion: "1",
  questionVersion: "1",
  identityVersion: "1",
};

describe("Activity IndexedDB foundation", () => {
  const repositories: ActivityRepository[] = [];
  const databaseNames = new WeakMap<ActivityRepository, string>();
  let descriptor: PropertyDescriptor | undefined;
  let repository: ActivityRepository;
  let control: IActivityControl;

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
  afterEach(() => {
    repositories.splice(0).forEach((repo) => repo.close());
  });
  function create(
    options: ConstructorParameters<typeof ActivityRepository>[0] = {}
  ) {
    const name = options.name || `activity-test-${sequence++}`;
    const repo = new ActivityRepository({
      name,
      now: () => NOW,
      ...options,
    });
    databaseNames.set(repo, name);
    repositories.push(repo);
    return repo;
  }
  beforeEach(async () => {
    repository = create();
    await repository.initialize();
    control = await repository.setCollectionEnabled(true);
  });

  function base() {
    return {
      recordVersion: 1 as const,
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      createdAt: NOW,
    };
  }
  function event(seq: number, id = `event-${seq}`): IBehaviorEvent {
    return {
      ...base(),
      eventId: id,
      kind: "activated",
      runtimeSessionId: "session",
      workerRunId: "worker",
      producerId: "producer",
      producerSeq: seq,
      occurredAt: NOW,
      receivedAt: NOW,
      timeQuality: "estimated",
      tabKey: "tab",
      pageKey: null,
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
    };
  }
  function decision(id: string, inferenceIds: string[] = []): IDecisionRecord {
    return {
      ...base(),
      decisionId: id,
      runtimeSessionId: "session",
      ownerTabKey: "tab",
      ownerDocumentId: "document",
      trigger: "shortcut",
      attemptedAt: NOW,
      firstRenderedAt: null,
      endedAt: null,
      state: "attempted",
      scope: { allWindows: true, windowId: null },
      currentTabKey: "tab",
      previousTabKey: null,
      pinnedTabKeys: [],
      contextSnapshot: {
        current: null,
        localTime: { hour: 1, weekday: 1 },
        recentVisits: [],
        mruTabKeys: ["tab"],
      },
      candidates: [],
      candidateCount: 0,
      snapshotTruncated: false,
      asOfObservationSeq: 0,
      versions,
      inferenceLinks: inferenceIds.map((inferenceId) => ({
        inferenceId,
        status: "delivered",
        cacheAgeMs: 0,
        displayRevision: null,
        reason: null,
      })),
      inferenceIds,
      finalDisplayRevision: null,
      completeness: "partial",
      missingReasons: ["presentation"],
    };
  }
  function prediction(id: string): IInferenceRecord {
    return {
      ...base(),
      inferenceId: id,
      source: "remote",
      trigger: "popup_miss",
      provider: "jev",
      requestedModel: "jev-latest",
      resolvedModel: null,
      providerRequestId: null,
      configRevision: 1,
      contextKey: "all:1",
      signature: "safe-context",
      versions,
      startedAt: NOW,
      finishedAt: null,
      elapsedMs: null,
      stateSnapshot: {
        current: { title: "Example", domain: "example.com" },
        localTime: { hour: 1, weekday: 1 },
        recentVisits: [],
        candidates: [],
      },
      criteriaSnapshot: { choices: {}, tabKeys: {} },
      status: "pending",
      errorCode: null,
      httpStatus: null,
      rawProbabilities: null,
      acceptedProbabilities: null,
      probabilityTransform: "none",
      confidence: null,
      inputTokens: null,
      providerLatencyMs: null,
    };
  }
  function presentation(id: string, inferenceId: string): IPresentationRecord {
    return {
      ...base(),
      decisionId: id,
      displayRevision: 0,
      reason: "initial",
      renderedAt: NOW,
      receivedAt: NOW,
      elapsedMs: 0,
      orderedTabKeys: ["tab"],
      selectedTabKey: "tab",
      selectedIndex: 0,
      protectedReasonsByTab: {},
      inferenceId,
      rankingSource: "remote",
      cacheAgeMs: 0,
      displayProbabilities: {},
      lockedAt: null,
      lockReason: null,
      renderedCount: 1,
      listTruncated: false,
      visibilityScope: "rendered_list",
    };
  }

  it("preserves control, committed records and a private nonextractable key across connections", async () => {
    const name = `reopen-${sequence++}`;
    const first = create({ name });
    const initial = await first.initialize();
    assert.strictEqual(initial.collectionEnabled, false);
    const enabled = await first.setCollectionEnabled(true);
    const identity = await first.getIdentity();
    assert.strictEqual(identity.key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey("raw", identity.key));
    await first.write(enabled, {
      events: [
        {
          ...event(0),
          dataEpoch: enabled.dataEpoch,
          collectionRevision: enabled.collectionRevision,
        },
      ],
    });
    first.close();
    const next = create({ name });
    assert.deepStrictEqual(await next.initialize(), {
      ...enabled,
      observationSeq: 1,
    });
    assert.strictEqual((await next.get("events", "event-0"))?.producerSeq, 0);
    assert.strictEqual(
      (await next.getIdentity()).dataEpoch,
      identity.dataEpoch
    );
    const db = await openDB(name);
    assert.deepStrictEqual(
      [...db.objectStoreNames],
      [
        "decisions",
        "events",
        "historySummaries",
        "historyVisits",
        "logs",
        "meta",
        "outcomes",
        "pages",
        "predictions",
        "presentations",
      ]
    );
    assert.strictEqual(
      db.transaction("events").store.index("producer").unique,
      true
    );
    assert.strictEqual(
      db.transaction("decisions").store.index("inferenceIds").multiEntry,
      true
    );
    db.close();
  });

  it("deduplicates retries, accepts late producer sequences and rolls back conflicts atomically", async () => {
    await repository.write(control, { events: [event(2)] });
    assert.deepStrictEqual(
      (
        await readProducerState(
          databaseNames.get(repository)!,
          "session",
          "producer"
        )
      )?.missingRanges,
      [[0, 1]]
    );
    await repository.write(control, { events: [event(0), event(1)] });
    const state = await readProducerState(
      databaseNames.get(repository)!,
      "session",
      "producer"
    );
    assert.strictEqual(state?.contiguousSeq, 2);
    assert.deepStrictEqual(state?.missingRanges, []);
    const retry = await repository.write(control, { events: [event(2)] });
    assert.strictEqual(retry.duplicates, 1);
    assert.strictEqual(retry.observationSeq, 3);
    await assert.rejects(
      repository.write(control, { events: [event(3), event(1, "collision")] }),
      (error: unknown) =>
        error instanceof ActivityStorageError && error.code === "conflict"
    );
    assert.strictEqual(await repository.get("events", "event-3"), undefined);
    assert.strictEqual((await repository.getControl()).observationSeq, 3);
  });

  it("rotates epoch and identity atomically, rejects old rounds and snapshots token before awaiting", async () => {
    await repository.write(control, { events: [event(0)] });
    const paused = await repository.setCollectionEnabled(false);
    assert.strictEqual(
      (await repository.write(paused, { events: [event(1)] })).status,
      "disabled"
    );
    const enabled = await repository.setCollectionEnabled(true);
    const token = { ...control };
    const stale = repository.write(token, { events: [event(1)] });
    Object.assign(token, enabled);
    assert.strictEqual((await stale).status, "stale");
    const before = await repository.getIdentity();
    const clear = await repository.clearLearningData();
    assert.notStrictEqual(clear.dataEpoch, control.dataEpoch);
    assert.strictEqual(clear.collectionEnabled, true);
    assert.strictEqual(
      (await repository.getIdentity()).dataEpoch,
      clear.dataEpoch
    );
    assert.notStrictEqual((await repository.getIdentity()).key, before.key);
    assert.strictEqual(await repository.get("events", "event-0"), undefined);
    assert.strictEqual(
      (await repository.write(enabled, { events: [event(4)] })).status,
      "stale"
    );
  });

  it("keeps frozen snapshots and terminal facts immutable; recovery only reads", async () => {
    await repository.write(control, {
      decisions: [decision("decision")],
      predictions: [prediction("inference")],
    });
    const changed = decision("decision");
    changed.contextSnapshot.mruTabKeys = ["changed"];
    await repository.write(control, { decisions: [changed] });
    assert.deepStrictEqual(
      (await repository.get("decisions", "decision"))?.contextSnapshot
        .mruTabKeys,
      ["tab"]
    );
    const patch = { state: "open" as const, missingReasons: ["unconfirmed"] };
    const update = repository.updateDecision(control, "decision", patch);
    patch.missingReasons.push("mutated");
    await update;
    assert.deepStrictEqual(
      (await repository.get("decisions", "decision"))?.missingReasons,
      ["unconfirmed"]
    );
    const pending = await repository.getPendingPage({ limit: Number.NaN });
    assert.strictEqual(pending.decisions[0].state, "open");
    assert.strictEqual(pending.predictions[0].status, "pending");
    await repository.updateDecision(control, "decision", {
      state: "ended",
      endedAt: NOW,
    });
    await assert.rejects(
      repository.updateDecision(control, "decision", { state: "interrupted" }),
      (error: unknown) =>
        error instanceof ActivityStorageError && error.code === "conflict"
    );
    await assert.rejects(
      repository.updateDecision(control, "decision", { endedAt: NOW + 1 })
    );
  });

  it("retains a shared inference until all owning decision families are evicted", async () => {
    const name = `shared-${sequence++}`;
    repository = create({
      name,
      limits: { maxPredictions: 0, cleanupBatchSize: 1 },
    });
    control = await repository.setCollectionEnabled(true);
    await repository.write(control, {
      decisions: [decision("first", ["shared"]), decision("second")],
      predictions: [prediction("shared")],
      presentations: [presentation("second", "shared")],
    });
    // First pass evicts only the first owner. The presentation owner still protects it.
    assert.strictEqual(await repository.get("decisions", "first"), undefined);
    assert(await repository.get("predictions", "shared"));
    await repository.runMaintenance();
    assert.strictEqual(await repository.get("decisions", "second"), undefined);
    assert.strictEqual(
      await repository.get("presentations", ["second", 0]),
      undefined
    );
    assert(await repository.get("predictions", "shared"));
    await repository.runMaintenance();
    assert.strictEqual(
      await repository.get("predictions", "shared"),
      undefined
    );
  });

  it("bounds LRU pages and events and reports byte pressure without growing open decisions", async () => {
    repository = create({
      limits: { maxPages: 1, maxEvents: 1, maxBytes: 2600 },
    });
    control = await repository.setCollectionEnabled(true);
    await repository.write(control, {
      pages: [
        {
          ...base(),
          pageKey: "one",
          identityVersion: "1",
          title: "One",
          domain: "example.com",
          firstSeenAt: NOW - 1,
          lastSeenAt: NOW - 1,
        },
        {
          ...base(),
          pageKey: "two",
          identityVersion: "1",
          title: "Two",
          domain: "example.com",
          firstSeenAt: NOW,
          lastSeenAt: NOW,
        },
      ],
    });
    assert.strictEqual(await repository.get("pages", "one"), undefined);
    assert(await repository.get("pages", "two"));
    await repository.write(control, { events: [event(0), event(1)] });
    assert.strictEqual(await repository.get("events", "event-0"), undefined);
    // Separate DB isolates capacity from the count cleanup case above.
    repository = create({ limits: { maxBytes: 1500 } });
    control = await repository.setCollectionEnabled(true);
    await repository.write(control, { decisions: [decision("open-one")] });
    await assert.rejects(
      repository.write(control, { decisions: [decision("open-two")] }),
      (error: unknown) =>
        error instanceof ActivityStorageError && error.code === "capacity"
    );
    assert.strictEqual(
      await repository.get("decisions", "open-two"),
      undefined
    );
    assert(await repository.get("decisions", "open-one"));
    const stats = await repository.runMaintenance();
    assert(stats.logicalBytes <= 1500);
    assert.strictEqual(stats.decisions, 1);
    assert.strictEqual(stats.earliestDecisionAt, NOW);
    assert(stats.averageDecisionBytes);
    assert(stats.p95DecisionBytes);
  });

  it("rejects hidden payloads, oversized records and arbitrary log detail values", async () => {
    const unsafe = decision("unsafe");
    Object.assign(unsafe.scope, { payload: { body: "private" } });
    await assert.rejects(repository.write(control, { decisions: [unsafe] }));
    const overlong = decision("overlong");
    overlong.missingReasons = ["x".repeat(128_001)];
    await assert.rejects(repository.write(control, { decisions: [overlong] }));
    assert.strictEqual(await repository.get("decisions", "unsafe"), undefined);
    const unsafeLog = {
      ...base(),
      logId: "unsafe-log",
      level: "error",
      component: "activity",
      event: "storage",
      occurredAt: NOW,
      receivedAt: NOW,
      runtimeSessionId: "session",
      workerRunId: "worker",
      decisionId: null,
      inferenceId: null,
      displayRevision: null,
      actionId: null,
      code: "write_failed",
      safeDetails: { elapsedMs: { private: "data" } },
      repeatCount: 1,
      lastOccurredAt: NOW,
    };
    await assert.rejects(
      repository.write(control, {
        logs: [unsafeLog as unknown as IDiagnosticLog],
      })
    );
  });

  it("coalesces repeated diagnostics without counting retried IDs twice", async () => {
    const log: IDiagnosticLog = {
      ...base(),
      logId: "first",
      level: "error",
      component: "activity",
      event: "storage",
      occurredAt: NOW,
      receivedAt: NOW,
      runtimeSessionId: "session",
      workerRunId: "worker",
      decisionId: null,
      inferenceId: null,
      displayRevision: null,
      actionId: null,
      code: "write_failed",
      safeDetails: { elapsedMs: 1 },
      repeatCount: 1,
      lastOccurredAt: NOW,
    };
    await repository.write(control, {
      logs: [log, { ...log, logId: "repeat", occurredAt: NOW + 1 }],
    });
    await repository.write(control, {
      logs: [{ ...log, logId: "repeat", occurredAt: NOW + 1 }],
    });
    assert.strictEqual((await repository.get("logs", "first"))?.repeatCount, 2);
    assert.strictEqual(await repository.get("logs", "repeat"), undefined);
    await repository.write(control, {
      logs: [{ ...log, logId: "different-worker", workerRunId: "next-worker" }],
    });
    assert(await repository.get("logs", "different-worker"));
  });

  it("reports a committed batch separately from a failed cleanup", async () => {
    const maintain = repository.runMaintenance.bind(repository);
    repository.runMaintenance = async () => {
      throw new ActivityStorageError("unavailable");
    };
    const result = await repository.write(control, { events: [event(0)] });
    assert.strictEqual(result.status, "written");
    assert.strictEqual(result.maintenanceError, "unavailable");
    assert(await repository.get("events", "event-0"));
    assert.strictEqual(repository.getMaintenanceError(), "unavailable");
    repository.runMaintenance = maintain;
    await repository.runMaintenance();
    assert.strictEqual(repository.getMaintenanceError(), null);
  });

  it("rolls back initialization and clear when an identity put throws synchronously", async () => {
    await repository.write(control, { events: [event(0)] });
    const name = `failed-initialization-${sequence++}`;
    const realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown
    ) {
      if ((value as { key?: string }).key === "identity")
        throw new DOMException("Injected clone failure", "DataCloneError");
      return Reflect.apply(realPut, this, arguments);
    };
    try {
      await assert.rejects(repository.clearLearningData());
      assert.strictEqual(
        (await repository.getControl()).dataEpoch,
        control.dataEpoch
      );
      assert(await repository.get("events", "event-0"));
      await assert.rejects(create({ name }).initialize());
    } finally {
      IDBObjectStore.prototype.put = realPut;
    }
    const raw = await openDB(name);
    assert.strictEqual(await raw.get("meta", "control"), undefined);
    assert.strictEqual(await raw.get("meta", "identity"), undefined);
    raw.close();
    await assert.rejects(
      repository.get("meta" as never, "identity" as never),
      (error: unknown) =>
        error instanceof ActivityStorageError && error.code === "invalid_record"
    );
  });

  it("closes on a newer database version and refuses incompatible reopen without deleting data", async () => {
    const name = `version-${sequence++}`;
    const repo = create({ name });
    const initial = await repo.initialize();
    const upgraded = await openDB(name, ACTIVITY_DATABASE_VERSION + 1);
    await assert.rejects(
      repo.getControl(),
      (error: unknown) =>
        error instanceof ActivityStorageError &&
        error.code === "version_changed"
    );
    assert.strictEqual(
      (await upgraded.get("meta", "control")).dataEpoch,
      initial.dataEpoch
    );
    upgraded.close();
    const incompatible = create({ name });
    await assert.rejects(
      incompatible.initialize(),
      (error: unknown) =>
        error instanceof ActivityStorageError && error.code === "unavailable"
    );
  });

  it("commits UI receipt deduplication and sequence gaps with its records", async () => {
    const receipt = (seq: number) => ({
      eventId: `receipt-${seq}`,
      runtimeSessionId: "session",
      producerId: "ui-producer",
      producerSeq: seq,
      decisionId: "receipt-owner",
      receivedAt: NOW,
    });
    await repository.write(
      control,
      { decisions: [decision("receipt-owner")] },
      receipt(2)
    );
    assert.deepStrictEqual(
      (
        await readProducerState(
          databaseNames.get(repository)!,
          "session",
          "ui-producer"
        )
      )?.missingRanges,
      [[0, 1]]
    );
    await repository.write(
      control,
      { decisions: [decision("receipt-owner")] },
      receipt(0)
    );
    await repository.write(
      control,
      { decisions: [decision("receipt-owner")] },
      receipt(1)
    );
    assert.strictEqual(
      (
        await readProducerState(
          databaseNames.get(repository)!,
          "session",
          "ui-producer"
        )
      )?.contiguousSeq,
      2
    );
    assert.strictEqual(
      (
        await repository.write(
          control,
          { decisions: [decision("receipt-owner")] },
          receipt(2)
        )
      ).receiptDuplicate,
      true
    );
    await assert.rejects(
      repository.write(
        control,
        { presentations: [presentation("unknown-owner", "inference")] },
        receipt(3)
      )
    );
    assert.strictEqual(
      (
        await readProducerState(
          databaseNames.get(repository)!,
          "session",
          "ui-producer"
        )
      )?.highestSeq,
      2
    );
  });

  it("freezes context once and paginates pending records without rescanning terminal heads", async () => {
    const records = Array.from({ length: 6 }, (_, index) => ({
      ...decision(`page-${index}`),
      state: index % 2 ? ("ended" as const) : ("attempted" as const),
    }));
    records[0].missingReasons = ["context_pending", "presentation"];
    await repository.write(control, { decisions: records });
    const source = decision("page-0");
    const {
      scope,
      currentTabKey,
      previousTabKey,
      pinnedTabKeys,
      contextSnapshot,
      candidates,
      candidateCount,
      snapshotTruncated,
      asOfObservationSeq,
      versions,
      inferenceLinks,
      completeness,
      missingReasons,
    } = source;
    const patch = {
      scope,
      currentTabKey,
      previousTabKey,
      pinnedTabKeys,
      contextSnapshot,
      candidates,
      candidateCount,
      snapshotTruncated,
      asOfObservationSeq,
      versions,
      inferenceLinks,
      completeness,
      missingReasons,
    };
    assert.strictEqual(
      await repository.freezeDecisionContext(control, "page-0", patch),
      true
    );
    await assert.rejects(
      repository.freezeDecisionContext(control, "page-0", patch)
    );
    const found: string[] = [];
    let after: string | undefined;
    do {
      const page = await repository.getPendingPage({
        decisionAfter: after,
        limit: 2,
      });
      found.push(...page.decisions.map((entry) => entry.decisionId));
      after = page.nextDecision || undefined;
    } while (after);
    assert.deepStrictEqual(found, ["page-0", "page-2", "page-4"]);
  });

  it("does not discard an unknown late UI receipt after its gap ledger was truncated", async () => {
    const name = `receipt-truncated-${sequence++}`;
    const repo = create({ name });
    await repo.initialize();
    control = await repo.setCollectionEnabled(true);
    const receipt = {
      eventId: "first-receipt",
      runtimeSessionId: "session",
      producerId: "ui-producer",
      producerSeq: 0,
      decisionId: "receipt-owner",
      receivedAt: NOW,
    };
    await repo.write(
      control,
      { decisions: [decision("receipt-owner")] },
      receipt
    );
    const raw = await openDB(name);
    const state = await raw.get("meta", "producer:session:ui-producer");
    await raw.put("meta", {
      ...state,
      highestSeq: 100,
      contiguousSeq: 0,
      missingRanges: [[1, 2]],
      gapsTruncated: true,
    });
    raw.close();
    const result = await repo.write(
      control,
      { decisions: [decision("receipt-owner")] },
      { ...receipt, eventId: "late-receipt", producerSeq: 50 }
    );
    assert.notStrictEqual(result.receiptDuplicate, true);
    assert(
      (
        await readProducerState(name, "session", "ui-producer")
      )?.receiptIds?.some((item) => item.seq === 50)
    );
  });

  it("interrupts admitted work while paused without replacing a confirmed selection", async () => {
    const selected = decision("selected");
    selected.state = "ended";
    selected.endedAt = NOW;
    await repository.write(control, {
      decisions: [decision("pending"), selected],
      predictions: [prediction("pending-inference")],
      outcomes: [
        {
          ...base(),
          decisionId: "selected",
          actionId: "action",
          kind: "selection",
          reason: "confirm",
          requestedTabKey: "target",
          requestedPageKey: null,
          confirmationMethod: "space",
          displayRevision: 0,
          displayedIndex: 1,
          baselineIndex: 2,
          requestedAt: NOW,
          elapsedMs: 10,
          activationStatus: "pending",
          activatedTabKey: null,
          activatedAt: null,
          failureCode: null,
          keyboardSteps: 1,
          pointerSelections: 0,
          scrollEvents: 0,
          trainingEligibility: "pending",
          exclusionReasons: [],
          endedAt: NOW,
          updatedAt: NOW,
        },
      ],
    });
    const paused = await repository.setCollectionEnabled(false);
    assert.strictEqual(
      await repository.completeInference(paused, "pending-inference", {
        status: "succeeded",
      }),
      false
    );
    assert.strictEqual(
      await repository.interruptPending(paused, {
        decisionIds: ["pending", "selected"],
        inferenceIds: ["pending-inference"],
        reason: "paused",
      }),
      true
    );
    assert.strictEqual(
      (await repository.get("decisions", "pending"))?.state,
      "interrupted"
    );
    assert.strictEqual(
      (await repository.get("predictions", "pending-inference"))?.status,
      "interrupted"
    );
    assert.strictEqual(
      (await repository.get("outcomes", "selected"))?.kind,
      "selection"
    );
    assert.strictEqual(
      (await repository.get("outcomes", "selected"))?.activationStatus,
      "unknown"
    );
    assert.strictEqual(
      (await repository.write(paused, { events: [event(0)] })).status,
      "disabled"
    );
    assert.strictEqual(
      await repository.interruptPending(control, {
        decisionIds: ["pending"],
        reason: "paused",
      }),
      false
    );
  });
});
