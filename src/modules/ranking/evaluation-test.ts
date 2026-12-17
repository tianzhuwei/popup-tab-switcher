import assert from "assert";
import { webcrypto } from "crypto";
import {
  createDiagnosticPackage,
  redactDiagnosticDetail,
} from "../activity/diagnostics/export";
import { evaluateRanking, parseEvaluationRecord } from "./evaluation";
import type { IEvaluationRecord } from "./evaluation-contracts";
import type { IActivityFeatures } from "../activity/contracts";

function fixture(id = "decision-one"): IEvaluationRecord {
  const base = {
    recordVersion: 1 as const,
    dataEpoch: "epoch",
    collectionRevision: 1,
    createdAt: 1000,
  };
  const versions = {
    extensionVersion: "20261022.4",
    featureVersion: "legacy-v1",
    policyVersion: "probability-mru-v1",
    questionVersion: "next-tab-v1",
    identityVersion: "1",
  };
  const features: IActivityFeatures = {
    domainVisits: 0,
    minutesSinceDomainVisit: null,
    transitionsFromCurrentDomain: 0,
    relationshipToCurrent: "unknown",
    openerDistance: null,
    tabVisits: 0,
    minutesSinceTabVisit: null,
    transitionsFromCurrentTab: 0,
    transitionsToCurrentTab: 0,
  };
  const roles = {
    current: ["current" as const],
    pin: ["pinned" as const, "previous" as const],
    a: [],
    b: [],
    c: [],
  };
  const candidates = ["current", "a", "b", "c", "pin"].map((key, index) => ({
    pageKey: `page-${key}`,
    tabKey: key,
    title: "PRIVATE_PAGE_TITLE",
    domain: "private.example",
    mruRank: index,
    protectedReasons: roles[key as keyof typeof roles],
    eligibleForPrediction: key !== "current",
    eligibilityReason: "eligible" as const,
    includedInModel: key !== "current",
    criterionId: key === "current" ? null : `option-${key}`,
    features: { ...features },
  }));
  const stateCandidates = candidates
    .filter((c) => c.includedInModel)
    .map((c) => ({
      ...features,
      id: c.criterionId!,
      title: c.title!,
      domain: c.domain!,
      recentRank: c.mruRank,
    }));
  return {
    mode: "local",
    exportedAt: 2000,
    detail: {
      dataEpoch: "epoch",
      decision: {
        ...base,
        decisionId: id,
        runtimeSessionId: "private-session",
        ownerTabKey: "current",
        ownerDocumentId: "document",
        trigger: "shortcut",
        attemptedAt: 1000,
        firstRenderedAt: 1010,
        endedAt: 1210,
        state: "ended",
        scope: { allWindows: true, windowId: null },
        currentTabKey: "current",
        previousTabKey: "pin",
        pinnedTabKeys: ["pin"],
        contextSnapshot: {
          current: {
            pageKey: "page-current",
            title: "PRIVATE_PAGE_TITLE",
            domain: "private.example",
          },
          recentVisits: [],
          localTime: { hour: 1, weekday: 1 },
          mruTabKeys: candidates.map((c) => c.tabKey),
        },
        candidates,
        candidateCount: 5,
        snapshotTruncated: false,
        asOfObservationSeq: 2,
        versions,
        inferenceLinks: [
          {
            inferenceId: "inference-one",
            status: "applied",
            cacheAgeMs: 20,
            displayRevision: 0,
            reason: null,
          },
        ],
        inferenceIds: ["inference-one"],
        finalDisplayRevision: 0,
        completeness: "partial",
        missingReasons: ["legacy_feature_lineage_unavailable"],
      },
      predictions: [
        {
          ...base,
          inferenceId: "inference-one",
          source: "remote",
          trigger: "prefetch",
          provider: "jev",
          requestedModel: "jev-latest",
          resolvedModel: null,
          providerRequestId: null,
          configRevision: 1,
          contextKey: "context",
          signature: "signature",
          versions,
          startedAt: 900,
          finishedAt: 990,
          elapsedMs: 90,
          stateSnapshot: {
            current: { title: "PRIVATE_PAGE_TITLE", domain: "private.example" },
            localTime: { hour: 1, weekday: 1 },
            recentVisits: [],
            candidates: stateCandidates,
          },
          criteriaSnapshot: {
            choices: Object.fromEntries(
              stateCandidates.map((c) => [c.id, c.title])
            ),
            tabKeys: Object.fromEntries(
              candidates
                .filter((c) => c.includedInModel)
                .map((c) => [c.criterionId!, c.tabKey])
            ),
          },
          status: "succeeded",
          errorCode: null,
          httpStatus: 200,
          rawProbabilities: {
            "option-a": 0.2,
            "option-b": 0.7,
            "option-c": 0.1,
            "option-pin": 0,
          },
          acceptedProbabilities: {
            "option-a": 0.2,
            "option-b": 0.7,
            "option-c": 0.1,
            "option-pin": 0,
          },
          probabilityTransform: "none",
          confidence: 0.7,
          inputTokens: 0,
          providerLatencyMs: null,
        },
      ],
      presentations: [
        {
          ...base,
          decisionId: id,
          displayRevision: 0,
          reason: "initial",
          renderedAt: 1010,
          receivedAt: 1011,
          elapsedMs: 10,
          orderedTabKeys: ["current", "pin", "b", "a", "c"],
          selectedTabKey: "b",
          selectedIndex: 2,
          protectedReasonsByTab: roles,
          inferenceId: "inference-one",
          rankingSource: "remote",
          cacheAgeMs: 20,
          displayProbabilities: { a: 0.2, b: 0.7, c: 0.1, pin: 0 },
          lockedAt: 1100,
          lockReason: "keyboard",
          renderedCount: 5,
          listTruncated: false,
          visibilityScope: "rendered_list",
        },
      ],
      outcome: {
        ...base,
        decisionId: id,
        actionId: "action",
        kind: "selection",
        reason: "confirm",
        requestedTabKey: "b",
        requestedPageKey: "page-b",
        confirmationMethod: "enter",
        displayRevision: 0,
        displayedIndex: 2,
        baselineIndex: 2,
        requestedAt: 1200,
        elapsedMs: 200,
        activationStatus: "observed",
        activatedTabKey: "b",
        activatedAt: 1210,
        failureCode: null,
        keyboardSteps: 0,
        pointerSelections: 0,
        scrollEvents: 0,
        trainingEligibility: "eligible",
        exclusionReasons: [],
        endedAt: 1210,
        updatedAt: 1210,
      },
      logs: [],
      missing: ["rendered_list_only"],
      truncated: false,
    },
  };
}

describe("Offline ranking evaluation", () => {
  it("groups release and historical builds by their recorded versions", () => {
    for (const version of ["0.1.0", "20261022.4"]) {
      const record = fixture();
      record.detail.decision.versions.extensionVersion = version;
      const report = evaluateRanking([record]);
      const key = `${version} / legacy-v1 / probability-mru-v1 / next-tab-v1 / 1`;
      assert.strictEqual(report.byVersion[key]?.decisions, 1);
    }
  });

  it("uses ordinary positions and paired MRU, preserving zero observations and deduplicating cached inference cost", () => {
    const report = evaluateRanking([fixture(), fixture("decision-two")], 3000);
    assert.deepStrictEqual(report.overall.actualOrdinary, {
      samples: 2,
      top1: 1,
      top3: 1,
      mrr: 1,
    });
    assert.strictEqual(report.overall.pairedMruOrdinary.mrr, 0.5);
    assert.strictEqual(report.overall.modelOrdinaryConditional.top1, 1);
    assert.strictEqual(report.overall.modelMruOrdinaryConditional.mrr, 0.5);
    assert.deepStrictEqual(report.overall.modelPoolRecall, {
      numerator: 2,
      denominator: 2,
      rate: 1,
    });
    assert.strictEqual(report.overall.keyboardSteps.p50, 0);
    assert.strictEqual(report.inferences.unique, 1);
    assert.deepStrictEqual(report.inferences.inputTokens, {
      samples: 1,
      p50: 0,
      p95: 0,
    });
    assert.strictEqual(report.byProvider.jev.decisions, 2);
    assert(!JSON.stringify(report).includes("PRIVATE_PAGE_TITLE"));
    assert(!JSON.stringify(report).includes("private-session"));
    assert(!JSON.stringify(report).includes("private.example"));
  });

  it("calculates the same metrics from a sharing export without needing page identities", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
    try {
      const local = fixture();
      const shared = await redactDiagnosticDetail(
        local.detail,
        "evaluation-export"
      );
      const parsed = parseEvaluationRecord(
        createDiagnosticPackage(shared, "sharing", local.exportedAt)
      );
      assert.deepStrictEqual(
        evaluateRanking([parsed]).overall,
        evaluateRanking([local]).overall
      );
      assert.deepStrictEqual(
        evaluateRanking([parsed]).inferences,
        evaluateRanking([local]).inferences
      );
    } finally {
      if (original) Object.defineProperty(globalThis, "crypto", original);
      else Reflect.deleteProperty(globalThis, "crypto");
    }
  });

  it("binds to the confirmed revision instead of a later presentation or unused inference", () => {
    const record = fixture();
    const next = {
      ...record.detail.presentations[0],
      displayRevision: 1,
      renderedAt: 1300,
      orderedTabKeys: ["current", "pin", "a", "c", "b"],
    };
    record.detail.presentations.push(next);
    record.detail.decision.finalDisplayRevision = 1;
    assert.strictEqual(evaluateRanking([record]).overall.actualOrdinary.mrr, 1);
    record.detail.presentations[0].rankingSource = "none";
    record.detail.presentations[0].inferenceId = null;
    assert.strictEqual(
      evaluateRanking([record]).overall.modelPoolRecall.denominator,
      0
    );
    assert.strictEqual(
      evaluateRanking([record]).overall.confirmationPredictionAvailability.rate,
      0
    );
  });

  it("separates known out-of-pool failures from conditional model quality", () => {
    const record = fixture();
    const prediction = record.detail.predictions[0];
    delete prediction.criteriaSnapshot.choices["option-b"];
    delete prediction.criteriaSnapshot.tabKeys["option-b"];
    prediction.acceptedProbabilities = {
      "option-a": 0.8,
      "option-c": 0.2,
      "option-pin": 0,
    };
    const metrics = evaluateRanking([record]).overall;
    assert.deepStrictEqual(metrics.modelPoolRecall, {
      numerator: 0,
      denominator: 1,
      rate: 0,
    });
    assert.deepStrictEqual(metrics.modelOrdinaryEndToEnd, {
      samples: 1,
      top1: 0,
      top3: 0,
      mrr: 0,
    });
    assert.strictEqual(metrics.modelOrdinaryConditional.samples, 0);
  });

  it("counts overlapping protection roles and excludes protected targets from ordinary metrics", () => {
    const record = fixture();
    Object.assign(record.detail.outcome!, {
      requestedTabKey: "pin",
      activatedTabKey: "pin",
      displayedIndex: 1,
    });
    const metrics = evaluateRanking([record]).overall;
    assert.strictEqual(metrics.protectedTargets.rate, 1);
    assert.deepStrictEqual(metrics.protectedReasons, {
      pinned: 1,
      previous: 1,
    });
    assert.strictEqual(metrics.actualOrdinary.samples, 0);
    assert.strictEqual(metrics.modelOrdinaryConditional.samples, 0);
    assert.strictEqual(metrics.modelPoolRecall.rate, 1);
  });

  it("keeps unavailable MRU, role maps and probability vectors as metric-specific unknowns", () => {
    const record = fixture();
    record.detail.decision.candidates =
      record.detail.decision.candidates.filter((c) => c.tabKey !== "a");
    const partial = evaluateRanking([record]).overall;
    assert.strictEqual(partial.actualOrdinary.samples, 1);
    assert.strictEqual(partial.mruOrdinary.samples, 0);
    assert.strictEqual(partial.modelPoolRecall.rate, 1);
    assert.strictEqual(partial.modelOrdinaryConditional.samples, 0);
    const missingRoles = fixture();
    delete missingRoles.detail.presentations[0].protectedReasonsByTab.b;
    const roles = evaluateRanking([missingRoles]).overall;
    assert.strictEqual(roles.protectedTargets.denominator, 0);
    assert.strictEqual(roles.actualOrdinary.samples, 0);
    assert.strictEqual(roles.modelPoolRecall.rate, 1);
    const invalid = fixture();
    invalid.detail.predictions[0].acceptedProbabilities = null;
    const probabilities = evaluateRanking([invalid]).overall;
    assert.strictEqual(probabilities.modelPoolRecall.rate, 1);
    assert.strictEqual(probabilities.modelOrdinaryConditional.samples, 0);
    assert.strictEqual(
      probabilities.exclusions.model_probabilities_unknown_or_invalid,
      1
    );
  });

  it("uses MRU for tied probabilities and retains a real zero probability", () => {
    const record = fixture();
    record.detail.predictions[0].acceptedProbabilities = {
      "option-a": 0.45,
      "option-b": 0.45,
      "option-c": 0.1,
      "option-pin": 0,
    };
    assert.strictEqual(
      evaluateRanking([record]).overall.modelOrdinaryConditional.mrr,
      0.5
    );
    record.detail.predictions[0].acceptedProbabilities = {
      "option-a": 0.6,
      "option-b": 0,
      "option-c": 0.4,
      "option-pin": 0,
    };
    assert.strictEqual(
      evaluateRanking([record]).overall.modelOrdinaryConditional.mrr,
      1 / 3
    );
  });

  it("does not infer no prediction from missing receipts, but retains proven availability", () => {
    const record = fixture();
    record.detail.presentations[0].rankingSource = "none";
    record.detail.presentations[0].inferenceId = null;
    record.detail.missing.push("presentations_truncated");
    assert.strictEqual(
      evaluateRanking([record]).overall.anyPredictionAvailability.denominator,
      0
    );
    record.detail.presentations[0].rankingSource = "remote";
    record.detail.presentations[0].inferenceId = "inference-one";
    assert.strictEqual(
      evaluateRanking([record]).overall.anyPredictionAvailability.rate,
      1
    );
  });

  it("rejects contradictory timing for model scoring and excludes unknown activation or wrong selected index", () => {
    const record = fixture();
    record.detail.predictions[0].finishedAt = 1100;
    assert.strictEqual(
      evaluateRanking([record]).overall.modelPoolRecall.denominator,
      0
    );
    const unknown = fixture();
    unknown.detail.outcome!.activationStatus = "unknown";
    assert.strictEqual(
      evaluateRanking([unknown]).overall.confirmedSelections,
      0
    );
    const mismatch = fixture();
    mismatch.detail.outcome!.displayedIndex = 3;
    assert.strictEqual(
      evaluateRanking([mismatch]).overall.actualOrdinary.samples,
      0
    );
  });

  it("rejects ambiguous child identities/revisions and non-export input without echoing private fields", () => {
    for (const edit of [
      (record: IEvaluationRecord) =>
        record.detail.presentations.push({ ...record.detail.presentations[0] }),
      (record: IEvaluationRecord) =>
        record.detail.predictions.push({ ...record.detail.predictions[0] }),
      (record: IEvaluationRecord) => {
        record.detail.presentations[0].decisionId = "other-decision";
      },
      (record: IEvaluationRecord) => {
        record.detail.outcome!.dataEpoch = "other-epoch";
      },
    ]) {
      const record = fixture();
      edit(record);
      assert.throws(
        () =>
          parseEvaluationRecord(
            createDiagnosticPackage(record.detail, "local", 2000)
          ),
        /invalid_diagnostic_record/
      );
    }
    assert.throws(
      () => parseEvaluationRecord({ apiKey: "PRIVATE_PAGE_TITLE" }),
      /^Error: invalid_diagnostic_record$/
    );
    const parsed = parseEvaluationRecord(
      createDiagnosticPackage(fixture().detail, "local", 2000)
    );
    assert.strictEqual(
      evaluateRanking([parsed]).overall.actualOrdinary.top1,
      1
    );
  });

  it("deduplicates exact records, excludes conflicting snapshots, and rejects mixed sharing cohorts", () => {
    const first = fixture();
    const duplicate = JSON.parse(JSON.stringify(first)) as IEvaluationRecord;
    duplicate.detail.predictions[0].acceptedProbabilities = Object.fromEntries(
      Object.entries(
        duplicate.detail.predictions[0].acceptedProbabilities!
      ).reverse()
    );
    const same = evaluateRanking([first, duplicate]);
    assert.strictEqual(same.input.duplicates, 1);
    assert.strictEqual(same.overall.decisions, 1);
    duplicate.detail.outcome!.keyboardSteps++;
    const conflict = evaluateRanking([first, duplicate]);
    assert.strictEqual(conflict.input.conflictingDuplicates, 1);
    assert.strictEqual(conflict.overall.decisions, 0);
    first.mode = duplicate.mode = "sharing";
    duplicate.exportedAt++;
    assert.throws(
      () => evaluateRanking([first, duplicate]),
      /mixed_sharing_exports/
    );
    duplicate.mode = "local";
    assert.throws(
      () => evaluateRanking([first, duplicate]),
      /mixed_export_modes/
    );
  });
});
