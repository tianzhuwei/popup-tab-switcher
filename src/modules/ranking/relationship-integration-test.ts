import assert from "assert";
import {
  createRankingPlan,
  IRankingInput,
  IRankingTabFeatures,
} from "./policy";
import { TabRelations, ITabRelationsState } from "./tab-relations";
import type { ITab } from "../tabs/contracts";
import {
  defaultSmartRankingConfig,
  defaultSmartRankingProviders,
} from "./config";
import * as inferenceRecorder from "../activity/inference-recorder";
import * as activityCollection from "../activity/collection";

interface IEvent {
  addListener(listener: (...args: unknown[]) => void): void;
  emit(...args: unknown[]): void;
}

interface ICapturedRequest {
  state: { candidates: (IRankingTabFeatures & { id: string })[] };
  questions: { next_tab: { criteria: Record<string, string> } };
}

function event(): IEvent {
  const listeners: ((...args: unknown[]) => void)[] = [];
  return {
    addListener: (listener) => {
      listeners.push(listener);
    },
    emit: (...args) => listeners.forEach((listener) => listener(...args)),
  };
}

function storage(values: Record<string, unknown>) {
  return {
    async get(keys: string | string[]) {
      return Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map((key) => [key, values[key]])
      );
    },
    async set(update: Record<string, unknown>) {
      Object.assign(values, update);
    },
    async remove(key: string) {
      delete values[key];
    },
    async setAccessLevel() {},
  };
}

describe("smart ranking relationship integration", () => {
  const originalChrome = globalThis.chrome;
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const originalStart = inferenceRecorder.startRankingInference;
  const originalFinish = inferenceRecorder.finishRankingInference;
  const originalCollection = activityCollection.setActivityCollectionEnabled;
  const originalSuspended = activityCollection.setActivityCollectionSuspended;
  const originalRevision = activityCollection.advanceActivityConfigRevision;
  let timers: ReturnType<typeof setTimeout>[];
  let tabs: ITab[];
  let session: Record<string, unknown>;
  let events: Record<string, IEvent>;
  let ranking: typeof import("./service");
  let requests: ICapturedRequest[];
  let local: Record<string, unknown>;
  let inferenceStarts: Parameters<typeof originalStart>[0][];
  let inferenceFinishes: Parameters<typeof originalFinish>[];
  const inferenceId = "11111111-1111-4111-8111-111111111111";

  function reloadWorker() {
    timers.forEach(clearTimeout);
    timers = [];
    events = Object.fromEntries(
      [
        "created",
        "activated",
        "updated",
        "removed",
        "replaced",
        "focus",
        "permissions",
      ].map((name) => [name, event()])
    );
    globalThis.chrome.tabs.onCreated =
      events.created as unknown as typeof chrome.tabs.onCreated;
    globalThis.chrome.tabs.onActivated =
      events.activated as unknown as typeof chrome.tabs.onActivated;
    globalThis.chrome.tabs.onUpdated =
      events.updated as unknown as typeof chrome.tabs.onUpdated;
    globalThis.chrome.tabs.onRemoved =
      events.removed as unknown as typeof chrome.tabs.onRemoved;
    globalThis.chrome.tabs.onReplaced =
      events.replaced as unknown as typeof chrome.tabs.onReplaced;
    globalThis.chrome.windows.onFocusChanged =
      events.focus as unknown as typeof chrome.windows.onFocusChanged;
    globalThis.chrome.permissions.onRemoved =
      events.permissions as unknown as typeof chrome.permissions.onRemoved;
    delete require.cache[require.resolve("./service")];
    ranking = require("./service");
    ranking.initSmartRanking();
  }

  function activate(id: number) {
    tabs.forEach((tab) => {
      tab.active = tab.id === id;
    });
    events.activated.emit({ tabId: id, windowId: 1 });
  }

  function input(): IRankingInput {
    const active = tabs.find((tab) => tab.active)!;
    const recentTabs = [active, ...tabs.filter((tab) => tab !== active)];
    return {
      recentTabs,
      visibleTabs: recentTabs,
      activeTabId: active.id,
      previousTabId: recentTabs[1]?.id,
      pinnedTabIds: [],
      scope: "all",
    };
  }

  async function flush() {
    await ranking.getSmartRankingSnapshot(input());
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  beforeEach(() => {
    timers = [];
    requests = [];
    inferenceStarts = [];
    inferenceFinishes = [];
    Object.assign(inferenceRecorder, {
      startRankingInference: (start: Parameters<typeof originalStart>[0]) => {
        inferenceStarts.push(start);
        return inferenceId;
      },
      finishRankingInference: (...args: Parameters<typeof originalFinish>) => {
        inferenceFinishes.push(args);
      },
    });
    Object.assign(activityCollection, {
      setActivityCollectionEnabled: () => {},
      setActivityCollectionSuspended: () => {},
      advanceActivityConfigRevision: () => {},
    });
    tabs = [1, 2, 3].map(
      (id) =>
        ({
          id,
          windowId: 1,
          url: `https://example.com/${id}`,
          title: `Page ${id}`,
          active: id === 1,
          incognito: false,
          openerTabId: id === 1 ? undefined : id - 1,
        } as ITab)
    );
    session = {};
    local = {
      smartRankingConfig: {
        ...defaultSmartRankingConfig,
        enabled: true,
        apiKey: "test-key",
      },
    };
    globalThis.setTimeout = ((
      handler: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      const timer = originalSetTimeout(handler, delay, ...args);
      timers.push(timer);
      return timer;
    }) as typeof setTimeout;
    globalThis.chrome = {
      storage: { local: storage(local), session: storage(session) },
      tabs: {
        get: async (id: number) => ({ ...tabs.find((tab) => tab.id === id)! }),
        query: async (query: { active?: boolean }) =>
          tabs
            .filter((tab) => !query.active || tab.active)
            .map((tab) => ({ ...tab })),
      },
      windows: { get: async () => ({ focused: true }) },
      permissions: { contains: async () => true },
    } as unknown as typeof chrome;
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      requests.push(body);
      const ids = Object.keys(body.questions.next_tab.criteria);
      return {
        ok: true,
        json: async () => ({
          answers: {
            next_tab: {
              type: "choice",
              probabilities: Object.fromEntries(
                ids.map((id) => [id, 1 / ids.length])
              ),
            },
          },
        }),
      } as Response;
    }) as typeof fetch;
    reloadWorker();
  });

  afterEach(() => {
    timers.forEach(clearTimeout);
    globalThis.setTimeout = originalSetTimeout;
    globalThis.fetch = originalFetch;
    globalThis.chrome = originalChrome;
    Object.assign(inferenceRecorder, {
      startRankingInference: originalStart,
      finishRankingInference: originalFinish,
    });
    Object.assign(activityCollection, {
      setActivityCollectionEnabled: originalCollection,
      setActivityCollectionSuspended: originalSuspended,
      advanceActivityConfigRevision: originalRevision,
    });
    delete require.cache[require.resolve("./service")];
  });

  it("preserves rapid activation order and sends lineage plus bidirectional switches to the model", async () => {
    activate(1);
    activate(2);
    activate(3);
    activate(2);
    await flush();
    await ranking.requestSmartRankingSnapshot(input());
    const candidates = requests[0].state.candidates;
    const child = candidates.find((candidate) => candidate.id === "tab_3")!;
    assert.strictEqual(child.relationshipToCurrent, "child");
    assert.strictEqual(child.openerDistance, 1);
    assert.strictEqual(child.tabVisits, 1);
    assert.strictEqual(child.transitionsFromCurrentTab, 1);
    assert.strictEqual(child.transitionsToCurrentTab, 1);
    assert.ok(session.smartRankingTabRelations);
  });

  it("records newly opened chains and preserves them through close and replacement events", async () => {
    activate(1);
    activate(3);
    const created = {
      ...tabs[2],
      id: 4,
      url: "https://example.com/4",
      openerTabId: 3,
      active: false,
    };
    // Keep a neutral previous row so parent and ancestor remain ordinary candidates.
    tabs.unshift({ ...tabs[0], id: 9, active: false, openerTabId: undefined });
    tabs.push(created);
    events.created.emit({ ...created });
    activate(4);
    await flush();
    tabs = tabs.filter((tab) => tab.id !== 2);
    events.removed.emit(2);
    tabs = tabs.map((tab) => (tab.id === 3 ? { ...tab, id: 30 } : tab));
    events.replaced.emit(30, 3);
    await flush();
    await ranking.requestSmartRankingSnapshot(input());
    const candidates = requests[0].state.candidates;
    const parent = candidates.find((candidate) => candidate.id === "tab_30")!;
    const ancestor = candidates.find((candidate) => candidate.id === "tab_1")!;
    assert.strictEqual(parent.relationshipToCurrent, "parent");
    assert.strictEqual(ancestor.relationshipToCurrent, "ancestor");
    assert.strictEqual(ancestor.openerDistance, 3);
    assert.ok(!candidates.some((candidate) => candidate.id === "tab_2"));
  });

  it("restores session evidence after worker restart without counting a duplicate activation", async () => {
    tabs.unshift({ ...tabs[0], id: 9, active: false, openerTabId: undefined });
    activate(1);
    activate(2);
    await flush();
    const visits = (
      session.smartRankingTabRelations as ITabRelationsState
    ).tabs.find((tab) => tab.id === 2)!.visits;
    reloadWorker();
    activate(2);
    await flush();
    assert.strictEqual(
      (session.smartRankingTabRelations as ITabRelationsState).tabs.find(
        (tab) => tab.id === 2
      )!.visits,
      visits
    );
    await ranking.requestSmartRankingSnapshot(input());
    assert.strictEqual(
      requests[0].state.candidates.find(
        (candidate) => candidate.id === "tab_1"
      )!.relationshipToCurrent,
      "parent"
    );
  });

  it("retains domain history while clearing session evidence and ignoring paused switches", async () => {
    activate(1);
    activate(2);
    await flush();
    const history = JSON.parse(JSON.stringify(local.smartRankingHistory));
    await ranking.saveSmartRankingConfig({
      ...defaultSmartRankingConfig,
      enabled: false,
    });
    activate(3);
    activate(1);
    await flush();
    assert.strictEqual(session.smartRankingTabRelations, undefined);
    assert.deepStrictEqual(local.smartRankingHistory, history);
    await ranking.saveSmartRankingConfig({
      ...defaultSmartRankingConfig,
      enabled: true,
      apiKey: "test-key",
    });
    await flush();
    await ranking.requestSmartRankingSnapshot(input());
    const candidate = requests[0].state.candidates.find(
      (item) => item.id === "tab_3"
    )!;
    assert.strictEqual(candidate.tabVisits, 0);
    assert.strictEqual(candidate.transitionsFromCurrentTab, 0);
    assert.strictEqual(candidate.minutesSinceTabVisit, null);
  });

  for (const provider of ["jev", "bailian"] as const) {
    it(`sends only ordinary choices to ${provider} and leaves the fixed section intact`, async () => {
      local.smartRankingConfig = {
        ...defaultSmartRankingConfig,
        ...defaultSmartRankingProviders[provider],
        provider,
        enabled: true,
        apiKey: "test-key",
      };
      reloadWorker();
      await flush();
      const previous = input();
      tabs.push(
        { ...tabs[2], id: 4, openerTabId: 1 },
        { ...tabs[2], id: 5, openerTabId: 1 }
      );
      const value = { ...input(), pinnedTabIds: [1, 2, 3] };
      const snapshot = await ranking.requestSmartRankingSnapshot(value);
      assert(snapshot);
      assert.deepStrictEqual(
        Object.keys(requests[0].questions.next_tab.criteria),
        ["tab_4", "tab_5"]
      );
      assert.deepStrictEqual(
        requests[0].state.candidates.map((candidate) => candidate.id),
        ["tab_4", "tab_5"]
      );
      assert.deepStrictEqual(Object.keys(snapshot.tabProbabilities), [
        "4",
        "5",
      ]);
      assert.strictEqual(
        Object.values(snapshot.tabProbabilities).reduce((sum, p) => sum + p, 0),
        1
      );
      assert.deepStrictEqual(
        snapshot.tabs.slice(0, 3).map((tab) => tab.id),
        [1, 2, 3]
      );
      assert.strictEqual(value.activeTabId, previous.activeTabId);
      assert.strictEqual(value.previousTabId, previous.previousTabId);
      const cached = await ranking.getSmartRankingSnapshot(value);
      assert.deepStrictEqual(
        cached.tabProbabilities,
        snapshot.tabProbabilities
      );
      assert.strictEqual(requests.length, 1);
    });
  }

  it("avoids remote requests when only fixed rows are eligible", async () => {
    await flush();
    const value = { ...input(), pinnedTabIds: [3] };
    const snapshot = await ranking.getSmartRankingSnapshot(value);
    assert.strictEqual(snapshot.pending, false);
    assert.deepStrictEqual(snapshot.tabs, value.visibleTabs);
    assert.deepStrictEqual(snapshot.tabProbabilities, {});
    assert.strictEqual(
      await ranking.requestSmartRankingSnapshot(value),
      undefined
    );
    assert.strictEqual(requests.length, 0);
    assert.strictEqual(inferenceStarts.length, 0);
  });

  it("rejects cached predictions from the previous candidate policy", async () => {
    await flush();
    await ranking.requestSmartRankingSnapshot(input());
    const entries = session.smartRankingCache as [
      string,
      { signature: string }
    ][];
    const restored = new TabRelations();
    restored.restore(session.smartRankingTabRelations, tabs);
    const signature = createRankingPlan(
      input(),
      new Map(),
      Date.now(),
      restored
    )!.signature;
    entries[0][1].signature = JSON.stringify(JSON.parse(signature).slice(1));
    reloadWorker();
    await flush();
    const snapshot = await ranking.getSmartRankingSnapshot(input());
    assert.strictEqual(snapshot.pending, true);
    assert.deepStrictEqual(snapshot.tabProbabilities, {});
    assert.strictEqual(requests.length, 1);
  });

  it("records one actual inference and reuses its identity for cached popup results", async () => {
    await flush();
    const observed: string[] = [];
    const first = await ranking.requestSmartRankingSnapshot(
      input(),
      (trace, phase) => {
        observed.push(`${trace.inferenceId}:${phase}`);
        throw new Error("recording failure");
      }
    );
    assert(first);
    assert.strictEqual(inferenceStarts.length, 1);
    assert.deepStrictEqual(inferenceStarts[0].plan.state, requests[0].state);
    assert.deepStrictEqual(
      inferenceStarts[0].plan.criteria,
      requests[0].questions.next_tab.criteria
    );
    assert.strictEqual(inferenceFinishes[0][0], inferenceId);
    assert.strictEqual(inferenceFinishes[0][1].status, "succeeded");
    assert.strictEqual(first.rankingTrace?.inferenceId, inferenceId);
    const cached = await ranking.getSmartRankingSnapshot(input());
    assert.strictEqual(cached.rankingTrace?.inferenceId, inferenceId);
    assert.strictEqual(inferenceStarts.length, 1);
    assert.strictEqual(requests.length, 1);
    assert.deepStrictEqual(observed, [`${inferenceId}:requested`]);
    const readiness = ranking.getSmartRankingReadinessStatus();
    assert.strictEqual(readiness.cacheMiss_absent, 1);
    assert.strictEqual(readiness.cacheHits, 1);
    assert.strictEqual(readiness.requestsPopupMiss, 1);
    assert.strictEqual(readiness.requestsPrefetch, 0);
    assert(
      Object.values(readiness).every((value) => typeof value === "number")
    );
    readiness.cacheHits = 999;
    assert.strictEqual(ranking.getSmartRankingReadinessStatus().cacheHits, 1);
  });

  it("records safe request failure without retaining arbitrary error text", async () => {
    await flush();
    globalThis.fetch = (async () => {
      throw new Error("private-error-text");
    }) as typeof fetch;
    const observed: string[] = [];
    assert.strictEqual(
      await ranking.requestSmartRankingSnapshot(input(), (trace, phase) => {
        observed.push(`${trace.inferenceId}:${phase}`);
      }),
      undefined
    );
    assert.strictEqual(inferenceFinishes.length, 1);
    assert.strictEqual(inferenceFinishes[0][1].status, "failed");
    assert.strictEqual(inferenceFinishes[0][1].errorCode, "network");
    assert(!JSON.stringify(inferenceFinishes).includes("private-error-text"));
    assert.deepStrictEqual(observed, [
      `${inferenceId}:requested`,
      `${inferenceId}:missing`,
    ]);
  });

  it("links the popup deadline to the same still-running request without making another request", async () => {
    await flush();
    const fetchResponse = globalThis.fetch;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      await gate;
      return fetchResponse(...args);
    }) as typeof fetch;
    const existingTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((
      handler: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) =>
      existingTimeout(
        handler,
        delay === 2000 ? 5 : delay,
        ...args
      )) as typeof setTimeout;
    const observed: string[] = [];
    assert.strictEqual(
      await ranking.requestSmartRankingSnapshot(input(), (trace, phase) => {
        observed.push(`${trace.inferenceId}:${phase}`);
      }),
      undefined
    );
    assert.deepStrictEqual(observed, [
      `${inferenceId}:requested`,
      `${inferenceId}:deadline`,
    ]);
    assert.strictEqual(inferenceStarts.length, 1);
    release!();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(inferenceFinishes[0][1].status, "succeeded");
  });

  it("keeps valid cached predictions usable when their optional inference identity is missing or invalid", async () => {
    await flush();
    const first = await ranking.requestSmartRankingSnapshot(input());
    assert(first);
    await flush();
    const entries = session.smartRankingCache as [
      string,
      { inferenceId?: unknown; signature: string }
    ][];
    entries[0][1].inferenceId = { secret: "not trace metadata" };
    // Restore rebuilds lineage's revision; use its matching cache context here.
    const restored = new TabRelations();
    restored.restore(session.smartRankingTabRelations, tabs);
    entries[0][1].signature = createRankingPlan(
      input(),
      new Map(),
      Date.now(),
      restored
    )!.signature;
    reloadWorker();
    await flush();
    const cached = await ranking.getSmartRankingSnapshot(input());
    assert.deepStrictEqual(cached.tabProbabilities, first.tabProbabilities);
    assert.strictEqual(cached.rankingTrace?.inferenceId, null);
    assert.strictEqual(requests.length, 1);
  });
});
