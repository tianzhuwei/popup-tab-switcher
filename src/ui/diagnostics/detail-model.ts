import type { IDiagnosticDetail } from "../../modules/activity/diagnostics/contracts";

export interface ITimelineEntry {
  at: number;
  label: string;
  description: string;
}

/** Only dated recorded evidence belongs on the timeline. Link state has no time. */
export function createDiagnosticTimeline(
  detail: IDiagnosticDetail
): ITimelineEntry[] {
  const decision = detail.decision;
  const entries: ITimelineEntry[] = [
    {
      at: decision.attemptedAt,
      label: "Opening attempted",
      description: `${decision.trigger} · ${decision.state}`,
    },
  ];
  if (decision.firstRenderedAt !== null)
    entries.push({
      at: decision.firstRenderedAt,
      label: "First render recorded",
      description: "Render receipt; visible rows are not measured.",
    });
  for (const prediction of detail.predictions) {
    entries.push({
      at: prediction.startedAt,
      label: "Prediction started",
      description: `${prediction.inferenceId} · ${prediction.source} · ${prediction.trigger}`,
    });
    if (prediction.finishedAt !== null)
      entries.push({
        at: prediction.finishedAt,
        label: `Prediction ${prediction.status}`,
        description: `${prediction.inferenceId}${
          prediction.errorCode ? ` · ${prediction.errorCode}` : ""
        }`,
      });
  }
  for (const presentation of detail.presentations) {
    entries.push({
      at: presentation.renderedAt,
      label: `Presentation ${presentation.displayRevision}`,
      description: `${presentation.reason} · ${presentation.rankingSource} · ${presentation.renderedCount} rendered rows`,
    });
    if (presentation.lockedAt !== null)
      entries.push({
        at: presentation.lockedAt,
        label: `Presentation ${presentation.displayRevision} locked`,
        description: presentation.lockReason || "Reason not recorded",
      });
  }
  if (detail.outcome) {
    const outcome = detail.outcome;
    if (outcome.requestedAt !== null)
      entries.push({
        at: outcome.requestedAt,
        label: "User intent recorded",
        description: `${outcome.kind} · ${
          outcome.confirmationMethod || outcome.reason
        }`,
      });
    if (outcome.activatedAt !== null && outcome.activationStatus === "observed")
      entries.push({
        at: outcome.activatedAt,
        label: "Chrome activation observed",
        description: outcome.activatedTabKey || "Target not recorded",
      });
    entries.push({
      at: outcome.endedAt,
      label: "Decision ended",
      description: `${outcome.kind} · ${outcome.reason}`,
    });
  } else if (decision.endedAt !== null) {
    entries.push({
      at: decision.endedAt,
      label: "Decision ended",
      description: "Outcome record is missing.",
    });
  }
  for (const log of detail.logs)
    entries.push({
      at: log.occurredAt,
      label: `${log.level}: ${log.code}`,
      description: `${log.component} · ${log.event}${
        log.repeatCount > 1 ? ` · ${log.repeatCount} occurrences` : ""
      }`,
    });
  return entries.sort((a, b) => a.at - b.at);
}

export function formatDate(at: number | null): string {
  return at === null
    ? "Not recorded"
    : new Date(at).toLocaleString(undefined, { hour12: false });
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "Unavailable";
  if (bytes < 1024) return `${bytes.toLocaleString()} B`;
  return `${(bytes / (bytes < 1024 * 1024 ? 1024 : 1024 * 1024)).toFixed(1)} ${
    bytes < 1024 * 1024 ? "KiB" : "MiB"
  }`;
}

export function formatProbability(value: number | undefined): string {
  return value === undefined ? "—" : `${(value * 100).toFixed(1)}%`;
}
