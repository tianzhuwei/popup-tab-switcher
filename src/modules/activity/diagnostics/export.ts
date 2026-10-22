import type { DiagnosticExportMode, IDiagnosticDetail } from "./contracts";
import type { IInferenceRecord } from "../contracts";

type Sensitive = "id" | "title" | "domain";
type Leaf =
  | "string"
  | "number"
  | "boolean"
  | Sensitive
  | "window"
  | "diagnosticCode";
type Schema =
  | Leaf
  | { kind: "object"; fields: Record<string, Schema> }
  | { kind: "array"; item: Schema }
  | { kind: "dictionary"; key: Sensitive; item: Schema }
  | { kind: "nullable"; item: Schema };
type Transform = (
  kind: Sensitive | "window",
  value: string | number
) => unknown;

const object = (fields: Record<string, Schema>): Schema => ({
  kind: "object",
  fields,
});
const array = (item: Schema): Schema => ({ kind: "array", item });
const dictionary = (item: Schema): Schema => ({
  kind: "dictionary",
  key: "id",
  item,
});
const nullable = (item: Schema): Schema => ({ kind: "nullable", item });
const base = {
  recordVersion: "number",
  dataEpoch: "id",
  collectionRevision: "number",
  createdAt: "number",
} as const;
const versions = object({
  extensionVersion: "string",
  featureVersion: "string",
  policyVersion: "string",
  questionVersion: "string",
  identityVersion: "string",
});
const page = {
  pageKey: nullable("id"),
  title: nullable("title"),
  domain: nullable("domain"),
};
const time = object({ hour: "number", weekday: "number" });
const features = {
  domainVisits: nullable("number"),
  minutesSinceDomainVisit: nullable("number"),
  transitionsFromCurrentDomain: nullable("number"),
  relationshipToCurrent: "string",
  openerDistance: nullable("number"),
  tabVisits: nullable("number"),
  minutesSinceTabVisit: nullable("number"),
  transitionsFromCurrentTab: nullable("number"),
  transitionsToCurrentTab: nullable("number"),
} as const;
// This is the supported IInferenceRecord stateSnapshot (the ranking plan's frozen
// model input), not an arbitrary recursive copy of model/client/config objects.
const modelPage = { title: "title", domain: "domain" } as const;
const modelState = object({
  current: object(modelPage),
  localTime: time,
  recentVisits: array(object(modelPage)),
  candidates: array(
    object({ ...modelPage, ...features, id: "id", recentRank: "number" })
  ),
});
const decision = object({
  ...base,
  decisionId: "id",
  runtimeSessionId: "id",
  ownerTabKey: nullable("id"),
  ownerDocumentId: nullable("id"),
  trigger: "string",
  attemptedAt: "number",
  firstRenderedAt: nullable("number"),
  endedAt: nullable("number"),
  state: "string",
  scope: object({ allWindows: "boolean", windowId: nullable("window") }),
  currentTabKey: nullable("id"),
  previousTabKey: nullable("id"),
  pinnedTabKeys: array("id"),
  contextSnapshot: object({
    current: nullable(object(page)),
    recentVisits: array(object(page)),
    localTime: time,
    mruTabKeys: array("id"),
  }),
  candidates: array(
    object({
      ...page,
      tabKey: "id",
      mruRank: "number",
      protectedReasons: array("string"),
      eligibleForPrediction: "boolean",
      eligibilityReason: "string",
      includedInModel: "boolean",
      criterionId: nullable("id"),
      features: object(features),
    })
  ),
  candidateCount: "number",
  snapshotTruncated: "boolean",
  asOfObservationSeq: "number",
  versions,
  inferenceLinks: array(
    object({
      inferenceId: "id",
      status: "string",
      cacheAgeMs: nullable("number"),
      displayRevision: nullable("number"),
      reason: nullable("string"),
    })
  ),
  inferenceIds: array("id"),
  finalDisplayRevision: nullable("number"),
  completeness: "string",
  missingReasons: array("diagnosticCode"),
});
const prediction = object({
  ...base,
  inferenceId: "id",
  source: "string",
  trigger: "string",
  provider: nullable("string"),
  requestedModel: nullable("string"),
  resolvedModel: nullable("string"),
  providerRequestId: nullable("id"),
  configRevision: "number",
  contextKey: "id",
  signature: "id",
  versions,
  startedAt: "number",
  finishedAt: nullable("number"),
  elapsedMs: nullable("number"),
  stateSnapshot: modelState,
  criteriaSnapshot: object({
    choices: dictionary("string"),
    tabKeys: dictionary("id"),
  }),
  status: "string",
  errorCode: nullable("diagnosticCode"),
  httpStatus: nullable("number"),
  rawProbabilities: nullable(dictionary("number")),
  acceptedProbabilities: nullable(dictionary("number")),
  probabilityTransform: "string",
  confidence: nullable("number"),
  inputTokens: nullable("number"),
  providerLatencyMs: nullable("number"),
});
const presentation = object({
  ...base,
  decisionId: "id",
  displayRevision: "number",
  reason: "string",
  renderedAt: "number",
  receivedAt: "number",
  elapsedMs: "number",
  orderedTabKeys: array("id"),
  selectedTabKey: nullable("id"),
  selectedIndex: nullable("number"),
  protectedReasonsByTab: dictionary(array("string")),
  inferenceId: nullable("id"),
  rankingSource: "string",
  cacheAgeMs: nullable("number"),
  displayProbabilities: dictionary("number"),
  lockedAt: nullable("number"),
  lockReason: nullable("string"),
  renderedCount: "number",
  listTruncated: "boolean",
  visibilityScope: "string",
});
const outcome = object({
  ...base,
  decisionId: "id",
  actionId: nullable("id"),
  kind: "string",
  reason: "string",
  requestedTabKey: nullable("id"),
  requestedPageKey: nullable("id"),
  confirmationMethod: nullable("string"),
  displayRevision: nullable("number"),
  displayedIndex: nullable("number"),
  baselineIndex: nullable("number"),
  requestedAt: nullable("number"),
  elapsedMs: nullable("number"),
  activationStatus: "string",
  activatedTabKey: nullable("id"),
  activatedAt: nullable("number"),
  failureCode: nullable("diagnosticCode"),
  keyboardSteps: "number",
  pointerSelections: "number",
  scrollEvents: "number",
  trainingEligibility: "string",
  exclusionReasons: array("diagnosticCode"),
  endedAt: "number",
  updatedAt: "number",
});
const log = object({
  ...base,
  logId: "id",
  level: "string",
  component: "string",
  event: "string",
  occurredAt: "number",
  receivedAt: "number",
  runtimeSessionId: "id",
  workerRunId: "id",
  decisionId: nullable("id"),
  inferenceId: nullable("id"),
  displayRevision: nullable("number"),
  actionId: nullable("id"),
  code: "diagnosticCode",
  safeDetails: object({
    httpStatus: "number",
    cacheAgeMs: "number",
    candidateCount: "number",
    elapsedMs: "number",
    attempt: "number",
    mismatch: "string",
    reason: "string",
  }),
  repeatCount: "number",
  lastOccurredAt: "number",
});
const detailSchema = object({
  dataEpoch: "id",
  decision,
  predictions: array(prediction),
  presentations: array(presentation),
  outcome: nullable(outcome),
  logs: array(log),
  missing: array("diagnosticCode"),
  truncated: "boolean",
});

/** Explicit projection is repeated at the serialization boundary, in both modes. */
function project(
  schema: Schema,
  value: unknown,
  transform?: Transform
): unknown {
  if (value === undefined) return undefined;
  if (typeof schema === "string") {
    const expected =
      schema === "window"
        ? "number"
        : ["id", "title", "domain", "diagnosticCode"].includes(schema)
        ? "string"
        : schema;
    if (
      typeof value !== expected ||
      (typeof value === "number" && !Number.isFinite(value))
    )
      throw new TypeError("Invalid diagnostic export field");
    if (schema === "diagnosticCode" && transform) {
      const marker = /^(\w+):(.+)$/.exec(value as string);
      if (marker) {
        // Missing-record diagnostics embed identifiers after the code. Their
        // mapping must match inference links, including when the record expired.
        // A presentation suffix is a display revision, rather than a runtime ID.
        if (marker[1] === "presentation_missing" && /^\d+$/.test(marker[2]))
          return value;
        return `${marker[1]}:${transform("id", marker[2])}`;
      }
    }
    if (transform && ["id", "title", "domain", "window"].includes(schema))
      return transform(
        schema as Sensitive | "window",
        value as string | number
      );
    return value;
  }
  if (schema.kind === "nullable")
    return value === null ? null : project(schema.item, value, transform);
  if (schema.kind === "array") {
    if (!Array.isArray(value))
      throw new TypeError("Invalid diagnostic export array");
    return value.map((item) => project(schema.item, item, transform));
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid diagnostic export object");
  const source = value as Record<string, unknown>;
  if (schema.kind === "dictionary")
    return Object.fromEntries(
      Object.entries(source).map(([key, item]) => [
        transform ? transform(schema.key, key) : key,
        project(schema.item, item, transform),
      ])
    );
  return Object.fromEntries(
    Object.entries(schema.fields)
      .filter(([key]) => Object.prototype.hasOwnProperty.call(source, key))
      .map(([key, field]) => [key, project(field, source[key], transform)])
  );
}

function neutralizeChoices(predictions: IInferenceRecord[]): void {
  for (const item of predictions)
    item.criteriaSnapshot.choices = Object.fromEntries(
      Object.keys(item.criteriaSnapshot.choices).map((id) => [
        id,
        `Candidate ${id}`,
      ])
    );
}

/** No identity key is read. A fresh export ID salts SHA-256 pseudonyms; using the
 * same export ID on each bounded page keeps relationships across those pages. */
export async function redactDiagnosticDetail(
  detail: IDiagnosticDetail,
  exportId: string
): Promise<IDiagnosticDetail> {
  if (!exportId) throw new TypeError("An export ID is required");
  const values = new Map<string, { kind: Sensitive; value: string }>();
  const collect: Transform = (kind, value) => {
    if (kind === "window") return null;
    const key = JSON.stringify([kind, value]);
    values.set(key, { kind, value: String(value) });
    return value;
  };
  // Drop unapproved fields before examining or hashing anything.
  const safe = project(detailSchema, detail, collect) as IDiagnosticDetail;
  const mapped = new Map<string, string>();
  await Promise.all(
    Array.from(values, async ([key, { kind, value }]) => {
      const bytes = new TextEncoder().encode(
        JSON.stringify(["diagnostic-export-v1", exportId, kind, value])
      );
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      mapped.set(
        key,
        `${kind}_${Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0")
        ).join("")}`
      );
    })
  );
  const redacted = project(detailSchema, safe, (kind, value) =>
    kind === "window" ? null : mapped.get(JSON.stringify([kind, value]))
  ) as IDiagnosticDetail;
  neutralizeChoices(redacted.predictions);
  return redacted;
}

/** Sharing records must first pass redactDiagnosticDetail in the backend. The
 * format check survives extension messaging and fails closed on accidental raw input. */
export function createDiagnosticPackage(
  detail: IDiagnosticDetail,
  mode: DiagnosticExportMode,
  exportedAt: number
) {
  if (mode !== "local" && mode !== "sharing")
    throw new TypeError("Invalid diagnostic export mode");
  if (!Number.isFinite(exportedAt)) throw new TypeError("Invalid export time");
  const safe = project(
    detailSchema,
    detail,
    mode === "sharing"
      ? (kind, value) => {
          if (kind === "window")
            throw new TypeError("Sharing window IDs must be removed");
          if (!new RegExp(`^${kind}_[a-f0-9]{64}$`).test(String(value)))
            throw new TypeError(
              "Sharing records must be redacted before serialization"
            );
          return value;
        }
      : undefined
  ) as IDiagnosticDetail;
  if (mode === "sharing") neutralizeChoices(safe.predictions);
  const referenced = new Set([
    ...safe.decision.inferenceIds,
    ...safe.decision.inferenceLinks.map((link) => link.inferenceId),
    ...safe.presentations.flatMap((item) =>
      item.inferenceId ? [item.inferenceId] : []
    ),
  ]);
  const missingPredictions = Array.from(referenced).filter(
    (id) => !safe.predictions.some((item) => item.inferenceId === id)
  );
  const requested = safe.outcome?.requestedTabKey;
  const targetModelMembership = safe.predictions.map((item) => ({
    inferenceId: item.inferenceId,
    included: requested
      ? Object.values(item.criteriaSnapshot.tabKeys).includes(requested)
      : null,
  }));
  // A truncated decision snapshot cannot prove an omitted target was outside
  // the model. Use frozen model criteria, and retain unknown for missing records.
  const targetOutsideModelCandidates = !requested
    ? null
    : targetModelMembership.some((item) => item.included)
    ? false
    : missingPredictions.length || !targetModelMembership.length
    ? null
    : true;
  const times = [
    safe.decision.attemptedAt,
    safe.decision.endedAt,
    ...safe.predictions.flatMap((item) => [item.startedAt, item.finishedAt]),
    ...safe.presentations.map((item) => item.renderedAt),
    safe.outcome?.endedAt,
    ...safe.logs.map((item) => item.occurredAt),
  ].filter((value): value is number => typeof value === "number");
  return {
    manifest: {
      format: "popup-tab-switcher-diagnostic",
      exportVersion: 1,
      schemaVersion: 1,
      exportedAt,
      mode,
      dataEpoch: safe.dataEpoch,
      timeRange: { from: Math.min(...times), to: Math.max(...times) },
      recordCounts: {
        decisions: 1,
        predictions: safe.predictions.length,
        presentations: safe.presentations.length,
        outcomes: safe.outcome ? 1 : 0,
        logs: safe.logs.length,
      },
      missing: {
        records: safe.missing,
        decisionReasons: safe.decision.missingReasons,
        predictions: missingPredictions,
        outcome: !safe.outcome,
        presentations: safe.presentations.length === 0,
      },
      truncation: {
        detail: safe.truncated,
        candidates: safe.decision.snapshotTruncated,
        presentations: safe.presentations.some((item) => item.listTruncated),
      },
      targetOutsideModelCandidates,
      targetModelMembership,
      visibility: { scope: "rendered_list", visibleRowsKnown: false },
      redaction:
        mode === "sharing"
          ? {
              applied: true,
              method: "export-salted-sha256-v1",
              windowIds: "removed",
              criteriaText: "neutral_labels",
              note: "Pseudonyms preserve associations within one export. Behavioral records may still be identifying.",
            }
          : {
              applied: false,
              method: "none",
              windowIds: "retained",
              criteriaText: "retained",
              note: "Explicit full local export includes allowed titles, domains and identifiers.",
            },
      replayNotes: [
        "Recorded inputs and outputs describe the original inference.",
        "Local policy replay requires the matching code and feature/policy versions.",
        "A new remote inference may differ, including when a model alias changes.",
        "Rendered-list receipts do not establish which rows were visible.",
      ],
    },
    ...safe,
  };
}

export function serializeDiagnosticLine(
  detail: IDiagnosticDetail,
  mode: DiagnosticExportMode,
  exportedAt: number
): string {
  return JSON.stringify(createDiagnosticPackage(detail, mode, exportedAt));
}
