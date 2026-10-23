import assert from "assert";
import {
  defaultSmartRankingConfig,
  defaultSmartRankingProviders,
} from "./config";
import { IRankingInput, IRankingTabFeatures } from "./policy";
import type { ITab } from "../tabs/contracts";
import * as modelClient from "./model-client";
import * as inferenceRecorder from "../activity/inference-recorder";
import * as activityCollection from "../activity/collection";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

function event() {
  const listeners: ((...args: unknown[]) => void)[] = [];
  return {
    addListener: (listener: (...args: unknown[]) => void) =>
      listeners.push(listener),
    emit: (...args: unknown[]) =>
      listeners.forEach((listener) => listener(...args)),
  };
}

describe("smart ranking learning-data clear", () => {
  const originalChrome = globalThis.chrome;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalRequest = modelClient.requestTabRanking;
  const originalStart = inferenceRecorder.startRankingInference;
  const originalFinish = inferenceRecorder.finishRankingInference;
  const originalCollection = activityCollection.setActivityCollectionEnabled;
  const originalSuspended = activityCollection.setActivityCollectionSuspended;
  const originalRevision = activityCollection.advanceActivityConfigRevision;
  let activityService: typeof import("../activity/service");
  let originalActivityService: typeof activityService.getActivityService;
  let ranking: typeof import("./service");
  let local: Record<string, unknown>;
  let session: Record<string, unknown>;
  let activated: ReturnType<typeof event>;
  let timers: Map<ReturnType<typeof setTimeout>, () => void>;
  let requests: number;
  let signals: AbortSignal[];
  let modelGate: ReturnType<typeof deferred> | undefined;
  let historyGate: ReturnType<typeof deferred> | undefined;
  let windowGate: ReturnType<typeof deferred> | undefined;
  let removeGate: ReturnType<typeof deferred> | undefined;
  let recoveryGate: ReturnType<typeof deferred> | undefined;
  let removeFailure: Error | undefined;
  let requestFailure: modelClient.RankingRequestError | undefined;
  let tabs: ITab[];
  let suspensionStates: boolean[];

  function storage(values: Record<string, unknown>) {
    return {
      async get(keys: string[]) {
        return Object.fromEntries(keys.map((key) => [key, values[key]]));
      },
      async set(update: Record<string, unknown>) {
        if (update.smartRankingHistory && historyGate)
          await historyGate.promise;
        Object.assign(values, update);
      },
      async remove(keys: string | string[]) {
        if (removeGate) await removeGate.promise;
        if (removeFailure) throw removeFailure;
        for (const key of Array.isArray(keys) ? keys : [keys])
          delete values[key];
      },
      async setAccessLevel() {},
    };
  }

  function input(): IRankingInput {
    const recentTabs = [...tabs].sort(
      (a, b) => Number(b.active) - Number(a.active)
    );
    return {
      recentTabs,
      visibleTabs: recentTabs,
      activeTabId: recentTabs[0].id,
      previousTabId: recentTabs[1].id,
      pinnedTabIds: [],
      scope: "all",
    };
  }

  function activate(id: number) {
    for (const tab of tabs) tab.active = tab.id === id;
    activated.emit({ tabId: id, windowId: 1 });
  }

  async function settle() {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  async function flush() {
    await ranking.getSmartRankingSnapshot(input());
    await settle();
  }

  async function reloadWorker() {
    await settle();
    timers.clear();
    activated = event();
    Object.assign(chrome.tabs, {
      onActivated: activated,
      onCreated: event(),
      onUpdated: event(),
      onRemoved: event(),
      onReplaced: event(),
    });
    Object.assign(chrome.windows, { onFocusChanged: event() });
    Object.assign(chrome.permissions, { onRemoved: event() });
    delete require.cache[require.resolve("./service")];
    ranking = require("./service");
    ranking.initSmartRanking();
    await flush();
  }

  function candidates() {
    const state = ranking.freezeRankingPlanForActivity(input())!.state as {
      candidates: (IRankingTabFeatures & { domainVisits: number })[];
    };
    return state.candidates;
  }

  beforeEach(() => {
    // Other suites reload this module; patch the same instance ranking imports.
    activityService = require("../activity/service");
    originalActivityService = activityService.getActivityService;
    requests = 0;
    suspensionStates = [];
    signals = [];
    modelGate = undefined;
    historyGate = undefined;
    windowGate = undefined;
    removeGate = undefined;
    recoveryGate = undefined;
    removeFailure = requestFailure = undefined;
    timers = new Map();
    activated = event();
    tabs = [1, 2, 3].map(
      (id) =>
        ({
          id,
          windowId: 1,
          url: `https://site${id}.example/page`,
          title: `Page ${id}`,
          active: id === 1,
          openerTabId: id === 1 ? undefined : id - 1,
        } as ITab)
    );
    const now = new Date();
    local = {
      smartRankingConfig: {
        ...defaultSmartRankingConfig,
        enabled: true,
        apiKey: "fixture-key",
      },
      smartRankingProviders: { fixture: "provider settings stay unchanged" },
      smartRankingDailyUsage: {
        day: `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`,
        count: 7,
      },
      smartRankingHistory: [
        ["site2.example", { visits: 9, lastVisit: Date.now(), from: {} }],
      ],
      settings: { theme: "dark" },
      mru: [3, 2, 1],
      pins: [2],
      screenshot: "fixture preview",
    };
    session = { unrelated: "session value" };
    globalThis.setTimeout = ((handler: () => void) => {
      const handle = {} as ReturnType<typeof setTimeout>;
      timers.set(handle, handler);
      return handle;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
      timers.delete(handle);
    }) as typeof clearTimeout;
    globalThis.chrome = {
      storage: { local: storage(local), session: storage(session) },
      tabs: {
        get: async (id: number) => ({ ...tabs.find((tab) => tab.id === id)! }),
        query: async (query: { active?: boolean }) =>
          tabs
            .filter((tab) => !query.active || tab.active)
            .map((tab) => ({ ...tab })),
        onActivated: activated,
        onCreated: event(),
        onUpdated: event(),
        onRemoved: event(),
        onReplaced: event(),
      },
      windows: {
        get: async () => {
          if (windowGate) await windowGate.promise;
          return { focused: true };
        },
        onFocusChanged: event(),
      },
      permissions: { contains: async () => true, onRemoved: event() },
    } as unknown as typeof chrome;
    Object.assign(modelClient, {
      requestTabRanking: async (
        _config: unknown,
        _state: unknown,
        criteria: Record<string, string>,
        signal: AbortSignal
      ) => {
        requests += 1;
        signals.push(signal);
        if (modelGate) await modelGate.promise;
        if (requestFailure) throw requestFailure;
        const ids = Object.keys(criteria);
        return {
          probabilities: Object.fromEntries(
            ids.map((id) => [id, 1 / ids.length])
          ),
          confidence: 1,
        };
      },
    });
    Object.assign(inferenceRecorder, {
      startRankingInference: () => null,
      finishRankingInference: () => {},
    });
    Object.assign(activityCollection, {
      setActivityCollectionEnabled: () => {},
      setActivityCollectionSuspended: (suspended: boolean) =>
        suspensionStates.push(suspended),
      advanceActivityConfigRevision: () => {},
    });
    delete require.cache[require.resolve("./service")];
    ranking = require("./service");
    ranking.initSmartRanking();
  });

  afterEach(async () => {
    modelGate?.resolve();
    historyGate?.resolve();
    windowGate?.resolve();
    removeGate?.resolve();
    recoveryGate?.resolve();
    await ranking.getSmartRankingSettings();
    await settle();
    globalThis.chrome = originalChrome;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    Object.assign(modelClient, { requestTabRanking: originalRequest });
    Object.assign(inferenceRecorder, {
      startRankingInference: originalStart,
      finishRankingInference: originalFinish,
    });
    Object.assign(activityCollection, {
      setActivityCollectionEnabled: originalCollection,
      setActivityCollectionSuspended: originalSuspended,
      advanceActivityConfigRevision: originalRevision,
    });
    Object.assign(activityService, {
      getActivityService: originalActivityService,
    });
    delete require.cache[require.resolve("./service")];
  });

  it("removes only learning keys and starts the next observation without an old transition", async () => {
    activate(1);
    activate(2);
    await flush();
    assert(await ranking.requestSmartRankingSnapshot(input()));
    await settle();
    const preserved = { ...local };
    delete preserved.smartRankingHistory;
    assert(session.smartRankingCache);
    await ranking.clearSmartRankingLearningData();
    assert.deepStrictEqual(local, preserved);
    assert.deepStrictEqual(Object.keys(session).sort(), [
      "smartRankingRequestControl",
      "unrelated",
    ]);
    assert.strictEqual(session.unrelated, "session value");
    assert.strictEqual(
      (await ranking.getSmartRankingSettings()).config.enabled,
      true
    );
    assert.strictEqual(timers.size, 0);
    assert(candidates().every((tab) => tab.domainVisits === 0));
    assert(candidates().every((tab) => tab.tabVisits === 0));
    assert(
      candidates().every((tab) => tab.relationshipToCurrent === "unknown")
    );
    activate(2);
    await flush();
    const history = local.smartRankingHistory as [
      string,
      { visits: number; from: object }
    ][];
    assert.strictEqual(history.length, 1);
    assert.strictEqual(history[0][1].visits, 1);
    assert.deepStrictEqual(history[0][1].from, {});
  });

  it("waits for old observations and saves while dropping queued pre-clear events", async () => {
    await flush();
    historyGate = deferred();
    activate(3);
    await settle();
    windowGate = deferred();
    activate(1);
    await settle();
    activate(2);
    const clearing = ranking.clearSmartRankingLearningData();
    let cleared = false;
    void clearing.then(() => (cleared = true));
    await settle();
    assert.strictEqual(cleared, false);
    windowGate.resolve();
    await settle();
    assert.strictEqual(cleared, false);
    historyGate.resolve();
    await clearing;
    await settle();
    assert.strictEqual(local.smartRankingHistory, undefined);
    assert.strictEqual(session.smartRankingTabRelations, undefined);
    assert(candidates().every((tab) => tab.tabVisits === 0));
    assert.strictEqual(timers.size, 0);
  });

  it("aborts an old request and rejects its late result without scheduling a replacement", async () => {
    await flush();
    modelGate = deferred();
    const pending = ranking.requestSmartRankingSnapshot(input());
    await settle();
    assert.strictEqual(requests, 1);
    await ranking.clearSmartRankingLearningData();
    assert.strictEqual(signals[0].aborted, true);
    modelGate.resolve();
    assert.strictEqual(await pending, undefined);
    await settle();
    assert.strictEqual(session.smartRankingCache, undefined);
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(requests, 1);
  });

  it("rejects pre-clear popup reads and a prefetch waiting for an observation", async () => {
    await flush();
    windowGate = deferred();
    activate(1);
    await settle();
    const snapshot = ranking.getSmartRankingSnapshot(input());
    const pending = ranking.requestSmartRankingSnapshot(input());
    const [handle, refresh] = Array.from(timers.entries())[0];
    timers.delete(handle);
    refresh();
    await settle();
    const clearing = ranking.clearSmartRankingLearningData();
    await settle();
    windowGate.resolve();
    await clearing;
    assert.strictEqual((await snapshot).pending, false);
    assert.strictEqual(await pending, undefined);
    await settle();
    assert.strictEqual(requests, 0);
    assert.strictEqual(timers.size, 0);
  });

  it("keeps disabled ranking disabled while clearing its retained history", async () => {
    await flush();
    await ranking.setSmartRankingEnabled(false);
    const savedConfig = local.smartRankingConfig;
    const savedProviders = local.smartRankingProviders;
    await ranking.clearSmartRankingLearningData();
    assert.strictEqual(
      (await ranking.getSmartRankingSettings()).config.enabled,
      false
    );
    assert.deepStrictEqual(local.smartRankingConfig, savedConfig);
    assert.deepStrictEqual(local.smartRankingProviders, savedProviders);
    assert.strictEqual(local.smartRankingHistory, undefined);
    assert.strictEqual(session.smartRankingCache, undefined);
    assert.strictEqual(session.smartRankingTabRelations, undefined);
    assert.strictEqual(requests, 0);
    assert.strictEqual(timers.size, 0);
  });

  for (const kind of ["auth", "rate"] as const) {
    it(`preserves the ${kind} request pause and the daily budget`, async () => {
      await flush();
      requestFailure = new modelClient.RankingRequestError(
        "fixture error",
        kind
      );
      await ranking.requestSmartRankingSnapshot(input());
      await settle();
      const counter = { ...(local.smartRankingDailyUsage as object) };
      const control = structuredClone(session.smartRankingRequestControl);
      await ranking.clearSmartRankingLearningData();
      assert.deepStrictEqual(session.smartRankingRequestControl, control);
      await reloadWorker();
      requestFailure = undefined;
      assert.strictEqual(
        await ranking.requestSmartRankingSnapshot(input()),
        undefined
      );
      assert.strictEqual(requests, 1);
      assert.deepStrictEqual(local.smartRankingDailyUsage, counter);
    });
  }

  it("awaits removal and reports persistence failures to its caller", async () => {
    await flush();
    await ranking.prepareSmartRankingLearningClear();
    assert.strictEqual(local.activityLearningClearPending, true);
    removeGate = deferred();
    removeFailure = new Error("fixture storage failure");
    const clearing = ranking.clearSmartRankingLearningData();
    let settled = false;
    void clearing.then(
      () => (settled = true),
      () => (settled = true)
    );
    await settle();
    assert.strictEqual(settled, false);
    removeGate.resolve();
    await assert.rejects(clearing, /fixture storage failure/);
    assert.strictEqual(local.activityLearningClearPending, true);
    removeGate = undefined;
    removeFailure = undefined;
    await ranking.clearSmartRankingLearningData();
    assert.strictEqual(local.smartRankingHistory, undefined);
    assert.strictEqual(session.smartRankingTabRelations, undefined);
    assert.strictEqual(local.activityLearningClearPending, undefined);
  });

  it("recovers an interrupted cross-store clear before restoring history or enabling collection", async () => {
    local.activityLearningClearPending = true;
    session.smartRankingCache = ["old prediction"];
    session.smartRankingTabRelations = { old: "identity mapping" };
    const savedConfig = local.smartRankingConfig;
    const savedCounter = local.smartRankingDailyUsage;
    const gate = (recoveryGate = deferred());
    let repositoryClears = 0;
    const collectionStates: boolean[] = [];
    Object.assign(activityService, {
      getActivityService: async () => ({
        repository: {
          clearLearningData: async () => {
            repositoryClears += 1;
            await gate.promise;
          },
        },
      }),
    });
    Object.assign(activityCollection, {
      setActivityCollectionEnabled: (enabled: boolean) =>
        collectionStates.push(enabled),
    });
    const loading = ranking.getSmartRankingSettings();
    await settle();
    assert.strictEqual(repositoryClears, 1);
    assert.deepStrictEqual(collectionStates, []);
    assert.strictEqual(suspensionStates[suspensionStates.length - 1], true);
    assert.strictEqual(local.activityLearningClearPending, true);
    gate.resolve();
    assert.strictEqual((await loading).config.enabled, true);
    assert.deepStrictEqual(collectionStates, [true]);
    assert.strictEqual(suspensionStates[suspensionStates.length - 1], false);
    assert.strictEqual(local.activityLearningClearPending, undefined);
    assert.strictEqual(local.smartRankingHistory, undefined);
    assert.strictEqual(session.smartRankingCache, undefined);
    assert(candidates().every((tab) => tab.domainVisits === 0));
    assert(candidates().every((tab) => tab.tabVisits === 0));
    assert.strictEqual(local.smartRankingConfig, savedConfig);
    assert.strictEqual(local.smartRankingDailyUsage, savedCounter);
    assert.strictEqual(requests, 0);
  });

  it("keeps the recovery marker and blocks old learning when startup recovery fails", async () => {
    local.activityLearningClearPending = true;
    local.smartRankingProviders = {
      ...defaultSmartRankingProviders,
      jev: { ...defaultSmartRankingProviders.jev, apiKey: "fixture-other-key" },
    };
    session.smartRankingCache = ["old prediction"];
    session.smartRankingTabRelations = { old: "identity mapping" };
    const collectionStates: boolean[] = [];
    Object.assign(activityService, {
      getActivityService: async () => ({
        repository: {
          clearLearningData: async () => {
            throw new Error("fixture recovery failure");
          },
        },
      }),
    });
    Object.assign(activityCollection, {
      setActivityCollectionEnabled: (enabled: boolean) =>
        collectionStates.push(enabled),
    });
    await assert.rejects(
      ranking.getSmartRankingSettings(),
      /Could not load smart ranking settings/
    );
    assert.strictEqual(
      (local.smartRankingConfig as { apiKey: string }).apiKey,
      "fixture-key"
    );
    assert.strictEqual(
      (local.smartRankingProviders as typeof defaultSmartRankingProviders).jev
        .apiKey,
      "fixture-other-key"
    );
    assert.deepStrictEqual(collectionStates, [false]);
    assert.strictEqual(suspensionStates[suspensionStates.length - 1], true);
    assert.strictEqual(local.activityLearningClearPending, true);
    assert.strictEqual(
      ranking.freezeRankingPlanForActivity(input()),
      undefined
    );
    assert.strictEqual(
      await ranking.requestSmartRankingSnapshot(input()),
      undefined
    );
    assert.strictEqual(requests, 0);
    const savedCounter = local.smartRankingDailyUsage;
    Object.assign(activityService, {
      getActivityService: async () => ({
        repository: { clearLearningData: async () => {} },
      }),
    });
    await ranking.clearSmartRankingLearningData();
    assert.strictEqual(collectionStates[collectionStates.length - 1], true);
    assert.strictEqual(suspensionStates[suspensionStates.length - 1], false);
    assert.strictEqual(local.activityLearningClearPending, undefined);
    assert.strictEqual(local.smartRankingDailyUsage, savedCounter);
    assert.strictEqual(
      (await ranking.getSmartRankingSettings()).config.apiKey,
      "fixture-key"
    );
    assert.strictEqual(
      (await ranking.getSmartRankingSettings()).providers.jev.apiKey,
      "fixture-other-key"
    );
    assert.strictEqual(requests, 0);
    activate(2);
    await flush();
    assert(local.smartRankingHistory);
    assert(await ranking.requestSmartRankingSnapshot(input()));
    assert.strictEqual(requests, 1);
  });

  describe("request-control recovery", () => {
    for (const kind of ["auth", "config", "rate", "network"] as const) {
      it(`retains ${kind} suppression across a worker restart without exposing credentials`, async () => {
        await flush();
        const savedConfig = structuredClone(local.smartRankingConfig);
        requestFailure = new modelClient.RankingRequestError(
          "fixture error",
          kind
        );
        await ranking.requestSmartRankingSnapshot(input());
        assert.strictEqual(requests, 1);
        const control = structuredClone(session.smartRankingRequestControl);
        assert(control);
        assert(!JSON.stringify(control).includes("fixture-key"));
        requestFailure = undefined;
        await reloadWorker();
        assert.strictEqual(
          await ranking.requestSmartRankingSnapshot(input()),
          undefined
        );
        assert.strictEqual(requests, 1);
        assert.deepStrictEqual(session.smartRankingRequestControl, control);
        assert.deepStrictEqual(local.smartRankingConfig, savedConfig);
        if (kind === "auth" || kind === "config") {
          assert.match(
            (await ranking.getSmartRankingSettings()).status.message,
            /paused until settings change/
          );
        }
      });
    }

    it("keeps authentication suppression and the daily budget across immediate switches", async () => {
      await flush();
      requestFailure = new modelClient.RankingRequestError(
        "fixture error",
        "auth"
      );
      await ranking.requestSmartRankingSnapshot(input());
      const counter = local.smartRankingDailyUsage;
      await ranking.setSmartRankingEnabled(false);
      const enabled = await ranking.setSmartRankingEnabled(true);
      assert.strictEqual(enabled.config.enabled, true);
      assert.strictEqual(enabled.status.state, "error");
      assert.strictEqual(
        await ranking.requestSmartRankingSnapshot(input()),
        undefined
      );
      assert.strictEqual(requests, 1);
      assert.deepStrictEqual(local.smartRankingDailyUsage, counter);
    });

    it("clears a restored authentication pause when new credentials are saved", async () => {
      await flush();
      requestFailure = new modelClient.RankingRequestError(
        "fixture error",
        "auth"
      );
      await ranking.requestSmartRankingSnapshot(input());
      await reloadWorker();
      requestFailure = undefined;
      await ranking.saveSmartRankingConfig({
        ...defaultSmartRankingConfig,
        enabled: true,
        apiKey: "replacement-fixture-key",
      });
      assert(await ranking.requestSmartRankingSnapshot(input()));
      assert.strictEqual(requests, 2);
      assert(!JSON.stringify(session).includes("replacement-fixture-key"));
    });

    for (const change of ["apiKey", "provider", "endpoint"] as const) {
      it(`ignores persisted controls for a different ${change}`, async () => {
        await flush();
        requestFailure = new modelClient.RankingRequestError(
          "fixture error",
          "auth"
        );
        await ranking.requestSmartRankingSnapshot(input());
        const changed = {
          ...defaultSmartRankingConfig,
          enabled: true,
          apiKey: "fixture-key",
        };
        if (change === "apiKey") changed.apiKey = "replacement-fixture-key";
        if (change === "provider") {
          changed.provider = "jev";
          changed.endpoint = defaultSmartRankingProviders.jev.endpoint;
        }
        if (change === "endpoint")
          changed.endpoint =
            "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/systemone";
        local.smartRankingConfig = changed;
        requestFailure = undefined;
        await reloadWorker();
        assert(await ranking.requestSmartRankingSnapshot(input()));
        assert.strictEqual(requests, 2);
      });
    }

    it("retains exponential rate backoff while allowing a request after its deadline", async () => {
      const originalNow = Date.now;
      let now = originalNow();
      Date.now = () => now;
      try {
        await flush();
        requestFailure = new modelClient.RankingRequestError(
          "fixture error",
          "rate"
        );
        await ranking.requestSmartRankingSnapshot(input());
        const first = session.smartRankingRequestControl as {
          retryAfter: number;
          rateLimitDelay: number;
        };
        assert.strictEqual(first.retryAfter, now + 60_000);
        assert.strictEqual(first.rateLimitDelay, 120_000);
        await reloadWorker();
        now += 60_001;
        await ranking.requestSmartRankingSnapshot(input());
        const second = session.smartRankingRequestControl as typeof first;
        assert.strictEqual(requests, 2);
        assert.strictEqual(second.retryAfter, now + 120_000);
        assert.strictEqual(second.rateLimitDelay, 240_000);
        await reloadWorker();
        now += 119_999;
        requestFailure = undefined;
        assert.strictEqual(
          await ranking.requestSmartRankingSnapshot(input()),
          undefined
        );
        assert.strictEqual(requests, 2);
        now += 2;
        assert(await ranking.requestSmartRankingSnapshot(input()));
        assert.strictEqual(requests, 3);
        assert.strictEqual(
          (session.smartRankingRequestControl as typeof first).rateLimitDelay,
          60_000
        );
      } finally {
        Date.now = originalNow;
      }
    });
  });
});
