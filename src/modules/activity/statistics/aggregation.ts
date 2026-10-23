import type {
  IActivityControl,
  IBehaviorEvent,
  IPageRecord,
} from "../contracts";
import type { IHistoryPageSummary, IHistoryVisit } from "../history/contracts";
import type {
  IBrowsingDay,
  IBrowsingMetrics,
  IBrowsingSite,
  IBrowsingStatistics,
  IBrowsingStatisticsRequest,
  IStatisticsHistoryAccess,
  IStatisticsFocusContext,
} from "./contracts";
import { FOCUS_LEASE_MS } from "../focus/contracts";
import type { IFocusLedger } from "../focus/contracts";
import { ActivityStorageError } from "../database";

const DAY = 86_400_000;
export const STATISTICS_SCAN_LIMIT = 20_000;
export const STATISTICS_SITE_LIMIT = 200;
export const STATISTICS_METADATA_LIMIT = 1_000;

export interface IStatisticsSnapshot {
  control: IActivityControl;
  focusLedger?: IFocusLedger;
  focusContext?: IStatisticsFocusContext | null;
  events: IBehaviorEvent[];
  visits: IHistoryVisit[];
  pages: IPageRecord[];
  summaries: IHistoryPageSummary[];
  historyStatus: string | null;
  evicted: Record<string, number>;
  scanned: { events: number; historyVisits: number };
  truncated: { events: boolean; historyVisits: boolean; metadata: boolean };
}

/** Exactly N rolling 24-hour days; local dates label/split the trend only. */
export function statisticsWindow(
  request: IBrowsingStatisticsRequest,
  asOf: number
): { from: number; to: number; timeZone: string } {
  if (
    !request ||
    ![1, 7, 30].includes(request.days) ||
    !Number.isFinite(asOf) ||
    asOf < 0 ||
    (request.timeZone !== undefined &&
      (typeof request.timeZone !== "string" || request.timeZone.length > 100))
  )
    throw new ActivityStorageError("invalid_record");
  try {
    const timeZone = new Intl.DateTimeFormat("en-US", {
      timeZone: request.timeZone,
    }).resolvedOptions().timeZone;
    return { from: Math.max(0, asOf - request.days * DAY), to: asOf, timeZone };
  } catch {
    throw new ActivityStorageError("invalid_record");
  }
}

export function aggregateBrowsingStatistics(
  snapshot: IStatisticsSnapshot,
  request: IBrowsingStatisticsRequest,
  asOf: number,
  history: IStatisticsHistoryAccess
): IBrowsingStatistics {
  const { from, to, timeZone } = statisticsWindow(request, asOf);
  const useHistory = history.enabled && history.permission;
  const metrics = (): IBrowsingMetrics => ({
    activations: 0,
    historyVisits: useHistory ? 0 : null,
    focusedMs: null,
    knownIntervals: 0,
  });
  const daily = dailyBuckets(from, to, timeZone, metrics);
  const sites = new Map<string, IBrowsingSite>();
  const totals = { ...metrics(), siteCount: 0 };
  const unattributed = metrics();
  const domains = new Map<string, string>();
  const epoch = snapshot.control.dataEpoch;
  const ledger = snapshot.focusLedger;
  // The migration cutoff remains authoritative when a newer checkpoint commits
  // after the query clock was captured. Live-interval freshness is separate.
  const focusLedger =
    ledger &&
    ledger.key === "focusLedger" &&
    ledger.recordVersion === 1 &&
    ledger.dataEpoch === epoch &&
    Number.isFinite(ledger.trackingSinceAt) &&
    ledger.trackingSinceAt >= 0 &&
    ledger.trackingSinceAt <= asOf
      ? ledger
      : undefined;
  // Summaries provide a hostname fallback when page metadata has been evicted.
  for (const page of [
    ...(useHistory ? snapshot.summaries : []),
    ...snapshot.pages,
  ]) {
    if (
      page.dataEpoch === epoch &&
      page.createdAt <= asOf &&
      (!("availableAt" in page) || page.availableAt <= asOf) &&
      validDomain(page.domain)
    )
      domains.set(page.pageKey, page.domain);
  }
  function site(pageKey: string | null): IBrowsingMetrics {
    const domain = pageKey && domains.get(pageKey);
    if (!domain) return unattributed;
    let row = sites.get(domain);
    if (!row) {
      row = { domain, ...metrics() };
      sites.set(domain, row);
    }
    return row;
  }
  function increment(
    target: IBrowsingMetrics,
    kind: "activations" | "historyVisits"
  ) {
    if (kind === "activations") target.activations++;
    else if (target.historyVisits !== null) target.historyVisits++;
  }
  function duration(target: IBrowsingMetrics, ms: number) {
    target.focusedMs = (target.focusedMs || 0) + ms;
    target.knownIntervals++;
  }
  let oldestEventAt: number | null = null;
  let oldestHistoryAt: number | null = null;
  let unknownIntervals = 0;
  for (const event of snapshot.events) {
    if (
      event.dataEpoch !== epoch ||
      event.createdAt > asOf ||
      !Number.isFinite(event.occurredAt) ||
      event.occurredAt < from ||
      event.occurredAt > to
    )
      continue;
    oldestEventAt = Math.min(oldestEventAt ?? Infinity, event.occurredAt);
    if (event.kind === "activated" && event.occurredAt < to) {
      const row = site(event.pageKey);
      increment(row, "activations");
      increment(totals, "activations");
      const day = daily.find(
        (b) => event.occurredAt >= b.from && event.occurredAt < b.to
      );
      if (day) increment(day, "activations");
    }
    if (
      event.focusedDurationMs === null ||
      !Number.isFinite(event.focusedDurationMs) ||
      event.focusedDurationMs < 0 ||
      event.durationQuality !== "estimated" ||
      !event.previousPageKey
    ) {
      if (event.focusedDurationMs === null) unknownIntervals++;
      continue;
    }
    // Legacy event durations may overlap durable intervals after the upgrade.
    const start = Math.max(from, event.occurredAt - event.focusedDurationMs);
    const end = Math.min(
      event.occurredAt,
      event.kind === "focus_interval" ? to : focusLedger?.trackingSinceAt ?? to
    );
    if (
      start > end ||
      (start === end &&
        (event.focusedDurationMs !== 0 ||
          end >= to ||
          (focusLedger &&
            event.kind !== "focus_interval" &&
            end >= focusLedger.trackingSinceAt)))
    )
      continue;
    addDuration(site(event.previousPageKey), start, end);
  }
  let hasCurrentInterval = false;
  let hasLiveTail = false;
  const current = focusLedger?.current;
  if (
    focusLedger &&
    current &&
    Number.isFinite(focusLedger.observedAt) &&
    focusLedger.observedAt >= focusLedger.trackingSinceAt &&
    Number.isFinite(current.startedAt) &&
    Number.isFinite(current.confirmedThrough) &&
    current.startedAt >= focusLedger.trackingSinceAt &&
    current.startedAt <= current.confirmedThrough &&
    current.confirmedThrough <= focusLedger.observedAt
  ) {
    // A confirmed prefix is earned evidence, even if foreground verification fails.
    // Only a fresh verified owner can extend that prefix beyond its checkpoint.
    const context = snapshot.focusContext;
    const live =
      snapshot.control.collectionEnabled &&
      context &&
      context.dataEpoch === epoch &&
      context.collectionRevision === snapshot.control.collectionRevision &&
      focusLedger.collectionRevision === snapshot.control.collectionRevision &&
      context.runtimeSessionId === focusLedger.runtimeSessionId &&
      focusLedger.observedAt <= asOf &&
      current.confirmedThrough <= asOf &&
      asOf - focusLedger.observedAt <= FOCUS_LEASE_MS &&
      asOf - current.confirmedThrough <= FOCUS_LEASE_MS;
    const end = live ? to : Math.min(to, current.confirmedThrough);
    const start = Math.max(from, current.startedAt);
    if (start < end || (current.startedAt === end && end >= from)) {
      if (!domains.has(current.pageKey) && validDomain(current.domain))
        domains.set(current.pageKey, current.domain);
      addDuration(site(current.pageKey), start, end);
      hasCurrentInterval = true;
      hasLiveTail = !!live && end > current.confirmedThrough;
    }
  }
  function addDuration(row: IBrowsingMetrics, start: number, end: number) {
    duration(row, end - start);
    duration(totals, end - start);
    for (const day of daily) {
      const overlap = Math.min(end, day.to) - Math.max(start, day.from);
      if (overlap > 0) duration(day, overlap);
      else if (start === end && end >= day.from && end < day.to)
        duration(day, 0);
    }
  }

  if (useHistory) {
    for (const visit of snapshot.visits) {
      if (
        visit.dataEpoch !== epoch ||
        visit.createdAt > asOf ||
        visit.availableAt > asOf ||
        visit.source !== "chrome_history" ||
        visit.isLocal !== true ||
        !Number.isFinite(visit.visitTime) ||
        visit.visitTime < from ||
        visit.visitTime >= to
      )
        continue;
      oldestHistoryAt = Math.min(oldestHistoryAt ?? Infinity, visit.visitTime);
      increment(site(visit.pageKey), "historyVisits");
      increment(totals, "historyVisits");
      const day = daily.find(
        (b) => visit.visitTime >= b.from && visit.visitTime < b.to
      );
      if (day) increment(day, "historyVisits");
    }
  }
  const sortedSites = [...sites.values()].sort(
    (a, b) =>
      (b.focusedMs || 0) - (a.focusedMs || 0) ||
      b.activations - a.activations ||
      (b.historyVisits || 0) - (a.historyVisits || 0) ||
      a.domain.localeCompare(b.domain)
  );
  totals.siteCount = sortedSites.length;
  const reasons = [
    "observed_evidence_only",
    "foreground_time_estimated_no_idle_detection",
    focusLedger
      ? "unconfirmed_gaps_not_counted"
      : "open_and_worker_interrupted_intervals_not_counted",
    "collection_gaps_not_reconstructed",
  ];
  if (hasCurrentInterval) reasons.push("current_interval_confirmed");
  if (hasLiveTail) reasons.push("current_interval_live_tail");
  if (!snapshot.control.collectionEnabled) reasons.push("collection_disabled");
  if (!useHistory) reasons.push("history_unavailable");
  if (useHistory && snapshot.historyStatus !== "complete")
    reasons.push("history_import_incomplete");
  if (unknownIntervals) reasons.push("unknown_durations");
  if (
    Object.entries(snapshot.evicted).some(
      ([reason, count]) =>
        count > 0 &&
        /^(events_|pages_|historyVisits_|historySummaries_|bytes$)/.test(reason)
    )
  )
    reasons.push("retained_data_evicted");
  if (Object.values(snapshot.truncated).some(Boolean))
    reasons.push("scan_truncated");
  if (
    unattributed.activations ||
    unattributed.knownIntervals ||
    unattributed.historyVisits
  )
    reasons.push("missing_page_metadata");
  if (
    !snapshot.events.length &&
    !hasCurrentInterval &&
    (!useHistory || !snapshot.visits.length)
  )
    reasons.push("no_observations");
  return {
    dataEpoch: epoch,
    asOf,
    from,
    to,
    days: request.days,
    timeZone,
    sites: sortedSites.slice(0, STATISTICS_SITE_LIMIT),
    daily,
    totals,
    coverage: {
      partial: true,
      reasons,
      collectionEnabled: snapshot.control.collectionEnabled,
      historyEnabled: history.enabled,
      historyPermission: history.permission,
      historyStatus: snapshot.historyStatus,
      oldestEventAt,
      oldestHistoryAt,
      scanned: snapshot.scanned,
      truncated: {
        ...snapshot.truncated,
        sites: sortedSites.length > STATISTICS_SITE_LIMIT,
      },
      evicted: snapshot.evicted,
      unattributed,
    },
  };
}

function validDomain(domain: string): boolean {
  return (
    typeof domain === "string" &&
    domain.length <= 253 &&
    /^[a-z0-9.-]+$/.test(domain) &&
    domain.includes(".")
  );
}

function dailyBuckets(
  from: number,
  to: number,
  timeZone: string,
  metrics: () => IBrowsingMetrics
): IBrowsingDay[] {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const date = (time: number) => {
    const parts = format.formatToParts(time);
    return ["year", "month", "day"]
      .map((type) => parts.find((part) => part.type === type)!.value)
      .join("-");
  };
  const result: IBrowsingDay[] = [];
  let start = from;
  while (start < to) {
    const label = date(start);
    let end = Math.min(start + 3_600_000, to);
    while (end < to && date(end) === label) end = Math.min(end + 3_600_000, to);
    if (date(end - 1) !== label) {
      let low = Math.max(start, end - 3_600_000);
      let high = end;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (date(mid) === label) low = mid + 1;
        else high = mid;
      }
      end = low;
    }
    result.push({ date: label, from: start, to: end, ...metrics() });
    start = end;
  }
  return result;
}
