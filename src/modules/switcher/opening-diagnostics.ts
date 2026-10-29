const STORAGE_KEY = "popupOpeningDiagnostics";
const MAX_RECORDS = 20;
const STAGES = [
  "probe_missing",
  "probe_unhealthy",
  "probe_uncertain",
  "injection_failed",
  "initialization_recovery",
  "initialization_ready",
  "initialization_failed",
  "delivery_rejected",
  "delivery_failed",
  "delivery_retry",
  "delivery_recovered",
] as const;

export type PopupOpeningStage = typeof STAGES[number];

interface IOpeningDiagnostic {
  stage: PopupOpeningStage;
  time: number;
  tabId?: number;
  durationMs?: number;
}

let pending = Promise.resolve();

function sanitize(value: unknown): IOpeningDiagnostic | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Partial<IOpeningDiagnostic>;
  if (
    !STAGES.includes(input.stage as PopupOpeningStage) ||
    typeof input.time !== "number" ||
    !Number.isFinite(input.time) ||
    input.time < 0
  )
    return;
  const record: IOpeningDiagnostic = { stage: input.stage!, time: input.time };
  if (Number.isSafeInteger(input.tabId) && input.tabId! >= 0)
    record.tabId = input.tabId;
  if (
    typeof input.durationMs === "number" &&
    Number.isFinite(input.durationMs) &&
    input.durationMs >= 0
  )
    record.durationMs = input.durationMs;
  return record;
}

/** Failure/recovery evidence only; callers never wait for this session write. */
export function recordPopupOpeningDiagnostic(
  stage: PopupOpeningStage,
  tabId?: number,
  durationMs?: number
): Promise<void> {
  const record = sanitize({ stage, time: Date.now(), tabId, durationMs });
  if (!record) return pending;
  pending = pending
    .then(async () => {
      if (typeof chrome === "undefined" || !chrome.storage?.session) return;
      const storage = chrome.storage.session;
      const saved = await storage.get(STORAGE_KEY);
      const existing: unknown = saved[STORAGE_KEY];
      const records = Array.isArray(existing)
        ? existing
            .slice(-MAX_RECORDS)
            .map(sanitize)
            .filter((value): value is IOpeningDiagnostic => Boolean(value))
        : [];
      await storage.set({
        [STORAGE_KEY]: [...records, record].slice(-MAX_RECORDS),
      });
    })
    .catch(() => {
      // Missing storage or a stopped worker cannot block opening or future writes.
    });
  return pending;
}
