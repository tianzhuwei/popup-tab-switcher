import { createDiagnosticPackage } from "../activity/diagnostics/export";
import type { IDiagnosticDetail } from "../activity/diagnostics/contracts";
import type {
  IInferenceRecord,
  IPresentationRecord,
} from "../activity/contracts";
import type {
  IEvaluationMetrics,
  IEvaluationRecord,
  IDistribution,
  IRankingEvaluationReport,
  IRankMetrics,
} from "./evaluation-contracts";

/** Offline only. Error codes deliberately omit file contents and page metadata. */
export function parseEvaluationRecord(value: unknown): IEvaluationRecord {
  try {
    if (!value || typeof value !== "object") throw new Error();
    const source = value as Record<string, unknown>;
    const manifest = source.manifest as Record<string, unknown>;
    if (
      !manifest ||
      manifest.format !== "popup-tab-switcher-diagnostic" ||
      manifest.exportVersion !== 1 ||
      manifest.schemaVersion !== 1 ||
      (manifest.mode !== "sharing" && manifest.mode !== "local") ||
      !validTime(manifest.exportedAt)
    )
      throw new Error();
    const { manifest: _manifest, ...detail } = createDiagnosticPackage(
      source as unknown as IDiagnosticDetail,
      manifest.mode,
      manifest.exportedAt
    );
    const decision = detail.decision;
    if (
      typeof detail.dataEpoch !== "string" ||
      !detail.dataEpoch ||
      decision.dataEpoch !== detail.dataEpoch ||
      decision.recordVersion !== 1 ||
      typeof decision.decisionId !== "string" ||
      !decision.decisionId ||
      !validTime(decision.attemptedAt) ||
      !decision.versions ||
      !Array.isArray(decision.candidates) ||
      !Array.isArray(decision.inferenceIds) ||
      !Array.isArray(decision.inferenceLinks) ||
      !Array.isArray(decision.missingReasons) ||
      !Array.isArray(detail.missing) ||
      decision.candidates.some(
        (c) =>
          typeof c.tabKey !== "string" ||
          !nonnegative(c.mruRank) ||
          !Array.isArray(c.protectedReasons)
      ) ||
      new Set(decision.candidates.map((c) => c.tabKey)).size !==
        decision.candidates.length ||
      detail.presentations.some(
        (p) =>
          !validTime(p.renderedAt) ||
          !Number.isInteger(p.displayRevision) ||
          p.displayRevision < 0 ||
          !Array.isArray(p.orderedTabKeys) ||
          !p.protectedReasonsByTab ||
          new Set(p.orderedTabKeys).size !== p.orderedTabKeys.length
      ) ||
      detail.predictions.some(
        (p) =>
          !p.criteriaSnapshot ||
          !p.stateSnapshot ||
          !Array.isArray(p.stateSnapshot.candidates)
      )
    )
      throw new Error();
    validateEvidenceIdentity(detail);
    return { detail, mode: manifest.mode, exportedAt: manifest.exportedAt };
  } catch {
    throw new Error("invalid_diagnostic_record");
  }
}

interface IObservation {
  confirmed: boolean;
  protected: boolean | null;
  protectedReasons: string[];
  actualRank: number | null;
  mruRank: number | null;
  modelRank: number | null;
  modelEndToEndRank: number | null;
  modelMruRank: number | null;
  recalled: boolean | null;
  poolSize: number | null;
  initial: boolean | null;
  any: boolean | null;
  confirmation: boolean | null;
  confirmationMs: number | null;
  keyboardSteps: number | null;
  pointerSelections: number | null;
  scrollEvents: number | null;
  exclusions: Set<string>;
}

const PROTECTED_REASONS = ["pinned", "current", "previous"];

function validateEvidenceIdentity(detail: IDiagnosticDetail): void {
  const { decision } = detail;
  if (
    new Set(detail.presentations.map((p) => p.displayRevision)).size !==
      detail.presentations.length ||
    new Set(detail.predictions.map((p) => p.inferenceId)).size !==
      detail.predictions.length ||
    detail.presentations.some(
      (p) =>
        p.decisionId !== decision.decisionId || p.dataEpoch !== detail.dataEpoch
    ) ||
    detail.predictions.some((p) => p.dataEpoch !== detail.dataEpoch) ||
    (detail.outcome &&
      (detail.outcome.decisionId !== decision.decisionId ||
        detail.outcome.dataEpoch !== detail.dataEpoch))
  )
    throw new Error("invalid_diagnostic_record");
}

function observe(detail: IDiagnosticDetail): IObservation {
  const { decision, outcome } = detail;
  const exclusions = new Set<string>();
  const result: IObservation = {
    confirmed: false,
    protected: null,
    protectedReasons: [],
    actualRank: null,
    mruRank: null,
    modelRank: null,
    modelEndToEndRank: null,
    modelMruRank: null,
    recalled: null,
    poolSize: null,
    initial: null,
    any: null,
    confirmation: null,
    confirmationMs: null,
    keyboardSteps: null,
    pointerSelections: null,
    scrollEvents: null,
    exclusions,
  };
  if (detail.truncated) exclusions.add("detail_truncated");
  const cutoff = validTime(outcome?.requestedAt)
    ? outcome!.requestedAt!
    : validTime(decision.endedAt)
    ? decision.endedAt
    : null;
  const presentations = detail.presentations.filter(
    (p) => cutoff === null || p.renderedAt <= cutoff
  );
  const predictions = new Map(
    detail.predictions.map((p) => [p.inferenceId, p])
  );
  const availability = (p: IPresentationRecord): boolean | null => {
    if (p.rankingSource === "none") return false;
    const prediction = p.inferenceId
      ? predictions.get(p.inferenceId)
      : undefined;
    return prediction && readyBefore(prediction, p.renderedAt) ? true : null;
  };
  const initial = presentations.find(
    (p) => p.reason === "initial" && p.displayRevision === 0
  );
  if (initial) result.initial = availability(initial);
  else exclusions.add("initial_presentation_unknown");
  const available = presentations.map(availability);
  const missingPresentations = detail.missing.some(
    (reason) =>
      reason === "presentations_truncated" ||
      reason === "presentation_missing" ||
      reason.startsWith("presentation_missing:")
  );
  const revisions = new Set(presentations.map((p) => p.displayRevision));
  const finalRevision =
    outcome?.displayRevision ?? decision.finalDisplayRevision;
  const completeCoverage =
    cutoff !== null &&
    !missingPresentations &&
    finalRevision !== null &&
    finalRevision !== undefined &&
    revisions.size === finalRevision + 1 &&
    [...revisions].every(
      (revision) => revision >= 0 && revision <= finalRevision
    );
  result.any = available.some((v) => v === true)
    ? true
    : completeCoverage &&
      available.length &&
      available.every((v) => v === false)
    ? false
    : null;
  if (result.any === null) exclusions.add("prediction_availability_unknown");
  if (!outcome) {
    exclusions.add("outcome_missing");
    return result;
  }
  if (outcome.kind !== "selection") {
    exclusions.add("not_a_selection");
    return result;
  }
  const target = outcome.requestedTabKey;
  if (
    !target ||
    outcome.activationStatus !== "observed" ||
    outcome.activatedTabKey !== target
  ) {
    exclusions.add("selection_not_confirmed");
    return result;
  }
  result.confirmed = true;
  if (nonnegative(outcome.elapsedMs)) result.confirmationMs = outcome.elapsedMs;
  if (nonnegative(outcome.keyboardSteps))
    result.keyboardSteps = outcome.keyboardSteps;
  if (nonnegative(outcome.pointerSelections))
    result.pointerSelections = outcome.pointerSelections;
  if (nonnegative(outcome.scrollEvents))
    result.scrollEvents = outcome.scrollEvents;
  if (!validTime(outcome.requestedAt)) {
    exclusions.add("selection_time_unknown");
    return result;
  }
  const presentation = presentations.find(
    (p) => p.displayRevision === outcome.displayRevision
  );
  if (!presentation) {
    exclusions.add("confirmation_presentation_missing");
    return result;
  }
  if (
    !Number.isInteger(outcome.displayedIndex) ||
    outcome.displayedIndex === null ||
    presentation.orderedTabKeys[outcome.displayedIndex] !== target
  ) {
    exclusions.add("selection_revision_mismatch");
    return result;
  }
  result.confirmation = availability(presentation);
  const rolesKnown = presentation.orderedTabKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(
        presentation.protectedReasonsByTab,
        key
      ) && Array.isArray(presentation.protectedReasonsByTab[key])
  );
  result.protectedReasons = (
    rolesKnown ? presentation.protectedReasonsByTab[target] : []
  ).filter((reason) => PROTECTED_REASONS.includes(reason));
  result.protected = rolesKnown ? result.protectedReasons.length > 0 : null;
  if (!rolesKnown) exclusions.add("protected_roles_unknown");
  const protectedRow = (key: string) =>
    presentation.protectedReasonsByTab[key].length > 0;
  const candidates = new Map(decision.candidates.map((c) => [c.tabKey, c]));
  if (rolesKnown && !result.protected) {
    const ordinary = presentation.orderedTabKeys.filter(
      (key) => !protectedRow(key)
    );
    if (presentation.listTruncated) exclusions.add("actual_list_truncated");
    else {
      result.actualRank = ordinary.indexOf(target) + 1;
      if (ordinary.every((key) => candidates.has(key))) {
        const mru = ordinary
          .slice()
          .sort(
            (a, b) => candidates.get(a)!.mruRank - candidates.get(b)!.mruRank
          );
        result.mruRank = mru.indexOf(target) + 1;
      } else exclusions.add("mru_snapshot_missing_rows");
    }
  }
  if (presentation.rankingSource === "none") {
    exclusions.add("no_prediction_at_confirmation");
    return result;
  }
  const prediction = presentation.inferenceId
    ? predictions.get(presentation.inferenceId)
    : undefined;
  if (!prediction) {
    exclusions.add("confirmation_prediction_missing");
    return result;
  }
  if (
    !readyBefore(prediction, outcome.requestedAt) ||
    !readyBefore(prediction, presentation.renderedAt)
  ) {
    exclusions.add("prediction_not_ready_before_presentation");
    return result;
  }
  const tabKeys = prediction.criteriaSnapshot.tabKeys;
  const ids = Object.keys(tabKeys);
  if (!ids.length || new Set(Object.values(tabKeys)).size !== ids.length) {
    exclusions.add("model_pool_invalid");
    return result;
  }
  result.poolSize = ids.length;
  const targetId = ids.find((id) => tabKeys[id] === target);
  result.recalled = targetId !== undefined;
  if (result.protected !== false) return result;
  if (!targetId) {
    result.modelEndToEndRank = 0;
    return result;
  }
  const modelCandidates = new Map(
    prediction.stateSnapshot.candidates.map((c) => [c.id, c])
  );
  if (
    !ids.every(
      (id) =>
        candidates.has(tabKeys[id]) &&
        modelCandidates.has(id) &&
        nonnegative(modelCandidates.get(id)!.recentRank)
    )
  ) {
    exclusions.add("model_comparison_snapshot_missing");
    return result;
  }
  const probabilities = prediction.acceptedProbabilities;
  if (
    !probabilities ||
    Object.keys(probabilities).length !== ids.length ||
    ids.some(
      (id) =>
        typeof probabilities[id] !== "number" ||
        !Number.isFinite(probabilities[id]) ||
        probabilities[id] < 0 ||
        probabilities[id] > 1
    ) ||
    Math.abs(ids.reduce((sum, id) => sum + probabilities[id], 0) - 1) > 0.001001
  ) {
    exclusions.add("model_probabilities_unknown_or_invalid");
    return result;
  }
  const isProtected = (id: string) =>
    presentation.orderedTabKeys.includes(tabKeys[id])
      ? protectedRow(tabKeys[id])
      : candidates.get(tabKeys[id])!.protectedReasons.length > 0;
  const ordinaryIds = ids.filter((id) => !isProtected(id));
  const byMru = (a: string, b: string) =>
    modelCandidates.get(a)!.recentRank - modelCandidates.get(b)!.recentRank;
  const ranked = ordinaryIds
    .slice()
    .sort((a, b) => probabilities[b] - probabilities[a] || byMru(a, b));
  result.modelRank = ranked.indexOf(targetId) + 1;
  result.modelEndToEndRank = result.modelRank;
  result.modelMruRank = ordinaryIds.slice().sort(byMru).indexOf(targetId) + 1;
  return result;
}

function readyBefore(prediction: IInferenceRecord, at: number): boolean {
  return (
    prediction.status === "succeeded" &&
    validTime(prediction.startedAt) &&
    validTime(prediction.finishedAt) &&
    prediction.startedAt <= prediction.finishedAt &&
    prediction.finishedAt <= at
  );
}

function validTime(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  );
}
function nonnegative(value: unknown): value is number {
  return validTime(value);
}

function ranks(values: number[]): IRankMetrics {
  return {
    samples: values.length,
    top1: values.length
      ? values.filter((r) => r === 1).length / values.length
      : null,
    top3: values.length
      ? values.filter((r) => r > 0 && r <= 3).length / values.length
      : null,
    mrr: values.length
      ? values.reduce((sum, r) => sum + (r > 0 ? 1 / r : 0), 0) / values.length
      : null,
  };
}
function rate(values: boolean[]) {
  const numerator = values.filter(Boolean).length;
  return {
    numerator,
    denominator: values.length,
    rate: values.length ? numerator / values.length : null,
  };
}
function distribution(values: number[]): IDistribution {
  values = values.slice().sort((a, b) => a - b);
  const quantile = (q: number) =>
    values.length
      ? values[Math.max(0, Math.ceil(values.length * q) - 1)]
      : null;
  return { samples: values.length, p50: quantile(0.5), p95: quantile(0.95) };
}

function summarize(rows: IObservation[]): IEvaluationMetrics {
  const numbers = (key: keyof IObservation) =>
    rows
      .map((row) => row[key])
      .filter((v): v is number => typeof v === "number");
  const booleans = (key: keyof IObservation) =>
    rows
      .map((row) => row[key])
      .filter((v): v is boolean => typeof v === "boolean");
  const paired = rows.filter(
    (row) => row.actualRank !== null && row.mruRank !== null
  );
  const count = (values: string[]) =>
    values.reduce<Record<string, number>>((map, key) => {
      map[key] = (map[key] || 0) + 1;
      return map;
    }, {});
  return {
    decisions: rows.length,
    confirmedSelections: rows.filter((row) => row.confirmed).length,
    protectedTargets: rate(booleans("protected")),
    protectedReasons: count(rows.flatMap((row) => row.protectedReasons)),
    actualOrdinary: ranks(numbers("actualRank")),
    mruOrdinary: ranks(numbers("mruRank")),
    pairedActualOrdinary: ranks(paired.map((row) => row.actualRank!)),
    pairedMruOrdinary: ranks(paired.map((row) => row.mruRank!)),
    modelPoolRecall: rate(booleans("recalled")),
    modelPoolSizes: count(numbers("poolSize").map(String)),
    modelOrdinaryConditional: ranks(numbers("modelRank")),
    modelOrdinaryEndToEnd: ranks(numbers("modelEndToEndRank")),
    modelMruOrdinaryConditional: ranks(numbers("modelMruRank")),
    initialPredictionAvailability: rate(booleans("initial")),
    anyPredictionAvailability: rate(booleans("any")),
    confirmationPredictionAvailability: rate(booleans("confirmation")),
    confirmationMs: distribution(numbers("confirmationMs")),
    keyboardSteps: distribution(numbers("keyboardSteps")),
    pointerSelections: distribution(numbers("pointerSelections")),
    scrollEvents: distribution(numbers("scrollEvents")),
    exclusions: count(rows.flatMap((row) => [...row.exclusions])),
  };
}

function versionKey(detail: IDiagnosticDetail): string {
  const v = detail.decision.versions;
  const extension = /^(?:\d{8}\.\d+|\d{1,5}\.\d{1,5}\.\d{1,5})$/.test(
    v.extensionVersion
  )
    ? v.extensionVersion
    : "unknown";
  const label = (value: string) =>
    typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value)
      ? value
      : "unknown";
  return [
    extension,
    label(v.featureVersion),
    label(v.policyVersion),
    label(v.questionVersion),
    label(v.identityVersion),
  ].join(" / ");
}

function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
}

function addGroup(
  groups: Map<string, IObservation[]>,
  key: string,
  row: IObservation
): void {
  const bucket = groups.get(key);
  if (bucket) bucket.push(row);
  else groups.set(key, [row]);
}

/** Measures exported evidence; never trains, requests a model, or changes live order. */
export function evaluateRanking(
  records: IEvaluationRecord[],
  generatedAt = Date.now()
): IRankingEvaluationReport {
  if (!validTime(generatedAt) || records.length > 5000)
    throw new Error("evaluation_input_limit");
  const modes = new Set(records.map((r) => r.mode));
  if (modes.size > 1) throw new Error("mixed_export_modes");
  if (
    modes.has("sharing") &&
    new Set(records.map((r) => `${r.exportedAt}/${r.detail.dataEpoch}`)).size >
      1
  )
    throw new Error("mixed_sharing_exports");
  const unique = new Map<string, IEvaluationRecord>();
  const fingerprints = new Map<string, string>();
  const conflicting = new Set<string>();
  let duplicates = 0;
  for (const record of records) {
    validateEvidenceIdentity(record.detail);
    const key = `${record.detail.dataEpoch}/${record.detail.decision.decisionId}`;
    const signature = fingerprint(record.detail);
    if (unique.has(key)) {
      duplicates++;
      if (fingerprints.get(key) !== signature) conflicting.add(key);
    } else {
      unique.set(key, record);
      fingerprints.set(key, signature);
    }
  }
  const rows: IObservation[] = [];
  const days = new Map<string, IObservation[]>();
  const versions = new Map<string, IObservation[]>();
  const providers = new Map<string, IObservation[]>();
  const inferences = new Map<string, IInferenceRecord>();
  const ambiguousInferences = new Set<string>();
  const inferenceFingerprints = new Map<string, string>();
  const epochs = new Set<string>();
  for (const [key, record] of unique) {
    if (conflicting.has(key)) continue;
    const detail = record.detail;
    const row = observe(detail);
    rows.push(row);
    epochs.add(detail.dataEpoch);
    const day = new Date(detail.decision.attemptedAt)
      .toISOString()
      .slice(0, 10);
    const version = versionKey(detail);
    addGroup(days, day, row);
    addGroup(versions, version, row);
    const selected = detail.presentations.find(
      (p) => p.displayRevision === detail.outcome?.displayRevision
    );
    const selectedPrediction = detail.predictions.find(
      (p) => p.inferenceId === selected?.inferenceId
    );
    const provider =
      selected?.rankingSource === "none"
        ? "none"
        : selectedPrediction?.provider === "jev" ||
          selectedPrediction?.provider === "bailian"
        ? selectedPrediction.provider
        : "unknown";
    addGroup(providers, provider, row);
    for (const prediction of detail.predictions) {
      const id = `${detail.dataEpoch}/${prediction.inferenceId}`;
      const signature = fingerprint(prediction);
      if (inferences.has(id) && inferenceFingerprints.get(id) !== signature)
        ambiguousInferences.add(id);
      else {
        inferences.set(id, prediction);
        inferenceFingerprints.set(id, signature);
      }
    }
  }
  const knownInferences = [...inferences]
    .filter(([key]) => !ambiguousInferences.has(key))
    .map(([, p]) => p);
  return {
    reportVersion: 1,
    generatedAt,
    timeZone: "UTC",
    input: {
      records: records.length,
      decisions: rows.length,
      duplicates,
      conflictingDuplicates: conflicting.size,
      mode: records[0]?.mode || null,
      epochs: epochs.size,
    },
    overall: summarize(rows),
    byDay: Object.fromEntries(
      [...days].map(([day, group]) => [day, summarize(group)])
    ),
    byVersion: Object.fromEntries(
      [...versions].map(([version, group]) => [version, summarize(group)])
    ),
    byProvider: Object.fromEntries(
      [...providers].map(([provider, group]) => [provider, summarize(group)])
    ),
    inferences: {
      unique: knownInferences.length,
      conflicting: ambiguousInferences.size,
      succeeded: knownInferences.filter((p) => p.status === "succeeded").length,
      failed: knownInferences.filter((p) => p.status === "failed").length,
      pendingOrInterrupted: knownInferences.filter(
        (p) => !["succeeded", "failed"].includes(p.status)
      ).length,
      elapsedMs: distribution(
        knownInferences.map((p) => p.elapsedMs).filter(nonnegative)
      ),
      inputTokens: distribution(
        knownInferences.map((p) => p.inputTokens).filter(nonnegative)
      ),
    },
    notes: [
      "Only observed activation matching the requested target is a confirmed selection; unknowns and cancellations are not negative labels.",
      "Ordinary-row ranks remove protected positions from the exact confirmed presentation. Paired MRU uses those same retained rows, not a reconstructed full candidate pool.",
      "Model metrics use only the confirmed presentation's inference, never any-associated-inference manifest membership or a late unpresented result. Conditional metrics exclude out-of-pool targets; end-to-end ranks score known out-of-pool targets as zero.",
      "Availability rates use known evidence denominators. Missing predictions, revisions, or invalid distributions remain metric-specific unknowns; inspect exclusions and sample counts.",
      "Rendered rows do not prove viewport visibility. Recorded choices are affected by existing order; descriptive replay cannot prove causal user benefit or unbiased preference.",
      "Inference latency/tokens are deduplicated, exported coverage only, and do not establish full daily billing or system resource cost. Conflicting inference snapshots are omitted from cost distributions.",
      "Daily slices use UTC. Sharing pseudonyms cannot support language slices or identity joins across separately salted exports. No model training, online experiment, or remote request is performed.",
      "Small samples and partial records are not evidence of stable prediction improvement. Frozen legacy features need not be reconstructable from the new event log.",
    ],
  };
}
