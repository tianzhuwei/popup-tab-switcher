import {
  createChromeHistoryAdapter,
  IChromeHistoryAdapter,
} from "../../../platform/chrome/history";
import type { IActivityControl } from "../contracts";
import type { ActivityIdentity } from "../identity";
import type { ActivityRepository } from "../repository";
import {
  HISTORY_DAY,
  HISTORY_MAX_IMPORT_PAGES,
  HISTORY_MAX_PAGE_VISITS,
  HISTORY_SOURCE,
  IHistoryImportState,
  IHistoryVisitInput,
} from "./contracts";

export interface IHistoryImportContext {
  control: IActivityControl;
  identity: Pick<ActivityIdentity, "identify">;
  repository: Pick<
    ActivityRepository,
    | "replaceHistoryPage"
    | "getHistoryState"
    | "setHistoryState"
    | "deleteHistoryPages"
    | "clearHistoryData"
  >;
}

interface IOptions {
  getContext: () => Promise<IHistoryImportContext | null>;
  adapter?: IChromeHistoryAdapter;
  now?: () => number;
  onPermissionRevoked?: () => Promise<void>;
  onCleanupFailed?: () => Promise<void>;
}

const MAX_PAGES_PER_BATCH = 20;
const MAX_PENDING_VISITS = 20;
const SOURCE_ID = /^[a-zA-Z0-9_.:-]{1,180}$/;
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
]);

/** Bounded, resumable navigation import. It never creates activation/decision labels. */
export class HistoryImporter {
  private adapter: IChromeHistoryAdapter;
  private now: () => number;
  private enabled = false;
  private generation = 0;
  private initialized = false;
  private historyListeners: (() => void)[] = [];
  private permissionListener?: () => void;
  private tail = Promise.resolve();
  private importing: Promise<IHistoryImportState | null> | null = null;
  private importingGeneration = -1;
  private pendingVisits = new Map<
    string,
    { item: chrome.history.HistoryItem; started: boolean; dirty: boolean }
  >();

  constructor(private options: IOptions) {
    this.adapter = options.adapter || createChromeHistoryAdapter();
    this.now = options.now || Date.now;
  }

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;
    // Register synchronously when Chrome exposes the optional API, so events
    // wake the worker. Permission is still checked before every history read.
    this.listenToHistory();
    this.permissionListener = this.adapter.onPermissionRemoved(() => {
      void this.clear()
        .catch(() => undefined)
        .then(() => this.options.onPermissionRevoked?.())
        .catch(() => undefined);
    });
  }

  dispose(): void {
    this.setEnabled(false);
    this.historyListeners.splice(0).forEach((remove) => remove());
    this.permissionListener?.();
    this.permissionListener = undefined;
    this.initialized = false;
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.generation++;
    this.pendingVisits.clear();
  }

  /** At most 20 pages per batch; startup, visits, or Continue can resume it. */
  resume(): Promise<IHistoryImportState | null> {
    if (!this.enabled) return Promise.resolve(null);
    if (this.importing && this.importingGeneration === this.generation)
      return this.importing;
    const generation = this.generation;
    this.importingGeneration = generation;
    const importing = this.enqueue(() => this.importBatch(generation));
    this.importing = importing;
    void importing.finally(() => {
      if (this.importing === importing) this.importing = null;
    });
    return importing;
  }

  /** Disable before awaiting: neither a pending API response nor a new visit can reimport. */
  clear(): Promise<void> {
    this.setEnabled(false);
    this.generation++;
    return this.enqueue(() => this.clearCopiedHistory());
  }

  async whenIdle(): Promise<void> {
    // Live visits can append one continuation while their own task settles.
    for (;;) {
      const tail = this.tail;
      await tail;
      if (tail === this.tail) return;
    }
  }

  private listenToHistory(): void {
    if (this.historyListeners.length) return;
    try {
      const visited = this.adapter.onVisited((item) => this.onVisited(item));
      try {
        const removed = this.adapter.onRemoved((result) => {
          // Invalidate reads immediately; deletion follows any write already in flight.
          this.generation++;
          this.pendingVisits.clear();
          void this.enqueue(() => this.removeCopiedPages(result)).catch(() => {
            this.setEnabled(false);
            // The coordinator persists disable and retries deletion on startup.
            // Invoke it outside this queue: it may itself enqueue clear().
            void this.options.onCleanupFailed?.().catch(() => undefined);
          });
        });
        this.historyListeners = [visited, removed];
      } catch {
        visited();
      }
    } catch {
      // Optional Chrome API namespaces may be absent before the first grant.
      // resume() registers again after checking the permission.
    }
  }

  private current(generation: number): boolean {
    return this.enabled && generation === this.generation;
  }

  private async context(
    generation: number
  ): Promise<IHistoryImportContext | null> {
    if (!this.current(generation)) return null;
    if (!(await this.adapter.hasPermission())) {
      if (this.current(generation)) {
        this.setEnabled(false);
        try {
          await this.clearCopiedHistory();
        } finally {
          // Do not await a coordinator that may itself enqueue clear().
          void this.options.onPermissionRevoked?.().catch(() => undefined);
        }
      }
      return null;
    }
    if (!this.current(generation)) return null;
    this.listenToHistory();
    const context = await this.options.getContext();
    return this.current(generation) && context?.control.collectionEnabled
      ? context
      : null;
  }

  private async importBatch(
    generation: number
  ): Promise<IHistoryImportState | null> {
    let context: IHistoryImportContext | null = null;
    let state: IHistoryImportState | null = null;
    try {
      context = await this.context(generation);
      if (!context) return null;
      const saved = await context.repository.getHistoryState();
      if (!this.current(generation)) return null;
      state =
        (saved?.status === "running" || saved?.status === "error") &&
        saved.dataEpoch === context.control.dataEpoch
          ? {
              ...saved,
              // Worker startup may pause then restore local collection. The
              // same-epoch job survives that token boundary; its writes use
              // the current revision. Explicit source clear removes the job.
              collectionRevision: context.control.collectionRevision,
              processedPageIds: saved.processedPageIds.slice(),
            }
          : this.newState(context.control);
      state.status = "running";
      state.lastError = null;
      if (!(await this.saveState(context, state, generation))) return null;
      const items = await this.adapter.search({
        text: "",
        startTime: state.from,
        endTime: state.to,
        maxResults: HISTORY_MAX_IMPORT_PAGES + 1,
      });
      if (!this.current(generation)) return null;
      state.truncated ||= items.length > HISTORY_MAX_IMPORT_PAGES;
      const processed = new Set(state.processedPageIds);
      const remaining = items
        .slice(0, HISTORY_MAX_IMPORT_PAGES)
        .filter((item) => !processed.has(item.id));
      let visited = 0;
      for (const item of remaining.slice(0, MAX_PAGES_PER_BATCH)) {
        if (!this.current(generation)) return null;
        const count = await this.importPage(
          context,
          item,
          state.from,
          state.to,
          generation
        );
        if (!this.current(generation)) return null;
        if (count === null || count === "excluded") {
          state.pagesSkipped++;
          if (count === null) state.truncated = true;
        } else {
          state.pagesProcessed++;
          state.visitsImported += count;
        }
        if (SOURCE_ID.test(item.id)) state.processedPageIds.push(item.id);
        else state.truncated = true;
        state.cursor++;
        visited++;
        state.updatedAt = this.now();
        if (!(await this.saveState(context, state, generation))) return null;
      }
      state.status =
        remaining.length > visited
          ? "running"
          : state.truncated
          ? "partial"
          : "complete";
      state.updatedAt = this.now();
      return (await this.saveState(context, state, generation)) ? state : null;
    } catch {
      if (context && state && this.current(generation)) {
        state.status = "error";
        state.lastError = "history_import_failed";
        state.updatedAt = this.now();
        try {
          await this.saveState(context, state, generation);
        } catch {
          // Diagnostics must not expose Chrome error strings or raw page data.
        }
      }
      return null;
    }
  }

  private newState(control: IActivityControl): IHistoryImportState {
    const to = this.now();
    return {
      key: "historyImport",
      source: HISTORY_SOURCE,
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      status: "running",
      from: Math.max(
        0,
        Math.floor(to / HISTORY_DAY) * HISTORY_DAY - 29 * HISTORY_DAY
      ),
      to,
      cursor: 0,
      processedPageIds: [],
      pagesProcessed: 0,
      visitsImported: 0,
      pagesSkipped: 0,
      truncated: false,
      updatedAt: to,
      lastError: null,
    };
  }

  private saveState(
    context: IHistoryImportContext,
    state: IHistoryImportState,
    generation: number
  ): Promise<boolean> {
    return this.current(generation)
      ? context.repository.setHistoryState(context.control, {
          ...state,
          processedPageIds: state.processedPageIds.slice(),
        })
      : Promise.resolve(false);
  }

  private async importPage(
    context: IHistoryImportContext,
    item: chrome.history.HistoryItem,
    from: number,
    to: number,
    generation: number
  ): Promise<number | "excluded" | null> {
    if (!item.url || !SOURCE_ID.test(item.id)) return null;
    const identity = await context.identity.identify(
      { url: item.url, title: item.title, incognito: false },
      context.control
    );
    if (!this.current(generation)) return null;
    if (!identity) return "excluded";
    const visits = await this.adapter.getVisits(item.url);
    if (!this.current(generation)) return null;
    const local: IHistoryVisitInput[] = [];
    const seen = new Set<string>();
    for (const visit of visits) {
      // Synced visits are explicitly outside this source. Unknown timestamps
      // or in-window locality make the local window incomplete: retain the
      // existing summary rather than overwriting it with an apparent zero.
      if (visit.isLocal === false) continue;
      if (
        typeof visit.visitTime !== "number" ||
        !Number.isFinite(visit.visitTime) ||
        visit.visitTime < 0 ||
        visit.visitTime > Number.MAX_SAFE_INTEGER
      )
        return null;
      if (visit.visitTime < from || visit.visitTime >= to) continue;
      if (visit.isLocal !== true) return null;
      // Reject a malformed local window rather than silently claiming completeness.
      if (!SOURCE_ID.test(visit.visitId)) return null;
      if (seen.has(visit.visitId)) continue;
      seen.add(visit.visitId);
      local.push({
        visitId: visit.visitId,
        visitTime: visit.visitTime,
        transition: TRANSITIONS.has(visit.transition)
          ? visit.transition
          : "unknown",
        isLocal: true,
      });
      if (local.length > HISTORY_MAX_PAGE_VISITS) return null;
    }
    if (!this.current(generation)) return null;
    const written = await context.repository.replaceHistoryPage(
      context.control,
      {
        pageKey: identity.pageKey,
        identityVersion: identity.identityVersion,
        title: identity.title,
        domain: identity.domain,
        from,
        to,
        importedAt: Math.max(to, this.now()),
        visits: local,
      }
    );
    return written ? local.length : null;
  }

  private onVisited(item: chrome.history.HistoryItem): void {
    if (!this.enabled || !item.url) return;
    const pending = this.pendingVisits.get(item.id);
    if (pending) {
      pending.item = item;
      // Events before the task starts share its read. Events during that read
      // need one later refresh because Chrome may already have taken a snapshot.
      if (pending.started) pending.dirty = true;
      return;
    }
    if (this.pendingVisits.size >= MAX_PENDING_VISITS) return;
    const generation = this.generation;
    const entry = { item, started: false, dirty: false };
    this.pendingVisits.set(item.id, entry);
    void this.enqueue(async () => {
      entry.started = true;
      try {
        const context = await this.context(generation);
        if (!context) return;
        const state = this.newState(context.control);
        // Live events can have the same millisecond as Date.now(). Keep the
        // exclusive historical-window contract while including that instant.
        const to = Math.min(Number.MAX_SAFE_INTEGER, state.to + 1);
        await this.importPage(context, entry.item, state.from, to, generation);
        if (!this.current(generation)) return;
        const saved = await context.repository.getHistoryState();
        if (
          this.current(generation) &&
          saved?.status === "running" &&
          saved.dataEpoch === context.control.dataEpoch
        ) {
          // Queue one bounded continuation after this visit task. Awaiting it
          // here would deadlock the same serialized queue. Completed jobs do
          // not start another full scan on each navigation.
          void this.resume();
        }
      } catch {
        // An explicit resume can retry; remote ranking and popup paths are independent.
      } finally {
        // An invalidated task must not remove a newer generation's pending page.
        if (this.pendingVisits.get(item.id) === entry) {
          this.pendingVisits.delete(item.id);
          if (entry.dirty && this.current(generation))
            this.onVisited(entry.item);
        }
      }
    });
  }

  private async clearCopiedHistory(): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const context = await this.options.getContext();
      if (!context) throw new Error("history_storage_unavailable");
      if (await context.repository.clearHistoryData(context.control)) return;
    }
    throw new Error("history_clear_stale");
  }

  private async removeCopiedPages(
    result: chrome.history.RemovedResult
  ): Promise<void> {
    if (result.allHistory || !result.urls?.length) {
      await this.clearCopiedHistory();
      return;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const context = await this.options.getContext();
      if (!context) throw new Error("history_storage_unavailable");
      const keys: string[] = [];
      let stale = false;
      for (const url of result.urls) {
        const identity = await context.identity.identify(
          { url, incognito: false },
          context.control
        );
        // A paused/cleared identity cannot safely be matched. Forget all copied
        // navigation evidence rather than retaining history the user removed.
        if (!identity) {
          await this.clearCopiedHistory();
          return;
        }
        keys.push(identity.pageKey);
        if (keys.length === 100) {
          if (
            !(await context.repository.deleteHistoryPages(
              context.control,
              keys.splice(0)
            ))
          ) {
            stale = true;
            break;
          }
        }
      }
      if (
        !stale &&
        (!keys.length ||
          (await context.repository.deleteHistoryPages(context.control, keys)))
      )
        return;
      // A pause/clear may advance the token while URL identities are signed.
      // Retry against a fresh token and HMAC identity; never acknowledge a stale delete.
    }
    throw new Error("history_clear_stale");
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}
