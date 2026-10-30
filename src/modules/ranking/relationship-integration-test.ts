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
import { SettingsService, getSettings } from "../settings/service";
import { TabService } from "../tabs/service";
import { TabRegistryFactory } from "../tabs/tab-registry-factory";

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

  function reloadWorker(allowStartupPrefetch?: () => boolean) {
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
    ranking.initSmartRanking(allowStartupPrefetch);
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

  function assertReadiness(expected: Record<string, number>) {
    const status = ranking.getSmartRankingReadinessStatus();
    for (const [key, value] of Object.entries(expected))
      assert.strictEqual(status[key], value, key);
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
              confidence: 0.7,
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

  it("skips disabled event timers after initialization and resumes when enabled", async () => {
    local.smartRankingConfig = {
      ...defaultSmartRankingConfig,
      enabled: false,
      apiKey: "test-key",
    };
    const settings = await ranking.getSmartRankingSettings();
    assert.strictEqual(settings.config.enabled, false);
    const before = ranking.getSmartRankingReadinessStatus();
    const timerCount = timers.length;

    events.created.emit(tabs[1]);
    activate(2);
    events.updated.emit(2, { status: "complete" }, tabs[1]);
    events.removed.emit(3);
    events.replaced.emit(2, 3);
    events.focus.emit();
    events.permissions.emit();
    await flush();

    assert.strictEqual(timers.length, timerCount);
    assertReadiness({
      prefetchScheduled: before.prefetchScheduled,
      prefetchDebounced: before.prefetchDebounced,
      prefetchSkipped_disabled: before.prefetchSkipped_disabled + 7,
    });
    assert.strictEqual(requests.length, 0);

    const enabled = await ranking.setSmartRankingEnabled(true);
    assert.strictEqual(enabled.config.enabled, true);
    assert.strictEqual(timers.length, timerCount + 1);
    assertReadiness({
      prefetchScheduled: before.prefetchScheduled + 1,
      prefetchDebounced: before.prefetchDebounced,
    });
    activate(3);
    assert.strictEqual(timers.length, timerCount + 2);
    assertReadiness({ prefetchDebounced: before.prefetchDebounced + 1 });
    await flush();
  });

  it("cancels a pending prefetch when disabled without replacing its timer", async () => {
    const settings = await ranking.getSmartRankingSettings();
    assert.strictEqual(settings.config.enabled, true);
    // Startup still schedules before the saved enabled setting is loaded.
    assertReadiness({ prefetchScheduled: 1 });
    const timerCount = timers.length;
    const pendingTimer = timers[timerCount - 1];
    const originalClearTimeout = globalThis.clearTimeout;
    const canceled: ReturnType<typeof setTimeout>[] = [];
    globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
      canceled.push(handle);
      originalClearTimeout(handle);
    }) as typeof clearTimeout;
    try {
      await ranking.setSmartRankingEnabled(false);
      assert(canceled.includes(pendingTimer));
      assert.strictEqual(timers.length, timerCount);
      assertReadiness({ prefetchSkipped_disabled: 1 });
      await ranking.setSmartRankingEnabled(true);
      assert.strictEqual(timers.length, timerCount + 1);
      // A canceled timer must not count as a pending debounce.
      assertReadiness({ prefetchDebounced: 0 });
    } finally {
      globalThis.clearTimeout = originalClearTimeout;
    }
    await flush();
  });

  it("suppresses checkpoint-only startup requests while retaining normal activation prefetch", async () => {
    await flush();
    const originalSettings = SettingsService.getSettings;
    const originalRegistry = TabService.getTabRegistry;
    const callbacks: (() => void)[] = [];
    let permissions = 0;
    const contains = chrome.permissions.contains;
    chrome.permissions.contains = (async () => {
      permissions++;
      return true;
    }) as typeof contains;
    globalThis.setTimeout = ((handler: () => void, delay?: number) => {
      const timer = originalSetTimeout(() => {}, 60_000);
      timers.push(timer);
      if (delay === 1500) callbacks.push(handler);
      return timer;
    }) as typeof setTimeout;
    SettingsService.getSettings = () => getSettings(chrome.storage.local);
    TabService.getTabRegistry = async () =>
      TabRegistryFactory.create({
        openTabs: tabs,
        savedTabs: [],
        activeTabId: tabs.find((tab) => tab.active)?.id,
        numberOfTabsToShow: 7,
      });
    try {
      let allow = true;
      reloadWorker(() => allow);
      // Startup permission must be evaluated after awaited initialization, not scheduling.
      callbacks.pop()!();
      allow = false;
      await flush();
      assert.strictEqual(requests.length, 0);
      assert.strictEqual(permissions, 0);
      activate(3);
      callbacks.pop()!();
      await flush();
      assert.strictEqual(requests.length, 1);
      assert(permissions > 0);
      requests.length = 0;
      for (const key of Object.keys(session)) delete session[key];
      local.smartRankingDailyUsage = undefined;
      local.smartRankingRequestControl = undefined;
      reloadWorker();
      callbacks.pop()!();
      await flush();
      assert.strictEqual(
        requests.length,
        1,
        "default startup prefetch remains enabled"
      );
    } finally {
      SettingsService.getSettings = originalSettings;
      TabService.getTabRegistry = originalRegistry;
      chrome.permissions.contains = contains;
    }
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
    await ranking.setSmartRankingEnabled(false);
    activate(3);
    activate(1);
    await flush();
    assert.strictEqual(session.smartRankingTabRelations, undefined);
    assert.deepStrictEqual(local.smartRankingHistory, history);
    await ranking.setSmartRankingEnabled(true);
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

  it("persists the switch immediately without replacing either saved API profile", async () => {
    local.smartRankingProviders = {
      bailian: { ...defaultSmartRankingProviders.bailian, apiKey: "test-key" },
      jev: { ...defaultSmartRankingProviders.jev, apiKey: "saved-other-key" },
    };
    const before = await ranking.getSmartRankingSettings();
    const profiles = local.smartRankingProviders;
    const disabled = await ranking.setSmartRankingEnabled(false);
    assert.deepStrictEqual(disabled.config, {
      ...before.config,
      enabled: false,
    });
    assert.strictEqual(local.smartRankingProviders, profiles);
    const enabled = await ranking.setSmartRankingEnabled(true);
    assert.deepStrictEqual(enabled.config, before.config);
    assert.strictEqual(enabled.providers.jev.apiKey, "saved-other-key");
    reloadWorker();
    const restored = await ranking.getSmartRankingSettings();
    assert.deepStrictEqual(restored.config, before.config);
    assert.deepStrictEqual(restored.providers, before.providers);
  });

  it("saves API drafts without changing the current switch state", async () => {
    const before = await ranking.getSmartRankingSettings();
    const first = await ranking.saveSmartRankingConfig({
      ...before.config,
      enabled: false,
      apiKey: "new-saved-key",
    });
    assert.strictEqual(first.config.enabled, true);
    assert.strictEqual(first.config.apiKey, "new-saved-key");
    await ranking.setSmartRankingEnabled(false);
    const second = await ranking.saveSmartRankingConfig({
      ...first.config,
      enabled: true,
      apiKey: "next-saved-key",
    });
    assert.strictEqual(second.config.enabled, false);
    assert.strictEqual(second.config.apiKey, "next-saved-key");
  });

  it("switches providers without overwriting the other saved profile", async () => {
    const before = await ranking.getSmartRankingSettings();
    const other = {
      endpoint: "https://api.typesafe.ai/v1/systemone",
      apiKey: "jev-key",
    };
    const switched = await ranking.saveSmartRankingConfig(
      { ...before.config, provider: "jev", ...other },
      { ...before.providers, jev: other }
    );
    assert.strictEqual(switched.config.provider, "jev");
    assert.strictEqual(switched.config.enabled, before.config.enabled);
    assert.deepStrictEqual(
      switched.providers.bailian,
      before.providers.bailian
    );
    assert.deepStrictEqual(switched.providers.jev, other);
    reloadWorker();
    assert.deepStrictEqual(
      (await ranking.getSmartRankingSettings()).providers,
      switched.providers
    );
  });

  it("serializes API saves and switches without losing keys or reviving a stale flag", async () => {
    const before = await ranking.getSmartRankingSettings();
    await Promise.all([
      ranking.saveSmartRankingConfig({ ...before.config, apiKey: "first-key" }),
      ranking.setSmartRankingEnabled(false),
    ]);
    assert.deepStrictEqual((await ranking.getSmartRankingSettings()).config, {
      ...before.config,
      apiKey: "first-key",
      enabled: false,
    });
    await Promise.all([
      ranking.setSmartRankingEnabled(true),
      ranking.saveSmartRankingConfig({
        ...before.config,
        apiKey: "second-key",
        enabled: false,
      }),
    ]);
    assert.deepStrictEqual((await ranking.getSmartRankingSettings()).config, {
      ...before.config,
      apiKey: "second-key",
      enabled: true,
    });
  });

  it("keeps the saved flag when permission or persistence fails, and can retry", async () => {
    const before = await ranking.getSmartRankingSettings();
    await ranking.setSmartRankingEnabled(false);
    chrome.permissions.contains = (async () =>
      false) as typeof chrome.permissions.contains;
    const denied = await ranking.setSmartRankingEnabled(true);
    assert.strictEqual(denied.config.enabled, false);
    assert.strictEqual(denied.config.apiKey, before.config.apiKey);
    assert.strictEqual(denied.status.state, "error");
    chrome.permissions.contains = (async () =>
      true) as typeof chrome.permissions.contains;
    await ranking.setSmartRankingEnabled(true);
    const originalSet = chrome.storage.local.set;
    chrome.storage.local.set = (async (values: Record<string, unknown>) => {
      if (values.smartRankingConfig)
        throw new Error("synthetic storage failure");
      return originalSet(values);
    }) as typeof chrome.storage.local.set;
    assert.strictEqual(
      (await ranking.setSmartRankingEnabled(false)).config.enabled,
      true
    );
    chrome.storage.local.set = originalSet;
    assert.strictEqual(
      (await ranking.setSmartRankingEnabled(false)).config.enabled,
      false
    );
  });

  it("does not enable ranking without a saved Key or accept malformed switch values", async () => {
    local.smartRankingConfig = { ...defaultSmartRankingConfig };
    const before = await ranking.getSmartRankingSettings();
    const result = await ranking.setSmartRankingEnabled(true);
    assert.strictEqual(result.config.enabled, false);
    assert.deepStrictEqual(result.config, before.config);
    assert.strictEqual(result.status.state, "error");
    await assert.rejects(
      ranking.setSmartRankingEnabled("yes" as unknown as boolean),
      /Invalid smart ranking switch state/
    );
    assert.strictEqual(
      (await ranking.getSmartRankingSettings()).config.enabled,
      false
    );
  });

  it("still resets the switch and both API profiles explicitly", async () => {
    await ranking.getSmartRankingSettings();
    await ranking.resetSmartRanking();
    const restored = await ranking.getSmartRankingSettings();
    assert.strictEqual(restored.config.enabled, false);
    assert.strictEqual(restored.config.apiKey, "");
    assert.deepStrictEqual(restored.providers, defaultSmartRankingProviders);
  });

  it("trusts only top-level popup and exact options routes for ranking settings", async () => {
    await ranking.getSmartRankingSettings();
    Object.assign(chrome, {
      runtime: {
        id: "extension",
        getURL: (path: string) => `chrome-extension://extension/${path}`,
      },
    });
    const path = require.resolve("./handlers");
    const saved = require.cache[path];
    delete require.cache[path];
    try {
      const { rankingHandlers } =
        require("./handlers") as typeof import("./handlers");
      const { RankingMessage, setSmartRankingEnabled } =
        require("./contracts") as typeof import("./contracts");
      const message = setSmartRankingEnabled(false);
      const handler = rankingHandlers[RankingMessage.SetSmartRankingEnabled]!;
      const trusted = {
        id: "extension",
        url: chrome.runtime.getURL("settings/index.html"),
        frameId: 0,
      };
      for (const sender of [
        { ...trusted, url: "https://page.example/" },
        { ...trusted, frameId: 1 },
        { ...trusted, id: "other" },
        {
          ...trusted,
          url: chrome.runtime.getURL("options/index.html#preferences"),
          frameId: 1,
        },
        {
          ...trusted,
          url: chrome.runtime.getURL("options/index.html#data"),
          id: "other",
        },
        ...[
          "options/index.html?section=preferences",
          "options/index.html?x=1#preferences",
          "options/index.html#unknown",
          "options/index.html#smart-ranking/other",
          "options/index.html.evil#preferences",
          "settings/index.html#preferences",
          "diagnostics/index.html",
        ].map((page) => ({ ...trusted, url: chrome.runtime.getURL(page) })),
      ]) {
        const denied = await handler(message, sender);
        assert.strictEqual(denied.config.apiKey, "");
        const read = await rankingHandlers[
          RankingMessage.GetSmartRankingSettings
        ]!({ type: RankingMessage.GetSmartRankingSettings }, sender);
        assert.strictEqual(read.config.apiKey, "");
        const saved = await rankingHandlers[
          RankingMessage.SetSmartRankingConfig
        ]!(
          {
            type: RankingMessage.SetSmartRankingConfig,
            config: { ...defaultSmartRankingConfig, apiKey: "should-not-save" },
            providers: undefined,
          },
          sender
        );
        assert.strictEqual(saved.config.apiKey, "");
        const tested = await rankingHandlers[
          RankingMessage.TestSmartRankingConfig
        ]!(
          {
            type: RankingMessage.TestSmartRankingConfig,
            config: defaultSmartRankingConfig,
          },
          sender
        );
        assert.strictEqual(tested.ok, false);
        assert.match(tested.message, /Open the extension settings/);
      }
      assert.strictEqual(
        (await ranking.getSmartRankingSettings()).config.enabled,
        true
      );
      const key = (await ranking.getSmartRankingSettings()).config.apiKey;
      for (const page of [
        "settings/index.html",
        "options/index.html",
        "options/index.html#preferences",
        "options/index.html#smart-ranking",
        "options/index.html#data",
        "options/index.html#overview",
      ]) {
        const sender = { ...trusted, url: chrome.runtime.getURL(page) };
        const read = await rankingHandlers[
          RankingMessage.GetSmartRankingSettings
        ]!({ type: RankingMessage.GetSmartRankingSettings }, sender);
        assert.strictEqual(read.config.apiKey, key);
        await handler(message, sender);
        assert.strictEqual(
          (await ranking.getSmartRankingSettings()).config.enabled,
          false
        );
        await ranking.setSmartRankingEnabled(true);
      }
    } finally {
      if (saved) require.cache[path] = saved;
      else delete require.cache[path];
    }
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
    assert.strictEqual(inferenceFinishes[0][1].result?.confidence, 0.7);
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

  it("restores cached predictions without confidence or a valid inference identity", async () => {
    await flush();
    const first = await ranking.requestSmartRankingSnapshot(input());
    assert(first);
    await flush();
    const entries = session.smartRankingCache as [
      string,
      { inferenceId?: unknown; signature: string }
    ][];
    assert(!Object.prototype.hasOwnProperty.call(entries[0][1], "confidence"));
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
