import assert from "assert";
import type {
  IChromeHistoryAdapter,
  IChromeHistoryVisit,
} from "../../../platform/chrome/history";
import type { IActivityControl } from "../contracts";
import type { IPageIdentity } from "../identity";
import {
  HISTORY_DAY,
  HISTORY_MAX_PAGE_VISITS,
  IHistoryImportState,
  IHistoryPageImport,
} from "./contracts";
import { HistoryImporter, IHistoryImportContext } from "./importer";

describe("Optional Chrome history import", () => {
  const now = Date.UTC(2026, 9, 23, 12);
  let control: IActivityControl;
  let permitted: boolean;
  let searchCalls: chrome.history.HistoryQuery[];
  let visitCalls: string[];
  let items: chrome.history.HistoryItem[];
  let visits: IChromeHistoryVisit[];
  let state: IHistoryImportState | null;
  let pages: IHistoryPageImport[];
  let deleted: string[];
  let clears: number;
  let revoked: number;
  let cleanupFailures: number;
  let visited: (item: chrome.history.HistoryItem) => void;
  let removed: (result: chrome.history.RemovedResult) => void;
  let permissionRemoved: () => void;
  let adapter: IChromeHistoryAdapter;
  let context: IHistoryImportContext;
  let importer: HistoryImporter;

  const item = (id = "1"): chrome.history.HistoryItem => ({
    id,
    url: `https://site${id}.example/page?private=value`,
    title: "Page",
    visitCount: 999,
  });
  const visit = (
    visitId: string,
    visitTime = now - HISTORY_DAY,
    isLocal: boolean | undefined = true
  ): IChromeHistoryVisit => ({
    id: "1",
    visitId,
    visitTime,
    referringVisitId: "0",
    transition: "link",
    isLocal,
  });

  function createImporter(): HistoryImporter {
    return new HistoryImporter({
      adapter,
      getContext: async () => context,
      now: () => now,
      onPermissionRevoked: async () => {
        revoked++;
      },
      onCleanupFailed: async () => {
        cleanupFailures++;
      },
    });
  }

  beforeEach(() => {
    control = {
      key: "control",
      schemaVersion: 1,
      collectionEnabled: true,
      collectionRevision: 1,
      dataEpoch: "epoch",
      identityVersion: "1",
      createdAt: now,
      updatedAt: now,
      observationSeq: 0,
    };
    permitted = true;
    state = null;
    items = [item()];
    visits = [visit("1")];
    searchCalls = [];
    visitCalls = [];
    pages = [];
    deleted = [];
    clears = revoked = cleanupFailures = 0;
    adapter = {
      hasPermission: async () => permitted,
      search: async (query) => {
        searchCalls.push(query);
        return items;
      },
      getVisits: async (url) => {
        visitCalls.push(url);
        return visits;
      },
      onVisited: (listener) => {
        visited = listener;
        return () => {};
      },
      onRemoved: (listener) => {
        removed = listener;
        return () => {};
      },
      onPermissionRemoved: (listener) => {
        permissionRemoved = listener;
        return () => {};
      },
    };
    context = {
      control,
      identity: {
        identify: async (tab, token) => {
          if (!tab.url || tab.url.startsWith("file:")) return null;
          const domain = new URL(tab.url).hostname;
          return {
            ...token,
            pageKey: `page:${domain}`,
            identityVersion: "1",
            title: tab.title || "",
            domain,
          } as IPageIdentity;
        },
      },
      repository: {
        getHistoryState: async () =>
          state ? JSON.parse(JSON.stringify(state)) : null,
        setHistoryState: async (_token, value) => {
          state = JSON.parse(JSON.stringify(value));
          return true;
        },
        replaceHistoryPage: async (_token, page) => {
          pages.push(page);
          return true;
        },
        deleteHistoryPages: async (_token, keys) => {
          deleted.push(...keys);
          return true;
        },
        clearHistoryData: async () => {
          clears++;
          pages = [];
          state = null;
          return true;
        },
      },
    };
    importer = createImporter();
    importer.initialize();
  });

  afterEach(() => importer.dispose());

  it("does not read history until enabled, permitted, and collection is ready", async () => {
    assert.strictEqual(await importer.resume(), null);
    visited(item());
    await importer.whenIdle();
    assert.strictEqual(searchCalls.length, 0);
    importer.setEnabled(true);
    control.collectionEnabled = false;
    assert.strictEqual(await importer.resume(), null);
    assert.strictEqual(searchCalls.length, 0);
    control.collectionEnabled = true;
    permitted = false;
    assert.strictEqual(await importer.resume(), null);
    assert.strictEqual(searchCalls.length, 0);
    assert.strictEqual(visitCalls.length, 0);
    assert.strictEqual(clears, 1);
    assert.strictEqual(revoked, 1);
  });

  it("filters actual visit timestamps and local origin, and persists no URL", async () => {
    visits = [
      visit("old", now - 40 * HISTORY_DAY),
      visit("future", now + 1),
      visit("boundary", now),
      visit("sync", now - HISTORY_DAY, false),
      { ...visit("unknown-old", now - 40 * HISTORY_DAY), isLocal: undefined },
      visit("good", now - HISTORY_DAY + 0.5),
      visit("good", now - HISTORY_DAY + 0.5),
    ];
    importer.setEnabled(true);
    const result = await importer.resume();
    assert.strictEqual(result?.status, "complete");
    assert.strictEqual(result?.visitsImported, 1);
    assert.strictEqual(searchCalls[0].startTime! % HISTORY_DAY, 0);
    assert.strictEqual(searchCalls[0].endTime, now);
    assert.strictEqual(searchCalls[0].maxResults, 501);
    assert.deepStrictEqual(
      pages[0].visits.map((v) => v.visitId),
      ["good"]
    );
    assert(!JSON.stringify(pages).includes("private=value"));
    assert(!JSON.stringify(state).includes("https://"));
  });

  it("keeps existing summaries when locality or timestamps are unknown", async () => {
    importer.setEnabled(true);
    await importer.resume();
    assert.strictEqual(pages.length, 1);
    const unknownVisits: IChromeHistoryVisit[] = [
      { ...visit("unknown-locality"), isLocal: undefined },
      { ...visit("missing-time"), visitTime: undefined },
      { ...visit("invalid-time"), visitTime: NaN },
      { ...visit("negative-time"), visitTime: -1 },
    ];
    for (const unknown of unknownVisits) {
      visits = [unknown];
      const result = await importer.resume();
      assert.strictEqual(result?.status, "partial");
      assert.strictEqual(result?.pagesSkipped, 1);
      assert.strictEqual(result?.truncated, true);
      assert.strictEqual(pages.length, 1);
    }
    // A known synced visit is deliberately excluded even without a timestamp.
    visits = [{ ...visit("synced", now, false), visitTime: undefined }];
    const result = await importer.resume();
    assert.strictEqual(result?.status, "complete");
    assert.strictEqual(pages.length, 2);
    assert.deepStrictEqual(pages[1].visits, []);
  });

  it("skips oversized page windows instead of writing misleading partial counts", async () => {
    visits = Array.from({ length: HISTORY_MAX_PAGE_VISITS + 1 }, (_, n) =>
      visit(String(n))
    );
    importer.setEnabled(true);
    const result = await importer.resume();
    assert.strictEqual(result?.status, "partial");
    assert.strictEqual(result?.pagesSkipped, 1);
    assert.strictEqual(result?.truncated, true);
    assert.strictEqual(pages.length, 0);
  });

  it("preserves a bounded cursor across workers and continues without recounting pages", async () => {
    items = Array.from({ length: 25 }, (_, n) => item(String(n)));
    importer.setEnabled(true);
    const first = await importer.resume();
    assert.strictEqual(first?.status, "running");
    assert.strictEqual(first?.cursor, 20);
    assert.strictEqual(pages.length, 20);
    importer.dispose();
    context.control = {
      ...control,
      collectionRevision: control.collectionRevision + 2,
    };
    importer = createImporter();
    importer.initialize();
    importer.setEnabled(true);
    const second = await importer.resume();
    assert.strictEqual(
      second?.collectionRevision,
      context.control.collectionRevision
    );
    assert.strictEqual(second?.status, "complete");
    assert.strictEqual(second?.cursor, 25);
    assert.strictEqual(second?.pagesProcessed, 25);
    assert.strictEqual(pages.length, 25);
    assert.strictEqual(new Set(pages.map((p) => p.pageKey)).size, 25);
  });

  it("does not resume checkpoints from a cleared data epoch", async () => {
    items = Array.from({ length: 25 }, (_, n) => item(String(n)));
    importer.setEnabled(true);
    await importer.resume();
    assert.strictEqual(state!.cursor, 20);
    context.control = {
      ...control,
      dataEpoch: "new-epoch",
      collectionRevision: 2,
    };
    const fresh = await importer.resume();
    assert.strictEqual(fresh?.dataEpoch, "new-epoch");
    assert.strictEqual(fresh?.cursor, 20);
    assert.strictEqual(pages.length, 40);
  });

  it("advances one pending bulk batch after a live visit, then stops without polling", async () => {
    items = Array.from({ length: 45 }, (_, n) => item(String(n)));
    importer.setEnabled(true);
    await importer.resume();
    assert.strictEqual(state!.cursor, 20);
    visited(item("100"));
    await importer.whenIdle();
    assert.strictEqual(state!.cursor, 40);
    assert.strictEqual(state!.status, "running");
    assert.strictEqual(searchCalls.length, 2);
    assert.strictEqual(pages.length, 41);
    await importer.whenIdle();
    assert.strictEqual(searchCalls.length, 2);
    visited(item("101"));
    await importer.whenIdle();
    assert.strictEqual(state!.cursor, 45);
    assert.strictEqual(state!.status, "complete");
    assert.strictEqual(searchCalls.length, 3);
    visited(item("102"));
    await importer.whenIdle();
    assert.strictEqual(searchCalls.length, 3);
    assert.strictEqual(pages[pages.length - 1].domain, "site102.example");
  });

  it("reports the source cap instead of claiming complete coverage", async () => {
    items = Array.from({ length: 501 }, (_, n) => item(String(n)));
    importer.setEnabled(true);
    let result = await importer.resume();
    for (let n = 1; n < 25; n++) result = await importer.resume();
    assert.strictEqual(result?.status, "partial");
    assert.strictEqual(result?.truncated, true);
    assert.strictEqual(result?.processedPageIds.length, 500);
    assert.strictEqual(pages.length, 500);
  });

  it("treats excluded pages as intentional omissions without querying their visits", async () => {
    items = [{ ...item(), url: "file:///private/local-file" }];
    importer.setEnabled(true);
    const result = await importer.resume();
    assert.strictEqual(result?.status, "complete");
    assert.strictEqual(result?.pagesSkipped, 1);
    assert.strictEqual(result?.truncated, false);
    assert.strictEqual(visitCalls.length, 0);
  });

  it("invalidates an in-flight browser response on disable and clear", async () => {
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    const waiting = new Promise<void>((resolve) => (release = resolve));
    adapter.getVisits = async () => {
      started();
      await waiting;
      return visits;
    };
    importer.setEnabled(true);
    const running = importer.resume();
    await starting;
    const clearing = importer.clear();
    release();
    assert.strictEqual(await running, null);
    await clearing;
    assert.strictEqual(pages.length, 0);
    assert.strictEqual(state, null);
    assert.strictEqual(await importer.resume(), null);
  });

  it("starts a fresh generation when reenabled before an old response settles", async () => {
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let requests = 0;
    adapter.getVisits = async () => {
      if (++requests === 1) {
        started();
        await waiting;
      }
      return visits;
    };
    importer.setEnabled(true);
    const old = importer.resume();
    await starting;
    importer.setEnabled(false);
    importer.setEnabled(true);
    const fresh = importer.resume();
    assert.notStrictEqual(fresh, old);
    release();
    assert.strictEqual(await old, null);
    assert.strictEqual((await fresh)?.status, "complete");
    assert.strictEqual(pages.length, 1);
  });

  it("refreshes a visited page without searching or importing unrelated pages", async () => {
    importer.setEnabled(true);
    visited(item("2"));
    visited(item("2"));
    await importer.whenIdle();
    assert.strictEqual(searchCalls.length, 0);
    assert.strictEqual(visitCalls.length, 1);
    assert.strictEqual(pages.length, 1);
    assert.strictEqual(pages[0].domain, "site2.example");
  });

  it("includes a live visit reported in the current millisecond", async () => {
    visits = [visit("current", now)];
    importer.setEnabled(true);
    visited(item());
    await importer.whenIdle();
    assert.strictEqual(pages.length, 1);
    assert.strictEqual(pages[0].to, now + 1);
    assert.deepStrictEqual(
      pages[0].visits.map((v) => v.visitId),
      ["current"]
    );
  });

  it("coalesces visits during a pending page read into one follow-up refresh", async () => {
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    adapter.getVisits = async () => {
      const snapshot = visits.slice();
      if (++reads === 1) {
        started();
        await waiting;
      }
      return snapshot;
    };
    importer.setEnabled(true);
    visited(item());
    await starting;
    visits = [visit("1"), visit("2", now)];
    visited(item());
    visited(item());
    release();
    await importer.whenIdle();
    assert.strictEqual(reads, 2);
    assert.strictEqual(pages.length, 2);
    assert.deepStrictEqual(
      pages[1].visits.map((v) => v.visitId),
      ["1", "2"]
    );
    assert.strictEqual(searchCalls.length, 0);
  });

  it("discards a dirty live refresh when its generation is cleared", async () => {
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    const waiting = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    adapter.getVisits = async () => {
      reads++;
      started();
      await waiting;
      return visits;
    };
    importer.setEnabled(true);
    visited(item());
    await starting;
    visited(item());
    const clearing = importer.clear();
    release();
    await clearing;
    await importer.whenIdle();
    assert.strictEqual(reads, 1);
    assert.strictEqual(pages.length, 0);
    assert.strictEqual(clears, 1);
  });

  it("deletes copied pages after invalidating a pending import response", async () => {
    let release!: () => void;
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    const waiting = new Promise<void>((resolve) => (release = resolve));
    adapter.getVisits = async () => {
      started();
      await waiting;
      return visits;
    };
    importer.setEnabled(true);
    const running = importer.resume();
    await starting;
    removed({ allHistory: false, urls: [item().url!] });
    release();
    await running;
    await importer.whenIdle();
    assert.strictEqual(pages.length, 0);
    assert.deepStrictEqual(deleted, ["page:site1.example"]);
  });

  it("clears copied history and disables further reads after permission revocation", async () => {
    importer.setEnabled(true);
    await importer.resume();
    assert.strictEqual(pages.length, 1);
    permissionRemoved();
    await importer.whenIdle();
    await Promise.resolve();
    assert.strictEqual(pages.length, 0);
    assert.strictEqual(state, null);
    assert.strictEqual(revoked, 1);
    const reads = searchCalls.length;
    assert.strictEqual(await importer.resume(), null);
    assert.strictEqual(searchCalls.length, reads);
  });

  it("retries stale clear tokens instead of reporting an ignored delete as success", async () => {
    const revisions: number[] = [];
    context.repository.clearHistoryData = async (token) => {
      revisions.push(token.collectionRevision);
      if (revisions.length === 1) {
        context.control = { ...control, collectionRevision: 2 };
        return false;
      }
      return true;
    };
    await importer.clear();
    assert.deepStrictEqual(revisions, [1, 2]);
  });

  it("forgets copied evidence conservatively when a paused identity cannot be matched", async () => {
    context.identity.identify = async () => null;
    removed({ allHistory: false, urls: [item().url!] });
    await importer.whenIdle();
    assert.strictEqual(clears, 1);
    assert.deepStrictEqual(deleted, []);
  });

  it("notifies the coordinator to persist disable even when revoked-data cleanup fails", async () => {
    context.repository.clearHistoryData = async () => {
      throw new Error("storage unavailable");
    };
    importer.setEnabled(true);
    permissionRemoved();
    await importer.whenIdle();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(revoked, 1);
    assert.strictEqual(await importer.resume(), null);
  });

  it("stops reads and notifies the coordinator when browser-history deletion cleanup fails", async () => {
    context.repository.deleteHistoryPages = async () => {
      throw new Error("storage unavailable");
    };
    importer.setEnabled(true);
    removed({ allHistory: false, urls: [item().url!] });
    await importer.whenIdle();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(cleanupFailures, 1);
    assert.strictEqual(revoked, 0);
    assert.strictEqual(await importer.resume(), null);
    assert.strictEqual(searchCalls.length, 0);
  });

  it("records generic errors and resumes a failed job from its checkpoint", async () => {
    let calls = 0;
    items = [item("1"), item("2")];
    adapter.getVisits = async () => {
      if (++calls === 2) throw new Error("https://private-page/?secret=value");
      return visits;
    };
    importer.setEnabled(true);
    assert.strictEqual(await importer.resume(), null);
    assert.strictEqual(state!.status, "error");
    assert.strictEqual(state!.lastError, "history_import_failed");
    assert.strictEqual(state!.cursor, 1);
    assert(!JSON.stringify(state).includes("private-page"));
    const result = await importer.resume();
    assert.strictEqual(result?.status, "complete");
    assert.strictEqual(result?.cursor, 2);
    assert.strictEqual(pages.length, 2);
  });
});
