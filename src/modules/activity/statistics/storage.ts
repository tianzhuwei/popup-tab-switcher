import type { ActivityDatabase, IActivityDatabase } from "../database";
import type { IActivityControl, IActivityUsage } from "../contracts";
import type { IFocusLedger } from "../focus/contracts";
import type { IHistoryImportState } from "../history/contracts";
import {
  aggregateBrowsingStatistics,
  statisticsWindow,
  STATISTICS_METADATA_LIMIT,
  STATISTICS_SCAN_LIMIT,
} from "./aggregation";
import type {
  IBrowsingStatistics,
  IBrowsingStatisticsRequest,
  IStatisticsHistoryAccess,
  IStatisticsFocusContext,
} from "./contracts";

/** A single bounded readonly snapshot; no maintenance or collection side effects. */
export async function readBrowsingStatistics(
  db: ActivityDatabase,
  request: IBrowsingStatisticsRequest,
  asOf: number,
  history: IStatisticsHistoryAccess,
  focusContext?: IStatisticsFocusContext | null
): Promise<IBrowsingStatistics> {
  const { from, to } = statisticsWindow(request, asOf);
  const tx = db.transaction([
    "meta",
    "events",
    "pages",
    "historyVisits",
    "historySummaries",
  ]);
  void tx.done.catch(() => {});
  try {
    const control = (await tx
      .objectStore("meta")
      .get("control")) as IActivityControl;
    const usage = (await tx.objectStore("meta").get("usage")) as IActivityUsage;
    const state = (await tx.objectStore("meta").get("historyImport")) as
      | IHistoryImportState
      | undefined;
    const focusLedger = (await tx.objectStore("meta").get("focusLedger")) as
      | IFocusLedger
      | undefined;
    // Durations ending exactly at asOf contain evidence before the endpoint.
    const eventRange = to > from ? IDBKeyRange.bound(from, to) : null;
    const range = to > from ? IDBKeyRange.bound(from, to, false, true) : null;
    const events: IActivityDatabase["events"]["value"][] = [];
    const visits: IActivityDatabase["historyVisits"]["value"][] = [];
    const truncated = { events: false, historyVisits: false, metadata: false };
    if (range) {
      let cursor = await tx
        .objectStore("events")
        .index("occurredAt")
        .openCursor(eventRange!, "prev");
      while (cursor && events.length < STATISTICS_SCAN_LIMIT) {
        events.push(cursor.value);
        cursor = await cursor.continue();
      }
      truncated.events = !!cursor;
      if (history.enabled && history.permission) {
        let visit = await tx
          .objectStore("historyVisits")
          .index("visitTime")
          .openCursor(range, "prev");
        while (visit && visits.length < STATISTICS_SCAN_LIMIT) {
          visits.push(visit.value);
          visit = await visit.continue();
        }
        truncated.historyVisits = !!visit;
      }
    }
    const pages = await tx
      .objectStore("pages")
      .getAll(undefined, STATISTICS_METADATA_LIMIT + 1);
    const summaries =
      history.enabled && history.permission
        ? await tx
            .objectStore("historySummaries")
            .getAll(undefined, STATISTICS_METADATA_LIMIT + 1)
        : [];
    truncated.metadata =
      pages.length > STATISTICS_METADATA_LIMIT ||
      summaries.length > STATISTICS_METADATA_LIMIT;
    // Counters are safe, bounded scalars; never return identities, keys or arbitrary meta.
    const evicted = Object.fromEntries(
      Object.entries(usage.evicted)
        .filter(
          ([key, value]) =>
            /^[a-zA-Z0-9_:-]{1,80}$/.test(key) &&
            Number.isSafeInteger(value) &&
            value >= 0
        )
        .slice(0, 64)
    );
    await tx.done;
    return aggregateBrowsingStatistics(
      {
        control,
        focusLedger,
        focusContext,
        events,
        visits,
        pages: pages.slice(0, STATISTICS_METADATA_LIMIT),
        summaries: summaries.slice(0, STATISTICS_METADATA_LIMIT),
        historyStatus:
          state?.dataEpoch === control.dataEpoch ? state.status : null,
        evicted,
        scanned: { events: events.length, historyVisits: visits.length },
        truncated,
      },
      request,
      asOf,
      history
    );
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* A completed readonly transaction needs no abort. */
    }
    await tx.done.catch(() => {});
    throw error;
  }
}
