import assert from "assert";
import { webcrypto } from "crypto";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { ActivityRepository } from "./repository";
import {
  ACTIVITY_DATABASE_VERSION,
  ActivityStorageError,
  logicalBytes,
} from "./database";
import type {
  IActivityControl,
  IDecisionRecord,
  IDiagnosticLog,
  IInferenceRecord,
  IPresentationRecord,
} from "./contracts";
import type { IDiagnosticListRequest } from "./diagnostics/contracts";

const NOW = 1_000_000_000_000;
const versions = {
  extensionVersion: "1",
  featureVersion: "1",
  policyVersion: "1",
  questionVersion: "1",
  identityVersion: "1",
};
let sequence = 0;

describe("bounded activity diagnostics repository", () => {
  let repository: ActivityRepository;
  let control: IActivityControl;
  let name: string;
  let descriptor: PropertyDescriptor | undefined;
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
    name = `diagnostics-${sequence++}`;
    repository = new ActivityRepository({ name, now: () => NOW });
    control = await repository.setCollectionEnabled(true);
  });
  afterEach(() => repository.close());
  const invalid = (error: unknown) =>
    error instanceof ActivityStorageError && error.code === "invalid_record";
  const conflict = (error: unknown) =>
    error instanceof ActivityStorageError && error.code === "conflict";
  function base() {
    return {
      recordVersion: 1 as const,
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      createdAt: NOW,
    };
  }
  function decision(
    id: string,
    attemptedAt = NOW,
    inferenceIds: string[] = []
  ): IDecisionRecord {
    return {
      ...base(),
      decisionId: id,
      runtimeSessionId: "session",
      ownerTabKey: "tab",
      ownerDocumentId: "document",
      trigger: "shortcut",
      attemptedAt,
      firstRenderedAt: null,
      endedAt: null,
      state: "attempted",
      scope: { allWindows: true, windowId: null },
      currentTabKey: "tab",
      previousTabKey: null,
      pinnedTabKeys: [],
      contextSnapshot: {
        current: { pageKey: "page", title: "Page", domain: "example.com" },
        recentVisits: [],
        localTime: { hour: 1, weekday: 1 },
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
        cacheAgeMs: null,
        displayRevision: null,
        reason: null,
      })),
      inferenceIds,
      finalDisplayRevision: null,
      completeness: "partial",
      missingReasons: ["context_pending"],
    };
  }
  function prediction(
    id: string,
    errorCode: string | null = null
  ): IInferenceRecord {
    return {
      ...base(),
      inferenceId: id,
      source: "remote",
      trigger: "popup_miss",
      provider: "provider",
      requestedModel: "model",
      resolvedModel: null,
      providerRequestId: null,
      configRevision: 1,
      contextKey: "context",
      signature: "signature",
      versions,
      startedAt: NOW,
      finishedAt: null,
      elapsedMs: null,
      stateSnapshot: {
        current: { title: "Page", domain: "example.com" },
        localTime: { hour: 1, weekday: 1 },
        recentVisits: [],
        candidates: [],
      },
      criteriaSnapshot: { choices: {}, tabKeys: {} },
      status: errorCode ? "failed" : "pending",
      errorCode,
      httpStatus: null,
      rawProbabilities: null,
      acceptedProbabilities: null,
      probabilityTransform: "none",
      confidence: null,
      inputTokens: null,
      providerLatencyMs: null,
    };
  }
  function presentation(
    id: string,
    revision: number,
    inferenceId: string | null = null
  ): IPresentationRecord {
    return {
      ...base(),
      decisionId: id,
      displayRevision: revision,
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
      cacheAgeMs: null,
      displayProbabilities: {},
      lockedAt: null,
      lockReason: null,
      renderedCount: 1,
      listTruncated: false,
      visibilityScope: "rendered_list",
    };
  }
  function log(
    id: string,
    decisionId: string | null,
    inferenceId: string | null,
    code = "request_failed"
  ): IDiagnosticLog {
    return {
      ...base(),
      logId: id,
      level: "error",
      component: "ranking",
      event: "prediction",
      occurredAt: NOW,
      receivedAt: NOW,
      runtimeSessionId: "session",
      workerRunId: "worker",
      decisionId,
      inferenceId,
      displayRevision: null,
      actionId: null,
      code,
      safeDetails: {},
      repeatCount: 1,
      lastOccurredAt: NOW,
    };
  }
  async function rawRecords(store: string, records: object[]) {
    const raw = await openDB(name);
    const tx = raw.transaction(store, "readwrite");
    for (const record of records)
      await tx.store.put({ ...record, __bytes: 10 });
    await tx.done;
    raw.close();
  }

  it("paginates tied timestamps by descending primary key without repeats", async () => {
    await repository.write(control, {
      decisions: [
        decision("a"),
        decision("b"),
        decision("c"),
        decision("earlier", NOW - 1),
      ],
    });
    const first = await repository.queryDiagnostics({ query: {}, limit: 2 });
    assert.deepStrictEqual(
      first.items.map((item) => item.decisionId),
      ["c", "b"]
    );
    assert.deepStrictEqual(first.nextCursor, {
      attemptedAt: NOW,
      decisionId: "b",
    });
    const second = await repository.queryDiagnostics({
      query: {},
      limit: 2,
      cursor: first.nextCursor!,
    });
    assert.deepStrictEqual(
      second.items.map((item) => item.decisionId),
      ["a", "earlier"]
    );
    assert.strictEqual(second.nextCursor, null);
    assert.strictEqual(first.items[0].title, "Page");
    assert.deepStrictEqual(
      (
        await repository.queryDiagnostics({ query: { from: NOW, to: NOW } })
      ).items.map((item) => item.decisionId),
      ["c", "b", "a"]
    );
  });

  it("caps scans at 200 and advances an empty sparse-filter page", async () => {
    await rawRecords(
      "decisions",
      Array.from({ length: 205 }, (_, index) =>
        decision(`d-${String(index).padStart(3, "0")}`, NOW + index)
      )
    );
    const first = await repository.queryDiagnostics({
      query: { code: "missing_code" },
    });
    assert.strictEqual(first.scanned, 200);
    assert.deepStrictEqual(first.items, []);
    assert.deepStrictEqual(first.nextCursor, {
      attemptedAt: NOW + 5,
      decisionId: "d-005",
    });
    const second = await repository.queryDiagnostics({
      query: { code: "missing_code" },
      cursor: first.nextCursor!,
    });
    assert.strictEqual(second.scanned, 5);
    assert.strictEqual(second.nextCursor, null);
    const defaultPage = await repository.queryDiagnostics({ query: {} });
    assert.strictEqual(defaultPage.items.length, 30);
    assert.strictEqual(
      (await repository.queryDiagnostics({ query: {}, limit: 50 })).items
        .length,
      50
    );
  });

  it("finds inference and code through links, presentations, and indexed related logs", async () => {
    await repository.write(control, {
      decisions: [
        decision("linked", NOW, ["i-link"]),
        decision("rendered"),
        decision("logged"),
        decision("other"),
      ],
      predictions: [
        prediction("i-link", "provider_failed"),
        prediction("i-render"),
      ],
      presentations: [presentation("rendered", 0, "i-render")],
    });
    await rawRecords("logs", [
      log("direct", "logged", null),
      log("via-inference", null, "i-render", "render_failed"),
    ]);
    for (const [query, expected] of [
      [{ inferenceId: "i-link" }, ["linked"]],
      [{ inferenceId: "i-render" }, ["rendered"]],
      [{ code: "provider_failed" }, ["linked"]],
      [{ code: "request_failed" }, ["logged"]],
      [{ code: "render_failed" }, ["rendered"]],
      [{ decisionId: "linked", inferenceId: "i-render" }, []],
    ] as [IDiagnosticListRequest["query"], string[]][]) {
      assert.deepStrictEqual(
        (await repository.queryDiagnostics({ query })).items.map(
          (item) => item.decisionId
        ),
        expected
      );
    }
    const detail = await repository.getDiagnosticDetail(
      "rendered",
      control.dataEpoch
    );
    assert.deepStrictEqual(
      detail?.predictions.map((item) => item.inferenceId),
      ["i-render"]
    );
    assert.deepStrictEqual(
      detail?.logs.map((item) => item.logId),
      ["via-inference"]
    );
  });

  it("returns missing-reference and truncation evidence, without stored secrets or internal sizes", async () => {
    const record = decision("detail", NOW, ["expired"]);
    record.finalDisplayRevision = 999;
    await rawRecords("decisions", [
      {
        ...record,
        apiKey: "secret",
        contextSnapshot: {
          ...record.contextSnapshot,
          headers: "secret",
          current: {
            ...record.contextSnapshot.current,
            authorization: "secret",
          },
        },
      },
    ]);
    await rawRecords("predictions", [
      {
        ...prediction("rendered-inference"),
        stateSnapshot: { ...prediction("x").stateSnapshot, headers: "secret" },
      },
    ]);
    await rawRecords(
      "presentations",
      Array.from({ length: 129 }, (_, index) =>
        presentation("detail", index, index === 0 ? "rendered-inference" : null)
      )
    );
    await rawRecords(
      "logs",
      Array.from({ length: 201 }, (_, index) => ({
        ...log(`l-${index}`, "detail", null),
        safeDetails: { elapsedMs: 1, authorization: "secret" },
        __mergedIds: [`private-${index}`],
      }))
    );
    const detail = (await repository.getDiagnosticDetail(
      "detail",
      control.dataEpoch
    ))!;
    assert.strictEqual(detail.presentations.length, 128);
    assert.strictEqual(detail.logs.length, 200);
    assert.strictEqual(detail.truncated, true);
    for (const marker of [
      "context_pending",
      "prediction_missing:expired",
      "outcome_missing",
      "presentation_missing:999",
      "presentations_truncated",
      "logs_truncated",
      "rendered_list_only",
    ])
      assert(detail.missing.includes(marker), marker);
    assert.deepStrictEqual(
      detail.predictions.map((item) => item.inferenceId),
      ["rendered-inference"]
    );
    const serialized = JSON.stringify(detail);
    for (const forbidden of [
      "secret",
      "__bytes",
      "__mergedIds",
      "authorization",
      "headers",
      "apiKey",
    ])
      assert(!serialized.includes(forbidden), forbidden);
  });

  it("marks targets missing from snapshot/model candidates and never infers visibility", async () => {
    await repository.write(control, {
      decisions: [decision("target")],
      presentations: [presentation("target", 0)],
    });
    await rawRecords("outcomes", [
      {
        ...base(),
        decisionId: "target",
        kind: "selection",
        requestedTabKey: "outside",
        displayRevision: 0,
        exclusionReasons: [],
      },
    ]);
    const detail = (await repository.getDiagnosticDetail(
      "target",
      control.dataEpoch
    ))!;
    assert(detail.missing.includes("target_outside_snapshot"));
    assert(detail.missing.includes("target_model_membership_unknown"));
    assert(!detail.missing.includes("target_outside_model_candidates"));
    assert(detail.missing.includes("rendered_list_only"));
  });

  it("distinguishes known model membership from exclusion and missing evidence", async () => {
    const cases = [
      {
        id: "included",
        refs: ["included", "expired"],
        included: true,
        expected: null,
      },
      {
        id: "excluded",
        refs: ["excluded"],
        included: false,
        expected: "target_outside_model_candidates",
      },
      {
        id: "unknown",
        refs: ["unknown", "expired"],
        included: false,
        expected: "target_model_membership_unknown",
      },
    ];
    for (const item of cases) {
      await repository.write(control, {
        decisions: [decision(item.id, NOW, item.refs)],
        predictions: [
          {
            ...prediction(item.id),
            criteriaSnapshot: {
              choices: { "0": "Choice" },
              tabKeys: { "0": item.included ? "target" : "other" },
            },
          },
        ],
      });
      await rawRecords("outcomes", [
        {
          ...base(),
          decisionId: item.id,
          kind: "selection",
          requestedTabKey: "target",
          exclusionReasons: [],
        },
      ]);
      const detail = (await repository.getDiagnosticDetail(
        item.id,
        control.dataEpoch
      ))!;
      const actual = detail.missing.filter(
        (marker) =>
          marker === "target_model_membership_unknown" ||
          marker === "target_outside_model_candidates"
      );
      assert.deepStrictEqual(actual, item.expected ? [item.expected] : []);
    }
  });

  it("keeps the controlled detail under 2 MiB with decision and outcome priority", async () => {
    await repository.write(control, { decisions: [decision("budget")] });
    const references = Array.from({ length: 80 }, (_, index) => `i-${index}`);
    await rawRecords(
      "predictions",
      references.map((id) => ({
        ...prediction(id),
        stateSnapshot: {
          ...prediction(id).stateSnapshot,
          recentVisits: Array.from({ length: 200 }, () => ({
            title: "t".repeat(180),
            domain: "d".repeat(180),
          })),
        },
      }))
    );
    await rawRecords(
      "presentations",
      references.map((id, index) => ({
        ...presentation("budget", index, id),
        orderedTabKeys: Array.from(
          { length: 200 },
          (_, keyIndex) => `tab-${keyIndex}-${"x".repeat(115)}`
        ),
      }))
    );
    await rawRecords(
      "logs",
      Array.from({ length: 200 }, (_, index) =>
        log(`log-${index}`, "budget", null)
      )
    );
    await rawRecords("outcomes", [
      {
        ...base(),
        decisionId: "budget",
        kind: "selection",
        requestedTabKey: "target",
        exclusionReasons: [],
      },
    ]);
    const detail = (await repository.getDiagnosticDetail(
      "budget",
      control.dataEpoch
    ))!;
    assert(logicalBytes(detail) <= 2 * 1024 * 1024);
    assert.strictEqual(detail.decision.decisionId, "budget");
    assert.strictEqual(detail.outcome?.requestedTabKey, "target");
    assert(detail.truncated);
    assert(detail.missing.includes("detail_byte_budget"));
    assert(detail.missing.includes("predictions_truncated"));
    assert(detail.missing.includes("presentations_truncated"));
    assert(
      detail.missing.some((marker) => marker.startsWith("prediction_missing:"))
    );
    assert(
      detail.missing.some((marker) =>
        marker.startsWith("presentation_missing:")
      )
    );
    assert(detail.missing.includes("target_model_membership_unknown"));
    assert(!detail.missing.includes("target_outside_model_candidates"));
  });

  it("uses presentation index keys for filtered queries without reading presentation snapshots", async () => {
    await repository.write(control, {
      decisions: [decision("keys")],
      predictions: [prediction("key-inference", "failed")],
      presentations: [presentation("keys", 0, "key-inference")],
    });
    const getAll = IDBIndex.prototype.getAll;
    const openCursor = IDBIndex.prototype.openCursor;
    IDBIndex.prototype.getAll = function (this: IDBIndex) {
      if (this.objectStore.name === "presentations")
        throw new Error("Filtered queries must use presentation keys");
      return Reflect.apply(getAll, this, arguments);
    };
    IDBIndex.prototype.openCursor = function (this: IDBIndex) {
      if (this.objectStore.name === "presentations")
        throw new Error(
          "Filtered queries must not deserialize presentation snapshots"
        );
      return Reflect.apply(openCursor, this, arguments);
    };
    try {
      for (const query of [
        { inferenceId: "key-inference" },
        { code: "failed" },
      ]) {
        assert.deepStrictEqual(
          (await repository.queryDiagnostics({ query })).items.map(
            (item) => item.decisionId
          ),
          ["keys"]
        );
      }
    } finally {
      IDBIndex.prototype.getAll = getAll;
      IDBIndex.prototype.openCursor = openCursor;
    }
  });

  it("strictly validates bounds, filters, cursors, and epoch identifiers", async () => {
    for (const request of [
      { query: {}, limit: 0 },
      { query: {}, limit: 51 },
      { query: {}, limit: 1.5 },
      { query: { from: NaN } },
      { query: { from: -1 } },
      { query: { from: 2, to: 1 } },
      { query: { to: Infinity } },
      { query: { code: "unsafe-code" } },
      { query: { decisionId: "https://bad" } },
      { query: { inferenceId: " " } },
      { query: { arbitrary: "x" } },
      { query: {}, cursor: { attemptedAt: NOW, decisionId: "" } },
      { query: {}, cursor: { attemptedAt: NOW, decisionId: "x", extra: 1 } },
      { query: { to: 1 }, cursor: { attemptedAt: 2, decisionId: "x" } },
      { query: {}, cursor: null },
    ])
      await assert.rejects(
        repository.queryDiagnostics(request as IDiagnosticListRequest),
        invalid
      );
    await assert.rejects(
      repository.getDiagnosticDetail("bad/id", control.dataEpoch),
      invalid
    );
    await assert.rejects(
      repository.getDiagnosticDetail("valid", "bad/epoch"),
      invalid
    );
    assert.strictEqual(
      await repository.getDiagnosticDetail("absent", control.dataEpoch),
      null
    );
  });

  it("rejects stale detail and stale atomic clearing while retaining current records", async () => {
    const previous = control.dataEpoch;
    control = await repository.clearLearningData(previous);
    await repository.write(control, { decisions: [decision("new")] });
    await assert.rejects(
      repository.getDiagnosticDetail("new", previous),
      conflict
    );
    await assert.rejects(repository.clearLearningData(previous), conflict);
    assert(await repository.getDiagnosticDetail("new", control.dataEpoch));
    assert.strictEqual(
      (await repository.getControl()).dataEpoch,
      control.dataEpoch
    );
  });

  it("reads status from usage without maintenance and reports approximate byte statistics", async () => {
    await repository.write(control, {
      decisions: [decision("a", NOW - 10), decision("b")],
    });
    const raw = await openDB(name);
    const usage = await raw.get("meta", "usage");
    await raw.put("meta", {
      ...usage,
      decisionBytesTotal: 300,
      decisionSizeSample: [
        { decisionId: "a", bytes: 100 },
        { decisionId: "b", bytes: 200 },
      ],
      cleanupPending: true,
    });
    raw.close();
    repository.runMaintenance = async () => {
      throw new Error("status must not run maintenance");
    };
    const status = await repository.getDiagnosticStatus();
    assert.strictEqual(status.earliestDecisionAt, NOW - 10);
    assert.strictEqual(status.averageDecisionBytes, 150);
    assert.strictEqual(status.p95DecisionBytes, 200);
    assert.strictEqual(status.usage?.cleanupPending, true);
    assert.strictEqual(status.usage?.logicalBytes, usage.logicalBytes);
    assert(!JSON.stringify(status).includes("secret"));
  });

  it("upgrades v1 by adding indexes while preserving existing stores, identity, and records", async () => {
    repository.close();
    name = `diagnostics-v1-${sequence++}`;
    const raw = await openDB(name, 1, {
      upgrade(db, _oldVersion, _newVersion, transaction) {
        db.createObjectStore("meta", { keyPath: "key" });
        for (const [store, keyPath] of Object.entries({
          events: "eventId",
          pages: "pageKey",
          decisions: "decisionId",
          predictions: "inferenceId",
          presentations: ["decisionId", "displayRevision"],
          outcomes: "decisionId",
          logs: "logId",
        }))
          db.createObjectStore(store, { keyPath });
        const decisions = transaction.objectStore("decisions");
        decisions.createIndex("attemptedAt", "attemptedAt");
      },
    });
    const key = await globalThis.crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    await raw.put("meta", control);
    await raw.put("meta", {
      key: "identity",
      dataEpoch: control.dataEpoch,
      identityVersion: "1",
      secret: key,
    });
    // Copy the normal usage shape without deriving it through maintenance.
    const freshName = `diagnostics-usage-${sequence++}`;
    const fresh = new ActivityRepository({ name: freshName, now: () => NOW });
    const status = await fresh.getDiagnosticStatus();
    fresh.close();
    await raw.put("meta", status.usage);
    await raw.put("decisions", { ...decision("preserved"), __bytes: 10 });
    raw.close();
    repository = new ActivityRepository({ name, now: () => NOW });
    assert.strictEqual(
      (await repository.initialize()).dataEpoch,
      control.dataEpoch
    );
    assert.deepStrictEqual(
      (await repository.queryDiagnostics({ query: {} })).items.map(
        (item) => item.decisionId
      ),
      ["preserved"]
    );
    const upgraded = await openDB(name);
    assert.strictEqual(upgraded.version, ACTIVITY_DATABASE_VERSION);
    assert(
      upgraded.transaction("logs").store.indexNames.contains("decisionCode")
    );
    assert(
      upgraded.transaction("logs").store.indexNames.contains("inferenceCode")
    );
    assert(
      upgraded
        .transaction("presentations")
        .store.indexNames.contains("decisionInference")
    );
    assert.strictEqual(
      (await upgraded.get("meta", "identity")).secret.extractable,
      false
    );
    assert(await upgraded.get("decisions", "preserved"));
    upgraded.close();
  });
});
