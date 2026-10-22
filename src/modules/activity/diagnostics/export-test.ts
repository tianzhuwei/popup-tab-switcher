import assert from "assert";
import { webcrypto } from "crypto";
import type { IDiagnosticDetail } from "./contracts";
import {
  createDiagnosticPackage,
  redactDiagnosticDetail,
  serializeDiagnosticLine,
} from "./export";

function fixture(): IDiagnosticDetail {
  const base = {
    recordVersion: 1 as const,
    dataEpoch: "epoch-private",
    collectionRevision: 2,
    createdAt: 100,
  };
  const versions = {
    extensionVersion: "20261022.3",
    featureVersion: "features-1",
    policyVersion: "policy-1",
    questionVersion: "next-tab-v1",
    identityVersion: "1",
  };
  const page = {
    pageKey: "page-private",
    title: "Private topic",
    domain: "private.example.com",
  };
  const modelPage = { title: page.title, domain: page.domain };
  const features = {
    domainVisits: 4.3,
    minutesSinceDomainVisit: null,
    transitionsFromCurrentDomain: 2,
    relationshipToCurrent: "child" as const,
    openerDistance: 1,
    tabVisits: 5,
    minutesSinceTabVisit: 2,
    transitionsFromCurrentTab: 3,
    transitionsToCurrentTab: 1,
  };
  return {
    dataEpoch: base.dataEpoch,
    decision: {
      ...base,
      decisionId: "decision-private",
      runtimeSessionId: "session-private",
      ownerTabKey: "tab-private",
      ownerDocumentId: "document-private",
      trigger: "shortcut",
      attemptedAt: 100,
      firstRenderedAt: 110,
      endedAt: 150,
      state: "ended",
      scope: { allWindows: false, windowId: 989 },
      currentTabKey: "tab-private",
      previousTabKey: null,
      pinnedTabKeys: ["tab-private"],
      contextSnapshot: {
        current: page,
        recentVisits: [page],
        localTime: { hour: 4, weekday: 2 },
        mruTabKeys: ["tab-private"],
      },
      candidates: [
        {
          ...page,
          tabKey: "tab-private",
          mruRank: 0,
          protectedReasons: ["current"],
          eligibleForPrediction: true,
          eligibilityReason: "eligible",
          includedInModel: true,
          criterionId: "tab_989",
          features,
        },
      ],
      candidateCount: 1,
      snapshotTruncated: false,
      asOfObservationSeq: 10,
      versions,
      inferenceLinks: [
        {
          inferenceId: "inference-private",
          status: "applied",
          cacheAgeMs: 0,
          displayRevision: 0,
          reason: null,
        },
      ],
      inferenceIds: ["inference-private"],
      finalDisplayRevision: 0,
      completeness: "complete",
      missingReasons: [],
    },
    predictions: [
      {
        ...base,
        inferenceId: "inference-private",
        source: "remote",
        trigger: "popup_miss",
        provider: "jev",
        requestedModel: "jev-latest",
        resolvedModel: "jev-1",
        providerRequestId: "request-private",
        configRevision: 3,
        contextKey: "context-private",
        signature: "signature-private",
        versions,
        startedAt: 101,
        finishedAt: 109,
        elapsedMs: 8,
        stateSnapshot: {
          current: modelPage,
          localTime: { hour: 4, weekday: 2 },
          recentVisits: [modelPage],
          candidates: [
            { ...modelPage, ...features, id: "tab_989", recentRank: 0 },
          ],
        },
        criteriaSnapshot: {
          choices: { tab_989: "Private topic (private.example.com)" },
          tabKeys: { tab_989: "tab-private" },
        },
        status: "succeeded",
        errorCode: null,
        httpStatus: 200,
        rawProbabilities: { tab_989: 0.97 },
        acceptedProbabilities: { tab_989: 1 },
        probabilityTransform: "rounding_normalized",
        confidence: 0.97,
        inputTokens: 430,
        providerLatencyMs: 7,
      },
    ],
    presentations: [
      {
        ...base,
        decisionId: "decision-private",
        displayRevision: 0,
        reason: "ranking_applied",
        renderedAt: 110,
        receivedAt: 111,
        elapsedMs: 10,
        orderedTabKeys: ["tab-private"],
        selectedTabKey: "tab-private",
        selectedIndex: 0,
        protectedReasonsByTab: { "tab-private": ["current"] },
        inferenceId: "inference-private",
        rankingSource: "remote",
        cacheAgeMs: 0,
        displayProbabilities: { "tab-private": 1 },
        lockedAt: 115,
        lockReason: "keyboard",
        renderedCount: 1,
        listTruncated: false,
        visibilityScope: "rendered_list",
      },
    ],
    outcome: {
      ...base,
      decisionId: "decision-private",
      actionId: "action-private",
      kind: "selection",
      reason: "confirm",
      requestedTabKey: "tab-private",
      requestedPageKey: "page-private",
      confirmationMethod: "enter",
      displayRevision: 0,
      displayedIndex: 0,
      baselineIndex: 0,
      requestedAt: 145,
      elapsedMs: 45,
      activationStatus: "observed",
      activatedTabKey: "tab-private",
      activatedAt: 150,
      failureCode: null,
      keyboardSteps: 0,
      pointerSelections: 0,
      scrollEvents: 0,
      trainingEligibility: "eligible",
      exclusionReasons: [],
      endedAt: 150,
      updatedAt: 151,
    },
    logs: [
      {
        ...base,
        logId: "log-private",
        level: "info",
        component: "ranking",
        event: "prediction",
        occurredAt: 109,
        receivedAt: 110,
        runtimeSessionId: "session-private",
        workerRunId: "worker-private",
        decisionId: "decision-private",
        inferenceId: "inference-private",
        displayRevision: 0,
        actionId: "action-private",
        code: "prediction_succeeded",
        safeDetails: { httpStatus: 200, elapsedMs: 8 },
        repeatCount: 1,
        lastOccurredAt: 109,
      },
    ],
    missing: [],
    truncated: false,
  };
}

describe("Diagnostic exports", () => {
  let originalCrypto: PropertyDescriptor | undefined;
  before(() => {
    originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
  });
  after(() => {
    if (originalCrypto)
      Object.defineProperty(globalThis, "crypto", originalCrypto);
    else Reflect.deleteProperty(globalThis, "crypto");
  });

  it("keeps allowlisted full local data and versions without mutating the source", () => {
    const detail = fixture();
    const { manifest, ...records } = createDiagnosticPackage(
      detail,
      "local",
      200
    );
    assert.deepStrictEqual(records, fixture());
    assert.strictEqual(manifest.redaction.applied, false);
    assert.strictEqual(manifest.targetOutsideModelCandidates, false);
    assert.strictEqual(manifest.visibility.visibleRowsKnown, false);
    assert.deepStrictEqual(manifest.recordCounts, {
      decisions: 1,
      predictions: 1,
      presentations: 1,
      outcomes: 1,
      logs: 1,
    });
    assert.deepStrictEqual(detail, fixture());
  });

  it("maps all references, nested metadata and dictionary keys consistently across separate export pages", async () => {
    const first = await redactDiagnosticDetail(fixture(), "one-export");
    const second = await redactDiagnosticDetail(fixture(), "one-export");
    const different = await redactDiagnosticDetail(
      fixture(),
      "different-export"
    );
    assert.deepStrictEqual(first, second);
    assert.notStrictEqual(
      first.decision.decisionId,
      different.decision.decisionId
    );
    const tab = first.decision.candidates[0].tabKey;
    const criterion = first.decision.candidates[0].criterionId!;
    const prediction = first.predictions[0];
    assert.strictEqual(first.decision.currentTabKey, tab);
    assert.strictEqual(first.decision.ownerTabKey, tab);
    assert.strictEqual(first.decision.contextSnapshot.mruTabKeys[0], tab);
    assert.strictEqual(first.presentations[0].orderedTabKeys[0], tab);
    assert.strictEqual(first.presentations[0].displayProbabilities[tab], 1);
    assert.deepStrictEqual(first.presentations[0].protectedReasonsByTab[tab], [
      "current",
    ]);
    assert.strictEqual(first.outcome?.activatedTabKey, tab);
    assert.strictEqual(
      first.outcome?.requestedPageKey,
      first.decision.candidates[0].pageKey
    );
    assert.strictEqual(prediction.criteriaSnapshot.tabKeys[criterion], tab);
    assert.strictEqual(prediction.stateSnapshot.candidates[0].id, criterion);
    assert.strictEqual(prediction.acceptedProbabilities?.[criterion], 1);
    assert.strictEqual(prediction.rawProbabilities?.[criterion], 0.97);
    assert.strictEqual(
      prediction.criteriaSnapshot.choices[criterion],
      `Candidate ${criterion}`
    );
    assert.strictEqual(
      prediction.stateSnapshot.recentVisits[0].title,
      first.decision.contextSnapshot.current?.title
    );
    assert.strictEqual(first.logs[0].decisionId, first.decision.decisionId);
    assert.strictEqual(first.logs[0].inferenceId, prediction.inferenceId);
    assert.strictEqual(first.logs[0].actionId, first.outcome?.actionId);
    assert.strictEqual(
      first.logs[0].runtimeSessionId,
      first.decision.runtimeSessionId
    );
    assert.strictEqual(first.dataEpoch, first.decision.dataEpoch);
    assert.strictEqual(first.decision.scope.windowId, null);
    for (const field of [
      first.decision.ownerDocumentId,
      prediction.providerRequestId,
      prediction.contextKey,
      prediction.signature,
      first.logs[0].workerRunId,
    ])
      assert.match(field!, /^id_[a-f0-9]{64}$/);
    const line = serializeDiagnosticLine(first, "sharing", 200);
    for (const original of [
      "Private topic",
      "private.example.com",
      "tab-private",
      "page-private",
      "request-private",
      "tab_989",
      "signature-private",
    ])
      assert(!line.includes(original));
    assert.strictEqual(JSON.parse(line).manifest.mode, "sharing");
    assert.deepStrictEqual(
      prediction.stateSnapshot.candidates[0].domainVisits,
      4.3
    );
    assert.strictEqual(first.logs[0].code, "prediction_succeeded");
    assert.deepStrictEqual(
      fixture().decision.candidates[0].features,
      first.decision.candidates[0].features
    );
  });

  it("drops injected extras at every boundary in both modes, including unsupported model history", async () => {
    const detail = fixture();
    const extras = {
      apiKey: "INJECTED_SECRET",
      secret: "INJECTED_SECRET",
      headers: { Authorization: "INJECTED_SECRET" },
      screenshot: "INJECTED_SECRET",
      raw: { password: "INJECTED_SECRET" },
    };
    for (const target of [
      detail,
      detail.decision,
      detail.decision.scope,
      detail.decision.versions,
      detail.decision.contextSnapshot.current!,
      detail.decision.candidates[0],
      detail.decision.candidates[0].features,
      detail.predictions[0],
      detail.predictions[0].stateSnapshot,
      detail.predictions[0].stateSnapshot.current,
      detail.predictions[0].stateSnapshot.candidates[0],
      detail.predictions[0].criteriaSnapshot,
      detail.presentations[0],
      detail.outcome!,
      detail.logs[0],
      detail.logs[0].safeDetails,
    ])
      Object.assign(target, extras);
    Object.assign(detail.predictions[0].stateSnapshot, {
      domainHistory: { "private.example.com": extras },
    });
    assert(
      !serializeDiagnosticLine(detail, "local", 200).includes("INJECTED_SECRET")
    );
    assert(
      !serializeDiagnosticLine(
        await redactDiagnosticDetail(detail, "export"),
        "sharing",
        200
      ).includes("INJECTED_SECRET")
    );
    assert.throws(
      () => serializeDiagnosticLine(fixture(), "sharing", 200),
      /redacted/
    );
    Object.assign(detail.logs[0].safeDetails, { elapsedMs: extras });
    assert.throws(
      () => serializeDiagnosticLine(detail, "local", 200),
      /Invalid diagnostic export field/
    );
  });

  it("redacts ID suffixes in missing markers with the same mapping and validates sharing markers", async () => {
    const detail = fixture();
    const id = "expired:inference-private";
    detail.decision.inferenceIds.push(id);
    detail.missing.push(`prediction_missing:${id}`, "presentation_missing:999");
    detail.decision.missingReasons.push(`inference_missing:${id}`);
    detail.logs[0].code = `prediction_missing:${id}`;
    const local = createDiagnosticPackage(detail, "local", 200);
    assert(local.missing.includes(`prediction_missing:${id}`));
    const redacted = await redactDiagnosticDetail(detail, "same-export");
    const mapped = redacted.decision.inferenceIds[1];
    assert(redacted.missing.includes(`prediction_missing:${mapped}`));
    assert(redacted.missing.includes("presentation_missing:999"));
    assert(
      redacted.decision.missingReasons.includes(`inference_missing:${mapped}`)
    );
    assert.strictEqual(redacted.logs[0].code, `prediction_missing:${mapped}`);
    const first = createDiagnosticPackage(redacted, "sharing", 200);
    assert.deepStrictEqual(first.manifest.missing.predictions, [mapped]);
    assert(!serializeDiagnosticLine(redacted, "sharing", 200).includes(id));
    const nextPage = await redactDiagnosticDetail(detail, "same-export");
    assert.strictEqual(nextPage.missing[0], redacted.missing[0]);
    redacted.missing.push(`prediction_missing:${id}`);
    assert.throws(
      () => createDiagnosticPackage(redacted, "sharing", 200),
      /redacted/
    );
  });

  it("exports valid one-record JSONL with explicit missing, truncation, model target and replay limits", () => {
    const detail = fixture();
    detail.decision.inferenceIds.push("missing-inference");
    detail.missing.push("logs_incomplete");
    detail.decision.missingReasons.push("snapshot_truncated");
    detail.truncated = true;
    detail.decision.snapshotTruncated = true;
    detail.presentations[0].listTruncated = true;
    detail.outcome!.requestedTabKey = "outside-target";
    const line = serializeDiagnosticLine(detail, "local", 200);
    assert(!line.includes("\n"));
    const { manifest } = JSON.parse(line);
    assert.deepStrictEqual(manifest.missing.predictions, ["missing-inference"]);
    assert.deepStrictEqual(manifest.missing.records, ["logs_incomplete"]);
    assert.deepStrictEqual(manifest.truncation, {
      detail: true,
      candidates: true,
      presentations: true,
    });
    assert.strictEqual(manifest.targetOutsideModelCandidates, null);
    assert.deepStrictEqual(manifest.targetModelMembership, [
      { inferenceId: "inference-private", included: false },
    ]);
    detail.decision.inferenceIds.pop();
    assert.strictEqual(
      createDiagnosticPackage(detail, "local", 200).manifest
        .targetOutsideModelCandidates,
      true
    );
    assert.strictEqual(manifest.exportVersion, 1);
    assert.strictEqual(manifest.schemaVersion, 1);
    assert(
      manifest.replayNotes.some((note: string) =>
        note.includes("new remote inference")
      )
    );
    detail.outcome = null;
    detail.presentations = [];
    const empty = createDiagnosticPackage(detail, "local", 200);
    assert.strictEqual(empty.manifest.missing.outcome, true);
    assert.strictEqual(empty.manifest.missing.presentations, true);
    assert.strictEqual(empty.manifest.targetOutsideModelCandidates, null);
  });
});
