import type {
  IActivityControl,
  IActivityLimits,
  IActivityUsage,
  ICollectionToken,
} from "../contracts";
import {
  ActivityDatabase,
  ActivityStorageError,
  ActivityTransaction,
  ISizedRecord,
  logicalBytes,
} from "../database";
import {
  HISTORY_DAY,
  HISTORY_FEATURE_VERSION,
  HISTORY_MAX_IMPORT_PAGES,
  HISTORY_MAX_PAGE_VISITS,
  HISTORY_SOURCE,
  IHistoryImportState,
  IHistoryPageImport,
  IHistoryPageSummary,
  IHistoryStorageStatus,
  IHistorySummary,
  IHistoryVisit,
} from "./contracts";

const HISTORY_STORES = ["historyVisits", "historySummaries", "meta"] as const;
const TRANSITIONS = new Set([
  "link",
  "typed",
  "auto_bookmark",
  "auto_subframe",
  "manual_subframe",
  "generated",
  "auto_toplevel",
  "form_submit",
  "reload",
  "keyword",
  "keyword_generated",
  "unknown",
]);

function finiteTime(value: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}
function identifier(value: string): boolean {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,180}$/.test(value);
}
function invalid(): never {
  throw new ActivityStorageError("invalid_record");
}
function validatePage(page: IHistoryPageImport): IHistoryPageImport {
  if (
    !page ||
    !identifier(page.pageKey) ||
    page.identityVersion !== "1" ||
    typeof page.title !== "string" ||
    page.title.length > 180 ||
    typeof page.domain !== "string" ||
    page.domain.length > 253 ||
    !/^[a-z0-9.-]+$/i.test(page.domain) ||
    !page.domain.includes(".") ||
    !finiteTime(page.from) ||
    page.from % HISTORY_DAY !== 0 ||
    !finiteTime(page.to) ||
    page.to <= page.from ||
    page.to - page.from > 31 * HISTORY_DAY ||
    !finiteTime(page.importedAt) ||
    page.importedAt < page.to ||
    !Array.isArray(page.visits) ||
    page.visits.length > HISTORY_MAX_PAGE_VISITS
  )
    invalid();
  const visits = new Map<string, IHistoryPageImport["visits"][number]>();
  for (const visit of page.visits) {
    if (
      !visit ||
      !identifier(visit.visitId) ||
      !finiteTime(visit.visitTime) ||
      visit.visitTime < page.from ||
      visit.visitTime >= page.to ||
      visit.isLocal !== true ||
      !TRANSITIONS.has(visit.transition)
    )
      invalid();
    const previous = visits.get(visit.visitId);
    if (previous && JSON.stringify(previous) !== JSON.stringify(visit))
      throw new ActivityStorageError("conflict");
    visits.set(visit.visitId, {
      visitId: visit.visitId,
      visitTime: visit.visitTime,
      transition: visit.transition,
      isLocal: true,
    });
  }
  return {
    pageKey: page.pageKey,
    identityVersion: page.identityVersion,
    title: page.title,
    domain: page.domain,
    from: page.from,
    to: page.to,
    importedAt: page.importedAt,
    visits: [...visits.values()],
  };
}
function sized<T>(record: T): T & ISizedRecord {
  return { ...record, __bytes: logicalBytes(record) };
}
async function current(
  tx: ActivityTransaction,
  token: ICollectionToken,
  requireEnabled = false
): Promise<boolean> {
  const control = (await tx
    .objectStore("meta")
    .get("control")) as IActivityControl;
  return (
    control.dataEpoch === token.dataEpoch &&
    control.collectionRevision === token.collectionRevision &&
    (!requireEnabled || control.collectionEnabled)
  );
}
async function finish(
  tx: ActivityTransaction,
  usage: IActivityUsage,
  limits: IActivityLimits,
  now: number,
  protectedPageKey?: string
): Promise<void> {
  // Admission must rotate bounded history at its cap; cleanup cannot observe a
  // count above that cap after a write which rejects it. Live records are untouched.
  let remaining = HISTORY_MAX_PAGE_VISITS + 20;
  const overBytes = () => usage.logicalBytes > limits.maxBytes;
  async function trimVisits(countOnly: boolean): Promise<void> {
    if (
      usage.counts.historyVisits <= limits.maxHistoryVisits &&
      (countOnly || !overBytes())
    )
      return;
    let cursor = await tx
      .objectStore("historyVisits")
      .index("visitTime")
      .openCursor();
    while (
      cursor &&
      remaining > 0 &&
      (usage.counts.historyVisits > limits.maxHistoryVisits ||
        (!countOnly && overBytes()))
    ) {
      const reason =
        usage.counts.historyVisits > limits.maxHistoryVisits
          ? "historyVisits_count"
          : "history_bytes";
      usage.logicalBytes -= cursor.value.__bytes;
      usage.counts.historyVisits--;
      usage.evicted[reason] = (usage.evicted[reason] || 0) + 1;
      await cursor.delete();
      remaining--;
      cursor = await cursor.continue();
    }
  }
  async function trimSummaries(countOnly: boolean): Promise<void> {
    if (
      usage.counts.historySummaries <= limits.maxHistorySummaries &&
      (countOnly || !overBytes())
    )
      return;
    let cursor = await tx
      .objectStore("historySummaries")
      .index("updatedAt")
      .openCursor();
    while (
      cursor &&
      remaining > 0 &&
      (usage.counts.historySummaries > limits.maxHistorySummaries ||
        (!countOnly && overBytes()))
    ) {
      // Prefer the current authoritative aggregate over older page summaries,
      // including ties when several imports share the same wall-clock millisecond.
      if (
        cursor.primaryKey === protectedPageKey &&
        limits.maxHistorySummaries > 0
      ) {
        cursor = await cursor.continue();
        continue;
      }
      const reason =
        usage.counts.historySummaries > limits.maxHistorySummaries
          ? "historySummaries_count"
          : "history_bytes";
      usage.logicalBytes -= cursor.value.__bytes;
      usage.counts.historySummaries--;
      usage.evicted[reason] = (usage.evicted[reason] || 0) + 1;
      await cursor.delete();
      remaining--;
      cursor = await cursor.continue();
    }
  }
  await trimVisits(true);
  await trimSummaries(true);
  if (overBytes()) await trimVisits(false);
  if (overBytes()) await trimSummaries(false);
  if (
    usage.logicalBytes > limits.maxBytes ||
    usage.counts.historyVisits > limits.maxHistoryVisits ||
    usage.counts.historySummaries > limits.maxHistorySummaries
  )
    throw new ActivityStorageError("capacity");
  usage.updatedAt = now;
  usage.cleanupPending = true;
  await tx.objectStore("meta").put(usage);
  await tx.done;
}
async function abort(tx: ActivityTransaction, error: unknown): Promise<never> {
  try {
    tx.abort();
  } catch {}
  await tx.done.catch(() => {});
  if (error instanceof ActivityStorageError) throw error;
  throw new ActivityStorageError(
    error instanceof DOMException && error.name === "QuotaExceededError"
      ? "quota"
      : "unavailable"
  );
}
function transaction(db: ActivityDatabase): ActivityTransaction {
  const tx = db.transaction([...HISTORY_STORES], "readwrite");
  void tx.done.catch(() => {});
  return tx as ActivityTransaction;
}

/** Replace an authoritative window; raw-row eviction cannot duplicate summary counts. */
export async function replaceHistoryPage(
  db: ActivityDatabase,
  limits: IActivityLimits,
  now: number,
  token: ICollectionToken,
  input: IHistoryPageImport
): Promise<boolean> {
  const page = validatePage(input);
  token = {
    dataEpoch: token.dataEpoch,
    collectionRevision: token.collectionRevision,
  };
  const tx = transaction(db);
  try {
    if (!(await current(tx, token, true))) {
      await tx.done;
      return false;
    }
    const previous = await tx.objectStore("historySummaries").get(page.pageKey);
    if (
      previous &&
      (previous.availableAt > page.importedAt || previous.coverageTo > page.to)
    ) {
      await tx.done;
      return false;
    }
    const usage = (await tx.objectStore("meta").get("usage")) as IActivityUsage;
    const raw = tx.objectStore("historyVisits");
    const existing = await raw
      .index("pageTime")
      .getAll(
        IDBKeyRange.bound(
          [page.pageKey, page.from],
          [page.pageKey, page.to],
          false,
          true
        )
      );
    for (const record of existing) {
      await raw.delete(record.visitKey);
      usage.counts.historyVisits--;
      usage.logicalBytes -= record.__bytes;
    }
    const daily = new Map<
      number,
      { day: number; count: number; lastVisitTime: number }
    >();
    const cutoff =
      Math.floor(now / HISTORY_DAY) * HISTORY_DAY -
      limits.historySummaryAgeMs +
      HISTORY_DAY;
    for (const bucket of previous?.dailyVisits || []) {
      if (
        bucket.day >= cutoff &&
        (bucket.day < page.from || bucket.day >= page.to)
      )
        daily.set(bucket.day, { ...bucket });
    }
    for (const visit of page.visits) {
      const record: IHistoryVisit = {
        recordVersion: 1,
        ...token,
        createdAt: now,
        visitKey: `${HISTORY_SOURCE}:${visit.visitId}`,
        source: HISTORY_SOURCE,
        sourceVisitId: visit.visitId,
        pageKey: page.pageKey,
        visitTime: visit.visitTime,
        availableAt: page.importedAt,
        transition: visit.transition,
        isLocal: true,
      };
      const conflict = await raw.get(record.visitKey);
      if (
        conflict &&
        (conflict.pageKey !== page.pageKey ||
          conflict.visitTime !== visit.visitTime)
      )
        throw new ActivityStorageError("conflict");
      // A resumed import may finish after its original navigation window has aged.
      // Its summary remains useful, while raw evidence still obeys the 30-day bound.
      if (visit.visitTime >= now - limits.rawAgeMs) {
        const next = sized(record);
        if (next.__bytes > limits.maxRecordBytes) invalid();
        usage.logicalBytes += next.__bytes - (conflict?.__bytes || 0);
        if (!conflict) usage.counts.historyVisits++;
        await raw.put(next);
      }
      const day = Math.floor(visit.visitTime / HISTORY_DAY) * HISTORY_DAY;
      const bucket = daily.get(day) || {
        day,
        count: 0,
        lastVisitTime: visit.visitTime,
      };
      bucket.count++;
      bucket.lastVisitTime = Math.max(bucket.lastVisitTime, visit.visitTime);
      daily.set(day, bucket);
    }
    const summary: IHistoryPageSummary = {
      recordVersion: 1,
      ...token,
      createdAt: previous?.createdAt || now,
      pageKey: page.pageKey,
      source: HISTORY_SOURCE,
      featureVersion: HISTORY_FEATURE_VERSION,
      identityVersion: page.identityVersion,
      title: page.title,
      domain: page.domain,
      dailyVisits: [...daily.values()].sort((a, b) => a.day - b.day),
      firstVisitDay: daily.size ? Math.min(...daily.keys()) : null,
      coverageFrom: page.from,
      coverageTo: page.to,
      availableAt: page.importedAt,
      updatedAt: now,
    };
    const next = sized(summary);
    if (next.__bytes > limits.maxRecordBytes) invalid();
    usage.logicalBytes += next.__bytes - (previous?.__bytes || 0);
    if (!previous) usage.counts.historySummaries++;
    await tx.objectStore("historySummaries").put(next);
    await finish(tx, usage, limits, now, page.pageKey);
    return true;
  } catch (error) {
    return abort(tx, error);
  }
}

export async function getHistoryState(
  db: ActivityDatabase
): Promise<IHistoryImportState | null> {
  return (
    ((await db.get("meta", "historyImport")) as
      | IHistoryImportState
      | undefined) || null
  );
}
export async function setHistoryState(
  db: ActivityDatabase,
  limits: IActivityLimits,
  now: number,
  token: ICollectionToken,
  input: IHistoryImportState
): Promise<boolean> {
  if (
    !input ||
    input.key !== "historyImport" ||
    input.source !== HISTORY_SOURCE ||
    !["idle", "running", "complete", "paused", "partial", "error"].includes(
      input.status
    ) ||
    !finiteTime(input.from) ||
    !finiteTime(input.to) ||
    input.to < input.from ||
    !finiteTime(input.updatedAt) ||
    !Array.isArray(input.processedPageIds) ||
    input.processedPageIds.length > HISTORY_MAX_IMPORT_PAGES ||
    !input.processedPageIds.every(identifier) ||
    ![
      input.cursor,
      input.pagesProcessed,
      input.visitsImported,
      input.pagesSkipped,
    ].every((value) => Number.isSafeInteger(value) && value >= 0) ||
    typeof input.truncated !== "boolean" ||
    (input.lastError !== null && !/^[a-z_]{1,80}$/.test(input.lastError)) ||
    input.dataEpoch !== token.dataEpoch ||
    input.collectionRevision !== token.collectionRevision
  )
    invalid();
  token = {
    dataEpoch: token.dataEpoch,
    collectionRevision: token.collectionRevision,
  };
  const state: IHistoryImportState = {
    key: "historyImport",
    source: HISTORY_SOURCE,
    ...token,
    status: input.status,
    from: input.from,
    to: input.to,
    cursor: input.cursor,
    processedPageIds: [...new Set(input.processedPageIds)],
    pagesProcessed: input.pagesProcessed,
    visitsImported: input.visitsImported,
    pagesSkipped: input.pagesSkipped,
    truncated: input.truncated,
    updatedAt: input.updatedAt,
    lastError: input.lastError,
  };
  if (logicalBytes(state) > limits.maxRecordBytes) invalid();
  const tx = transaction(db);
  try {
    if (!(await current(tx, token))) {
      await tx.done;
      return false;
    }
    const previous = (await tx.objectStore("meta").get("historyImport")) as
      | IHistoryImportState
      | undefined;
    // A delayed checkpoint cannot replace newer progress from the same job.
    if (
      previous &&
      previous.from === state.from &&
      previous.to === state.to &&
      previous.updatedAt > state.updatedAt
    ) {
      await tx.done;
      return false;
    }
    const usage = (await tx.objectStore("meta").get("usage")) as IActivityUsage;
    usage.logicalBytes +=
      logicalBytes(state) - (previous ? logicalBytes(previous) : 0);
    await tx.objectStore("meta").put(state);
    await finish(tx, usage, limits, now);
    return true;
  } catch (error) {
    return abort(tx, error);
  }
}

export async function deleteHistoryPages(
  db: ActivityDatabase,
  limits: IActivityLimits,
  now: number,
  token: ICollectionToken,
  pageKeys: string[] | null
): Promise<boolean> {
  if (
    pageKeys &&
    (pageKeys.length > HISTORY_MAX_IMPORT_PAGES || !pageKeys.every(identifier))
  )
    invalid();
  pageKeys = pageKeys && [...new Set(pageKeys)];
  token = {
    dataEpoch: token.dataEpoch,
    collectionRevision: token.collectionRevision,
  };
  const tx = transaction(db);
  try {
    if (!(await current(tx, token))) {
      await tx.done;
      return false;
    }
    const usage = (await tx.objectStore("meta").get("usage")) as IActivityUsage;
    if (!pageKeys) {
      for (const store of ["historyVisits", "historySummaries"] as const) {
        const records = await tx.objectStore(store).getAll();
        for (const record of records) usage.logicalBytes -= record.__bytes;
        usage.counts[store] = 0;
        await tx.objectStore(store).clear();
      }
      const state = await tx.objectStore("meta").get("historyImport");
      if (state) usage.logicalBytes -= logicalBytes(state);
      await tx.objectStore("meta").delete("historyImport");
    } else {
      for (const pageKey of pageKeys) {
        const records = await tx
          .objectStore("historyVisits")
          .index("pageTime")
          .getAll(
            IDBKeyRange.bound([pageKey, 0], [pageKey, Number.MAX_SAFE_INTEGER])
          );
        for (const record of records) {
          await tx.objectStore("historyVisits").delete(record.visitKey);
          usage.logicalBytes -= record.__bytes;
          usage.counts.historyVisits--;
        }
        const summary = await tx.objectStore("historySummaries").get(pageKey);
        if (summary) {
          await tx.objectStore("historySummaries").delete(pageKey);
          usage.logicalBytes -= summary.__bytes;
          usage.counts.historySummaries--;
        }
      }
    }
    usage.logicalBytes = Math.max(0, usage.logicalBytes);
    await finish(tx, usage, limits, now);
    return true;
  } catch (error) {
    return abort(tx, error);
  }
}

export async function getHistorySummary(
  db: ActivityDatabase,
  limits: IActivityLimits,
  pageKey: string,
  asOf: number
): Promise<IHistorySummary | null> {
  if (!identifier(pageKey) || !finiteTime(asOf)) invalid();
  const record = await db.get("historySummaries", pageKey);
  if (!record || record.availableAt > asOf) return null;
  const { __bytes, __mergedIds, ...summary } = record;
  const today = Math.floor(asOf / HISTORY_DAY) * HISTORY_DAY;
  const buckets = summary.dailyVisits.filter(
    (b) =>
      b.day >= today - limits.historySummaryAgeMs + HISTORY_DAY &&
      b.day <= today
  );
  return {
    ...summary,
    dailyVisits: buckets,
    asOf,
    visits7d: buckets
      .filter((b) => b.day >= today - 6 * HISTORY_DAY)
      .reduce((s, b) => s + b.count, 0),
    visits30d: buckets
      .filter((b) => b.day >= today - 29 * HISTORY_DAY)
      .reduce((s, b) => s + b.count, 0),
    decayedVisits: buckets.reduce(
      (s, b) =>
        s + b.count * Math.pow(0.5, (today - b.day) / (14 * HISTORY_DAY)),
      0
    ),
    lastVisitTime: buckets.length
      ? Math.max(...buckets.map((b) => b.lastVisitTime))
      : null,
  };
}
export async function getHistoryStatus(
  db: ActivityDatabase,
  limits: IActivityLimits
): Promise<IHistoryStorageStatus> {
  const tx = db.transaction("meta");
  const usage = (await tx.store.get("usage")) as IActivityUsage;
  const state = (await tx.store.get("historyImport")) as
    | IHistoryImportState
    | undefined;
  await tx.done;
  const { processedPageIds, ...publicState } = state || {
    processedPageIds: [],
  };
  return {
    visits: usage.counts.historyVisits,
    summaries: usage.counts.historySummaries,
    state: state
      ? (publicState as Omit<IHistoryImportState, "processedPageIds">)
      : null,
    featureVersion: HISTORY_FEATURE_VERSION,
    rawRetentionDays: limits.rawAgeMs / HISTORY_DAY,
    summaryRetentionDays: limits.historySummaryAgeMs / HISTORY_DAY,
  };
}

/** Explicit Diagnostics sample; never enumerate the complete history store. */
export async function getHistorySummaries(
  db: ActivityDatabase,
  limits: IActivityLimits,
  count: number,
  asOf: number
): Promise<IHistorySummary[]> {
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 20 ||
    !finiteTime(asOf)
  )
    invalid();
  const tx = db.transaction("historySummaries");
  let cursor = await tx.store
    .index("updatedAt")
    .openKeyCursor(undefined, "prev");
  const keys: string[] = [];
  while (cursor && keys.length < count) {
    keys.push(cursor.primaryKey);
    cursor = await cursor.continue();
  }
  await tx.done;
  const result: IHistorySummary[] = [];
  for (const key of keys) {
    const summary = await getHistorySummary(db, limits, key, asOf);
    if (summary) result.push(summary);
  }
  return result;
}
