import { applyRanking } from "./ordering";
import { SettingsService } from "../settings/service";
import { TabService } from "../tabs/service";
import type { ITab } from "../tabs/contracts";
import {
  defaultSmartRankingConfig,
  defaultSmartRankingProviders,
  getRankingPermissionOrigin,
  isValidRankingProbabilitySum,
  normalizeSmartRankingConfig,
  normalizeSmartRankingProviders,
} from "./config";
import type {
  ISmartRankingConfig,
  ISmartRankingProviders,
  ISmartRankingSettings,
  ISmartRankingStatus,
} from "./contracts";
import { TabRelations } from "./tab-relations";
import { RankingRequestError, requestTabRanking } from "./model-client";
import {
  finishRankingInference,
  startRankingInference,
} from "../activity/inference-recorder";
import {
  advanceActivityConfigRevision,
  setActivityCollectionEnabled,
  setActivityCollectionSuspended,
} from "../activity/collection";
import type { IInferenceTrace } from "../activity/trace-contracts";
import { getActivityService } from "../activity/service";
import {
  createRankingInput,
  createRankingPlan,
  decayCount,
  getPublicTabMetadata,
  IDomainUsage,
  IRankingInput,
  IRankingPlan,
} from "./policy";

const CONFIG_KEY = "smartRankingConfig";
const PROVIDERS_KEY = "smartRankingProviders";
const HISTORY_KEY = "smartRankingHistory";
const CACHE_KEY = "smartRankingCache";
const TAB_RELATIONS_KEY = "smartRankingTabRelations";
const USAGE_COUNTER_KEY = "smartRankingDailyUsage";
const REQUEST_CONTROL_KEY = "smartRankingRequestControl";
const LEARNING_CLEAR_PENDING_KEY = "activityLearningClearPending";
const REQUEST_INTERVAL = 10_000;
const CACHE_DURATION = 10 * 60_000;
// Background prefetching waits for the user to settle on a page.
const PREFETCH_DWELL = 1500;
// An open popup waits this long for a late ranking update; the initial list
// appears immediately and the request continues warming the cache afterward.
const POPUP_WAIT = 2000;
const REQUEST_TIMEOUT = 8000;
const RETRY_DELAY = 60_000;
const MAX_RATE_LIMIT_DELAY = 30 * 60_000;
// Prefetches stop at this daily count, leaving room for explicit popup misses.
const DAILY_PREFETCH_LIMIT = 300;
const DAILY_REQUEST_LIMIT = 500;
const MAX_CACHE_ENTRIES = 8;
const MAX_DOMAINS = 100;

type CacheMissReason =
  | "absent"
  | "provider"
  | "endpoint"
  | "signature"
  | "expired";
type PrefetchSkipReason =
  | "disabled"
  | "clear_pending"
  | "busy"
  | "context_changed"
  | "unconfigured"
  | "no_active_tab"
  | "stale_registry"
  | "no_candidates"
  | "in_flight"
  | "paused"
  | "budget"
  | "interval"
  | "backoff"
  | "error";

interface ISmartRankingReadinessStatus {
  startedAt: number;
  cacheHits: number;
  cacheMisses: Record<CacheMissReason, number>;
  prefetchScheduled: number;
  prefetchDebounced: number;
  prefetchSkips: Record<PrefetchSkipReason, number>;
  requests: { prefetch: number; popupMiss: number };
}

function emptyReadiness(): ISmartRankingReadinessStatus {
  return {
    startedAt: Date.now(),
    cacheHits: 0,
    cacheMisses: {
      absent: 0,
      provider: 0,
      endpoint: 0,
      signature: 0,
      expired: 0,
    },
    prefetchScheduled: 0,
    prefetchDebounced: 0,
    prefetchSkips: {
      disabled: 0,
      clear_pending: 0,
      busy: 0,
      context_changed: 0,
      unconfigured: 0,
      no_active_tab: 0,
      stale_registry: 0,
      no_candidates: 0,
      in_flight: 0,
      paused: 0,
      budget: 0,
      interval: 0,
      backoff: 0,
      error: 0,
    },
    requests: { prefetch: 0, popupMiss: 0 },
  };
}

let readiness = emptyReadiness();

/** Worker-local aggregates; reading never schedules prediction or reveals metadata. */
export function getSmartRankingReadinessStatus(): Record<string, number> {
  const snapshot: Record<string, number> = {
    startedAt: readiness.startedAt,
    cacheHits: readiness.cacheHits,
    prefetchScheduled: readiness.prefetchScheduled,
    prefetchDebounced: readiness.prefetchDebounced,
    requestsPrefetch: readiness.requests.prefetch,
    requestsPopupMiss: readiness.requests.popupMiss,
  };
  for (const [reason, count] of Object.entries(readiness.cacheMisses))
    snapshot[`cacheMiss_${reason}`] = count;
  for (const [reason, count] of Object.entries(readiness.prefetchSkips))
    snapshot[`prefetchSkipped_${reason}`] = count;
  return snapshot;
}

function countPrefetchSkip(reason: PrefetchSkipReason): void {
  readiness.prefetchSkips[reason]++;
}

interface ICachedRanking {
  inferenceId?: string;
  provider: ISmartRankingConfig["provider"];
  endpoint: string;
  signature: string;
  probabilities: Record<string, number>;
  confidence: number;
  createdAt: number;
}

interface IRequestControl {
  identity: string;
  paused: boolean;
  retryAfter: number;
  rateLimitDelay: number;
  lastRequest: number;
}

interface IRankingSnapshot {
  tabs: ITab[];
  tabProbabilities: Record<string, number>;
  rankingTrace?: IInferenceTrace;
}

interface IRankingFlight {
  revision: number;
  key: string;
  signature: string;
  priority: boolean;
  preempted: boolean;
  controller: AbortController;
  promise: Promise<ICachedRanking | undefined>;
  inferenceId?: string | null;
  observers: Set<(trace: IInferenceTrace) => void>;
}

type InferenceObserver = (
  trace: IInferenceTrace,
  phase: "requested" | "deadline" | "missing"
) => void;

let config = { ...defaultSmartRankingConfig };
let providers = normalizeSmartRankingProviders(undefined, config);
let status: ISmartRankingStatus = {
  state: "off",
  message: "Smart ranking is off.",
};
let initialization: Promise<void> | undefined;
let initialized = false;
let settingsReloadRequired = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let controller: AbortController | undefined;
let flight: IRankingFlight | undefined;
let refreshing = false;
let revision = 0;
let learningDataRevision = 0;
let learningClearPending = false;
let lastRequest = 0;
let retryAfter = 0;
let rateLimitDelay = RETRY_DELAY;
// Auth/config failures pause requests until the configuration changes.
let pausedRevision: number | undefined;
let requestControlIdentity = "";
let dailyUsage = { day: "", count: 0 };
let lastObserved: { id: number; domain: string } | undefined;
let saveQueue = Promise.resolve();
let observationQueue = Promise.resolve();
let configurationQueue: Promise<unknown> = Promise.resolve();
const relations = new TabRelations();
const usage = new Map<string, IDomainUsage>();
const cache = new Map<string, ICachedRanking>();

export function initSmartRanking(allowStartupPrefetch?: () => boolean): void {
  void initialize().catch(() => {});
  chrome.tabs.onCreated.addListener((tab) => {
    queueObservation(() => relations.update(tab));
    scheduleSmartRanking();
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    queueObservation(() => observeTab(tabId, true));
    scheduleSmartRanking();
  });
  chrome.windows.onFocusChanged.addListener(() => {
    queueObservation(observeActiveTab);
    scheduleSmartRanking();
  });
  // Title-only changes do not affect cached plans, so they are ignored.
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url || change.status === "complete") {
      queueObservation(async () => {
        relations.update(tab);
        if (tab.active) await observeTab(tabId);
      });
      scheduleSmartRanking();
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    queueObservation(() => relations.close(tabId));
    scheduleSmartRanking();
  });
  chrome.tabs.onReplaced.addListener((addedId, removedId) => {
    queueObservation(async () => {
      const tab = await chrome.tabs.get(addedId);
      relations.replace(removedId, tab);
      if (tab.active) await observeTab(addedId);
    });
    scheduleSmartRanking();
  });
  chrome.permissions.onRemoved.addListener(() => {
    revision += 1;
    controller?.abort();
    cache.clear();
    persistCache();
    scheduleSmartRanking();
  });
  scheduleSmartRanking(allowStartupPrefetch);
}

function initialize(): Promise<void> {
  if (!initialization) {
    initialization = (async () => {
      // Credentials are available to extension pages and the worker, not injected scripts.
      await chrome.storage.local.setAccessLevel({
        accessLevel: "TRUSTED_CONTEXTS",
      });
      const saved = await chrome.storage.local.get([
        CONFIG_KEY,
        PROVIDERS_KEY,
        HISTORY_KEY,
        USAGE_COUNTER_KEY,
        LEARNING_CLEAR_PENDING_KEY,
      ]);
      const counter = saved[USAGE_COUNTER_KEY];
      if (
        typeof counter?.day === "string" &&
        Number.isInteger(counter.count) &&
        counter.count >= 0
      )
        dailyUsage = { day: counter.day, count: counter.count };
      if (saved[LEARNING_CLEAR_PENDING_KEY] === true) {
        setActivityCollectionSuspended(true);
        config = normalizeSmartRankingConfig(saved[CONFIG_KEY]);
        providers = normalizeSmartRankingProviders(
          saved[PROVIDERS_KEY],
          config
        );
        learningClearPending = true;
        const services = await getActivityService();
        if (!services) throw new Error("Activity storage is unavailable.");
        await services.repository.clearLearningData();
        await removeLearningStorage();
        delete saved[HISTORY_KEY];
      }
      // Replace only the former default, preserving credentials and custom endpoints.
      const legacyEndpoint =
        "https://dashscope.aliyuncs.com/compatible-mode/v1/systemone";
      const endpoint = defaultSmartRankingProviders.bailian.endpoint;
      const migrated: Record<string, unknown> = {};
      if (
        saved[CONFIG_KEY]?.provider === "bailian" &&
        saved[CONFIG_KEY]?.endpoint === legacyEndpoint
      ) {
        saved[CONFIG_KEY] = { ...saved[CONFIG_KEY], endpoint };
        migrated[CONFIG_KEY] = saved[CONFIG_KEY];
      }
      if (saved[PROVIDERS_KEY]?.bailian?.endpoint === legacyEndpoint) {
        saved[PROVIDERS_KEY] = {
          ...saved[PROVIDERS_KEY],
          bailian: { ...saved[PROVIDERS_KEY].bailian, endpoint },
        };
        migrated[PROVIDERS_KEY] = saved[PROVIDERS_KEY];
      }
      if (Object.keys(migrated).length) {
        await chrome.storage.local.set(migrated);
      }
      config = normalizeSmartRankingConfig(saved[CONFIG_KEY]);
      setActivityCollectionEnabled(config.enabled);
      setActivityCollectionSuspended(false);
      providers = normalizeSmartRankingProviders(saved[PROVIDERS_KEY], config);
      if (Array.isArray(saved[HISTORY_KEY])) {
        for (const entry of saved[HISTORY_KEY].slice(0, MAX_DOMAINS)) {
          if (
            Array.isArray(entry) &&
            typeof entry[0] === "string" &&
            entry[0].length <= 253 &&
            Number.isFinite(entry[1]?.visits) &&
            entry[1].visits >= 0 &&
            entry[1].visits <= 10000 &&
            Number.isFinite(entry[1]?.lastVisit) &&
            entry[1]?.from &&
            typeof entry[1].from === "object"
          ) {
            const from: Record<string, number> = {};
            for (const [domain, count] of Object.entries(entry[1].from).slice(
              0,
              MAX_DOMAINS
            )) {
              if (
                domain.includes(".") &&
                typeof count === "number" &&
                Number.isFinite(count) &&
                count >= 0 &&
                count <= 10000
              )
                from[domain] = count;
            }
            usage.set(entry[0], {
              visits: entry[1].visits,
              lastVisit: entry[1].lastVisit,
              from,
            });
          }
        }
      }
      const session = await chrome.storage.session.get([
        CACHE_KEY,
        TAB_RELATIONS_KEY,
        REQUEST_CONTROL_KEY,
      ]);
      requestControlIdentity = await getRequestControlIdentity(config);
      restoreRequestControl(session[REQUEST_CONTROL_KEY]);
      if (config.enabled) {
        relations.restore(
          session[TAB_RELATIONS_KEY],
          await chrome.tabs.query({})
        );
        persistRelations();
      } else {
        await chrome.storage.session.remove(TAB_RELATIONS_KEY);
      }
      if (Array.isArray(session[CACHE_KEY])) {
        for (const entry of session[CACHE_KEY].slice(-MAX_CACHE_ENTRIES)) {
          if (!Array.isArray(entry)) continue;
          const [key, value] = entry;
          if (
            typeof key === "string" &&
            value &&
            value.provider === config.provider &&
            value.endpoint === config.endpoint &&
            typeof value.signature === "string" &&
            value.createdAt <= Date.now() &&
            Date.now() - value.createdAt < CACHE_DURATION &&
            Number.isFinite(value.confidence) &&
            value.confidence >= 0 &&
            value.confidence <= 1 &&
            value.probabilities &&
            typeof value.probabilities === "object" &&
            Object.keys(value.probabilities).length >= 1 &&
            Object.keys(value.probabilities).length <= 255 &&
            Object.entries(value.probabilities).every(
              ([id, probability]) =>
                /^tab_\d+$/.test(id) &&
                typeof probability === "number" &&
                Number.isFinite(probability) &&
                probability >= 0 &&
                probability <= 1
            ) &&
            isValidRankingProbabilitySum(value.probabilities, config.provider)
          ) {
            const { inferenceId, ...legacy } = value;
            const hasInferenceId =
              typeof inferenceId === "string" &&
              /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
                inferenceId
              );
            cache.set(
              key,
              hasInferenceId ? { ...legacy, inferenceId } : legacy
            );
          }
        }
      }
      status =
        config.enabled && pausedRevision === revision
          ? {
              state: "error",
              message: "Requests are paused until settings change.",
            }
          : config.enabled
          ? {
              state: "waiting",
              message: "Waiting for a prediction for the active tab.",
            }
          : { state: "off", message: "Smart ranking is off." };
      initialized = true;
    })().catch(() => {
      initialization = undefined;
      settingsReloadRequired = true;
      if (learningClearPending) setActivityCollectionEnabled(false);
      status = {
        state: "error",
        message: "Could not load smart ranking settings.",
      };
      // A failed read must never present defaults as the saved configuration.
      // Callers can retry once storage is available without restarting the worker.
      throw new Error(status.message);
    });
  }
  return initialization;
}

export async function getSmartRankingSettings(): Promise<ISmartRankingSettings> {
  await initialize();
  settingsReloadRequired = false;
  return {
    config: { ...config },
    providers: normalizeSmartRankingProviders(providers, config),
    status: { ...status },
  };
}

/** Save API fields only; a draft can never change the live enabled state. */
export function saveSmartRankingConfig(
  value: unknown,
  providerValues?: unknown
): Promise<ISmartRankingSettings> {
  const draft = normalizeSmartRankingConfig(value);
  return updateSmartRankingConfig(() => {
    const next = { ...draft, enabled: config.enabled };
    return {
      next,
      nextProviders: normalizeSmartRankingProviders(
        providerValues,
        next,
        providers
      ),
      apiChanged: true,
    };
  });
}

/** Toggle using saved API fields, without reading or saving the UI's API draft. */
export function setSmartRankingEnabled(
  enabled: boolean
): Promise<ISmartRankingSettings> {
  if (typeof enabled !== "boolean")
    return Promise.reject(new Error("Invalid smart ranking switch state."));
  return updateSmartRankingConfig(() => ({
    next: { ...config, enabled },
    nextProviders: providers,
    apiChanged: false,
  }));
}

function updateSmartRankingConfig(
  prepare: () => {
    next: ISmartRankingConfig;
    nextProviders: ISmartRankingProviders;
    apiChanged: boolean;
  }
): Promise<ISmartRankingSettings> {
  const pending = configurationQueue.then(async () => {
    await initialize();
    // A failed read must not permit a stale draft to overwrite credentials.
    if (settingsReloadRequired)
      throw new Error("Reload smart ranking settings before saving.");
    try {
      const { next, nextProviders, apiChanged } = prepare();
      if (next.enabled) {
        const origin = getRankingPermissionOrigin(next);
        if (!next.apiKey)
          throw new Error("Enter an API Key before enabling smart ranking.");
        if (!(await chrome.permissions.contains({ origins: [origin] })))
          throw new Error("Grant access to the selected provider.");
      }
      const nextRequestControlIdentity = await getRequestControlIdentity(next);
      await chrome.storage.local.set({
        [CONFIG_KEY]: next,
        ...(apiChanged ? { [PROVIDERS_KEY]: nextProviders } : {}),
      });
      await observationQueue;
      config = next;
      providers = nextProviders;
      requestControlIdentity = nextRequestControlIdentity;
      advanceActivityConfigRevision();
      setActivityCollectionEnabled(next.enabled && !learningClearPending);
      const wasPaused = pausedRevision === revision;
      revision += 1;
      controller?.abort();
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      cache.clear();
      lastObserved = undefined;
      if (apiChanged) {
        retryAfter = 0;
        rateLimitDelay = RETRY_DELAY;
        pausedRevision = undefined;
        lastRequest = 0;
      } else if (wasPaused) pausedRevision = revision;
      await persistRequestControl();
      persistCache();
      if (!next.enabled) {
        relations.clear();
        persistRelations();
      } else {
        queueObservation(async () => {
          relations.restore(relations.serialize(), await chrome.tabs.query({}));
          await observeActiveTab();
        });
      }
      status = !next.enabled
        ? { state: "off", message: "Smart ranking is off." }
        : pausedRevision === revision
        ? {
            state: "error",
            message: "Requests are paused until API settings change.",
          }
        : {
            state: "waiting",
            message: "Predictions are prepared in the background.",
          };
      scheduleSmartRanking();
    } catch (error) {
      status = {
        state: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not update smart ranking.",
      };
    }
    return getSmartRankingSettings();
  });
  configurationQueue = pending.catch(() => undefined);
  return pending;
}

export async function resetSmartRanking(): Promise<void> {
  await updateSmartRankingConfig(() => ({
    next: { ...defaultSmartRankingConfig },
    nextProviders: normalizeSmartRankingProviders(
      defaultSmartRankingProviders,
      defaultSmartRankingConfig
    ),
    apiChanged: true,
  }));
  usage.clear();
  persistHistory();
}

/** Persist the recovery boundary before clearing learning data across stores. */
export async function prepareSmartRankingLearningClear(): Promise<void> {
  await initialize();
  learningClearPending = true;
  setActivityCollectionSuspended(true);
  await chrome.storage.local.set({ [LEARNING_CLEAR_PENDING_KEY]: true });
}

/** Clear learning evidence without changing settings or the request budget. */
export async function clearSmartRankingLearningData(): Promise<void> {
  await initialize();
  learningClearPending = true;
  setActivityCollectionSuspended(true);
  const previousRevision = revision;
  revision += 1;
  learningDataRevision += 1;
  if (pausedRevision === previousRevision) pausedRevision = revision;
  controller?.abort();
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  cache.clear();

  // Running observations finish before the boundary; queued old events are skipped.
  // New events wait for persistence and begin a fresh observation chain.
  const cleared = observationQueue.then(async () => {
    usage.clear();
    relations.clear();
    lastObserved = undefined;
    const persisted = saveQueue.then(removeLearningStorage);
    saveQueue = persisted.catch(() => {});
    await persisted;
  });
  observationQueue = cleared.catch(() => {});
  await cleared;
  readiness = emptyReadiness();
  setActivityCollectionEnabled(config.enabled);
  setActivityCollectionSuspended(false);
  if (pausedRevision !== revision) {
    status = config.enabled
      ? {
          state: "waiting",
          message: "Waiting for a prediction for the active tab.",
        }
      : { state: "off", message: "Smart ranking is off." };
  }
}

async function removeLearningStorage(): Promise<void> {
  const results = await Promise.allSettled([
    chrome.storage.local.remove(HISTORY_KEY),
    chrome.storage.session.remove([CACHE_KEY, TAB_RELATIONS_KEY]),
  ]);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
  await chrome.storage.local.remove(LEARNING_CLEAR_PENDING_KEY);
  learningClearPending = false;
}

/** A local telemetry snapshot; never schedules a request or waits for storage. */
export function freezeRankingPlanForActivity(
  input: IRankingInput
): IRankingPlan | undefined {
  try {
    if (!config.enabled || learningClearPending) return;
    const plan = createRankingPlan(input, usage, Date.now(), relations);
    return plan ? freezeSnapshot(JSON.parse(JSON.stringify(plan))) : undefined;
  } catch {
    return;
  }
}

function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeSnapshot);
    Object.freeze(value);
  }
  return value;
}

/** Reading the cache never waits for a model or pushes changes into an open popup. */
export async function getSmartRankingSnapshot(
  input: IRankingInput
): Promise<IRankingSnapshot & { pending: boolean }> {
  const requestedLearningRevision = learningDataRevision;
  const fallback = {
    tabs: input.visibleTabs,
    tabProbabilities: {} as Record<string, number>,
    pending: false,
  };
  try {
    await initialize();
    await observationQueue;
  } catch {
    return fallback;
  }
  if (
    !config.enabled ||
    learningClearPending ||
    requestedLearningRevision !== learningDataRevision
  )
    return fallback;
  const plan = createRankingPlan(input, usage, Date.now(), relations);
  if (!plan) return fallback;
  const prediction = getCachedPrediction(plan, true);
  if (!prediction) {
    scheduleSmartRanking();
    return { ...fallback, pending: true };
  }
  return { ...createSnapshot(input, prediction), pending: false };
}

/** An explicit popup miss requests this opening's plan without the background delay. */
export async function requestSmartRankingSnapshot(
  input: IRankingInput,
  onInference?: InferenceObserver
): Promise<IRankingSnapshot | undefined> {
  const requestedLearningRevision = learningDataRevision;
  try {
    await initialize();
    await observationQueue;
  } catch {
    return;
  }
  if (
    !config.enabled ||
    learningClearPending ||
    requestedLearningRevision !== learningDataRevision
  )
    return;
  const requestedRevision = revision;
  const plan = createRankingPlan(input, usage, Date.now(), relations);
  if (!plan) return;
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  let observed: IInferenceTrace | undefined;
  let deadline = false;
  let settled = false;
  const notify = (
    trace: IInferenceTrace,
    phase: Parameters<InferenceObserver>[1]
  ) => {
    try {
      onInference?.({ ...trace }, phase);
    } catch {
      /* Recording never changes a request. */
    }
  };
  const observe = (trace: IInferenceTrace) => {
    if (observed?.inferenceId === trace.inferenceId) return;
    observed = trace;
    notify(trace, "requested");
    if (deadline) notify(trace, "deadline");
    else if (settled) notify(trace, "missing");
  };
  const prediction = await Promise.race([
    requestPrediction(plan, true, requestedRevision, observe),
    new Promise<undefined>((resolve) => {
      waitTimer = setTimeout(() => {
        deadline = true;
        if (observed) notify(observed, "deadline");
        resolve(undefined);
      }, POPUP_WAIT);
    }),
  ]);
  settled = true;
  if (waitTimer !== undefined) clearTimeout(waitTimer);
  if (
    !prediction ||
    requestedRevision !== revision ||
    !config.enabled ||
    learningClearPending
  ) {
    if (!deadline)
      notify(
        observed || { inferenceId: null, source: "none", cacheAgeMs: null },
        "missing"
      );
    return;
  }
  return createSnapshot(input, prediction);
}

function createSnapshot(
  input: IRankingInput,
  prediction: ICachedRanking
): IRankingSnapshot {
  const tabs = applyRanking(input, prediction.probabilities);
  const tabProbabilities: Record<string, number> = {};
  for (const tab of tabs) {
    const probability = prediction.probabilities[`tab_${tab.id}`];
    if (
      typeof probability === "number" &&
      Number.isFinite(probability) &&
      probability >= 0 &&
      probability <= 1
    )
      tabProbabilities[String(tab.id)] = probability;
  }
  return {
    tabs,
    tabProbabilities,
    rankingTrace: predictionTrace(prediction),
  };
}

function getCachedPrediction(
  plan: IRankingPlan,
  track = false
): ICachedRanking | undefined {
  const prediction = cache.get(plan.key);
  const reason: CacheMissReason | null = !prediction
    ? "absent"
    : prediction.provider !== config.provider
    ? "provider"
    : prediction.endpoint !== config.endpoint
    ? "endpoint"
    : prediction.signature !== plan.signature
    ? "signature"
    : !(Date.now() - prediction.createdAt < CACHE_DURATION)
    ? "expired"
    : null;
  if (track) {
    if (reason) readiness.cacheMisses[reason]++;
    else readiness.cacheHits++;
  }
  if (!reason) return prediction;
}

export function scheduleSmartRanking(allow?: () => boolean): void {
  // Keep startup prefetch while saved settings load; defaults may still be off.
  if (initialized && !config.enabled) {
    countPrefetchSkip("disabled");
    return;
  }
  readiness.prefetchScheduled++;
  if (timer !== undefined) {
    readiness.prefetchDebounced++;
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    timer = undefined;
    void refreshRanking(allow);
  }, PREFETCH_DWELL);
}

async function refreshRanking(allow?: () => boolean): Promise<void> {
  const requestedLearningRevision = learningDataRevision;
  try {
    await initialize();
    await observationQueue;
  } catch {
    countPrefetchSkip("error");
    return;
  }
  // An alarm may wake this worker only to checkpoint local browsing time.
  // Evaluate after initialization so the wake event can establish ownership.
  if (allow && !allow()) {
    countPrefetchSkip("context_changed");
    return;
  }
  if (
    !config.enabled ||
    learningClearPending ||
    refreshing ||
    requestedLearningRevision !== learningDataRevision
  ) {
    countPrefetchSkip(
      !config.enabled
        ? "disabled"
        : learningClearPending
        ? "clear_pending"
        : refreshing
        ? "busy"
        : "context_changed"
    );
    return;
  }
  refreshing = true;
  const requestedRevision = revision;
  const requestConfig = { ...config };
  try {
    const origin = getRankingPermissionOrigin(requestConfig);
    const granted = await chrome.permissions.contains({ origins: [origin] });
    if (requestedRevision !== revision) {
      countPrefetchSkip("context_changed");
      return;
    }
    if (!requestConfig.apiKey || !granted) {
      countPrefetchSkip("unconfigured");
      cache.clear();
      persistCache();
      status = {
        state: "unconfigured",
        message:
          "Save an API Key and grant provider access to enable predictions.",
      };
      return;
    }
    const [settings, registry, activeTabs] = await Promise.all([
      SettingsService.getSettings(),
      TabService.getTabRegistry(),
      chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    ]);
    if (requestedRevision !== revision) {
      countPrefetchSkip("context_changed");
      return;
    }
    const active = activeTabs[0];
    if (!active || active.id === undefined) {
      countPrefetchSkip("no_active_tab");
      return;
    }
    const input = createRankingInput(
      registry,
      settings.isShowingTabsFromAllWindows,
      active.windowId
    );
    // The registry normally catches up within the dwell; skip a stale view.
    if (input.activeTabId !== active.id) {
      countPrefetchSkip("stale_registry");
      return;
    }
    const plan = createRankingPlan(input, usage, Date.now(), relations);
    if (!plan) {
      countPrefetchSkip("no_candidates");
      return;
    }
    await requestPrediction(plan, false, requestedRevision);
  } catch {
    if (requestedRevision !== revision) return;
    countPrefetchSkip("error");
    status = {
      state: "error",
      message: "Could not prepare smart ranking. Visit order is preserved.",
    };
  } finally {
    refreshing = false;
    if (
      requestedRevision !== revision &&
      config.enabled &&
      !learningClearPending &&
      requestedLearningRevision === learningDataRevision
    )
      scheduleSmartRanking();
  }
}

async function requestPrediction(
  plan: IRankingPlan,
  priority: boolean,
  requestedRevision: number,
  onInference?: (trace: IInferenceTrace) => void
): Promise<ICachedRanking | undefined> {
  while (
    config.enabled &&
    !learningClearPending &&
    requestedRevision === revision
  ) {
    const previous = getCachedPrediction(plan);
    if (previous) {
      if (onInference) safelyObserve(onInference, predictionTrace(previous));
      return previous;
    }
    const current = flight;
    if (current) {
      if (
        current.revision === requestedRevision &&
        current.key === plan.key &&
        current.signature === plan.signature &&
        !current.preempted
      ) {
        if (priority) current.priority = true;
        attachInferenceObserver(current, onInference);
        return current.promise;
      }
      if (!priority) {
        countPrefetchSkip("in_flight");
        return;
      }
      if (!current.priority && !current.preempted) {
        current.preempted = true;
        current.controller.abort();
      }
      // Wait for cancellation/settlement before sending another model request.
      await current.promise;
      continue;
    }
    if (pausedRevision === requestedRevision) {
      if (!priority) countPrefetchSkip("paused");
      return;
    }
    resetDailyUsageIfNeeded();
    if (
      dailyUsage.count >=
      (priority ? DAILY_REQUEST_LIMIT : DAILY_PREFETCH_LIMIT)
    ) {
      if (!priority) countPrefetchSkip("budget");
      status = {
        state: "waiting",
        message: `Daily request limit reached (${dailyUsage.count} today). Visit order is used until tomorrow.`,
      };
      return;
    }
    const wait =
      Math.max(priority ? 0 : lastRequest + REQUEST_INTERVAL, retryAfter) -
      Date.now();
    if (wait > 0) {
      if (!priority) {
        countPrefetchSkip(retryAfter > Date.now() ? "backoff" : "interval");
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          void refreshRanking();
        }, wait);
      }
      return;
    }
    const next: IRankingFlight = {
      revision: requestedRevision,
      key: plan.key,
      signature: plan.signature,
      priority,
      preempted: false,
      controller: new AbortController(),
      promise: Promise.resolve(undefined),
      observers: new Set(),
    };
    attachInferenceObserver(next, onInference);
    flight = next;
    controller = next.controller;
    const requestConfig = { ...config };
    const requestedLearningRevision = learningDataRevision;
    next.promise = Promise.resolve()
      .then(() => runPrediction(next, requestConfig, plan))
      .finally(() => {
        next.observers.clear();
        if (flight === next) flight = undefined;
        if (controller === next.controller) controller = undefined;
        if (
          config.enabled &&
          !learningClearPending &&
          requestedLearningRevision === learningDataRevision
        )
          scheduleSmartRanking();
      });
    return next.promise;
  }
}

function predictionTrace(prediction: ICachedRanking): IInferenceTrace {
  return {
    inferenceId: prediction.inferenceId || null,
    source: "remote",
    cacheAgeMs: Math.max(0, Date.now() - prediction.createdAt),
  };
}

function safelyObserve(
  observer: (trace: IInferenceTrace) => void,
  trace: IInferenceTrace
): void {
  try {
    observer(trace);
  } catch {
    /* Telemetry must not affect the shared flight. */
  }
}

function attachInferenceObserver(
  request: IRankingFlight,
  observer?: (trace: IInferenceTrace) => void
): void {
  if (!observer) return;
  if (request.inferenceId !== undefined) {
    safelyObserve(observer, {
      inferenceId: request.inferenceId,
      source: "remote",
      cacheAgeMs: 0,
    });
  } else if (request.observers.size < 64) {
    request.observers.add(observer);
  }
}

async function runPrediction(
  request: IRankingFlight,
  requestConfig: ISmartRankingConfig,
  plan: IRankingPlan
): Promise<ICachedRanking | undefined> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let inferenceId: string | null = null;
  let startedClock = 0;
  let inferenceFinished = false;
  try {
    const origin = getRankingPermissionOrigin(requestConfig);
    const granted = await chrome.permissions.contains({ origins: [origin] });
    if (
      request.revision !== revision ||
      request.preempted ||
      !config.enabled ||
      learningClearPending
    )
      return;
    if (!requestConfig.apiKey || !granted) {
      cache.clear();
      persistCache();
      status = {
        state: "unconfigured",
        message:
          "Save an API Key and grant provider access to enable predictions.",
      };
      return;
    }
    timeout = setTimeout(() => request.controller.abort(), REQUEST_TIMEOUT);
    lastRequest = Date.now();
    countRequest();
    status = {
      state: "waiting",
      message: "Preparing predictions…",
    };
    const startedAt = Date.now();
    startedClock = performance.now();
    if (request.priority) readiness.requests.popupMiss++;
    else readiness.requests.prefetch++;
    inferenceId = startRankingInference({
      plan,
      provider: requestConfig.provider,
      trigger: request.priority ? "popup_miss" : "prefetch",
      startedAt,
    });
    request.inferenceId = inferenceId;
    for (const observer of request.observers) {
      safelyObserve(observer, { inferenceId, source: "remote", cacheAgeMs: 0 });
    }
    request.observers.clear();
    const result = await requestTabRanking(
      requestConfig,
      plan.state,
      plan.criteria,
      request.controller.signal
    );
    finishRankingInference(inferenceId, {
      status: "succeeded",
      finishedAt: Date.now(),
      elapsedMs: Math.max(0, performance.now() - startedClock),
      result,
    });
    inferenceFinished = true;
    if (
      request.revision !== revision ||
      request.preempted ||
      !config.enabled ||
      learningClearPending
    )
      return;
    const prediction: ICachedRanking = {
      provider: requestConfig.provider,
      endpoint: requestConfig.endpoint,
      signature: plan.signature,
      probabilities: result.probabilities,
      confidence: result.confidence,
      ...(inferenceId ? { inferenceId } : {}),
      createdAt: Date.now(),
    };
    cache.delete(plan.key);
    cache.set(plan.key, prediction);
    while (cache.size > MAX_CACHE_ENTRIES)
      cache.delete(cache.keys().next().value!);
    persistCache();
    rateLimitDelay = RETRY_DELAY;
    status = {
      state: "ready",
      message: `Prediction ready. ${dailyUsage.count} requests today.`,
      updatedAt: Date.now(),
    };
    await persistRequestControl();
    return prediction;
  } catch (error) {
    if (inferenceId && !inferenceFinished) {
      finishRankingInference(inferenceId, {
        status:
          request.controller.signal.aborted || request.preempted
            ? "aborted"
            : "failed",
        finishedAt: Date.now(),
        elapsedMs: Math.max(0, performance.now() - startedClock),
        errorCode: error instanceof RankingRequestError ? error.kind : "server",
        httpStatus:
          error instanceof RankingRequestError ? error.httpStatus : null,
      });
    }
    if (
      request.revision !== revision ||
      request.preempted ||
      learningClearPending
    )
      return;
    handleRequestError(error, request.revision);
    await persistRequestControl();
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

function handleRequestError(error: unknown, requestRevision: number): void {
  const kind = error instanceof RankingRequestError ? error.kind : "server";
  const message =
    error instanceof Error
      ? error.message
      : "Smart ranking is unavailable. Visit order is preserved.";
  if (kind === "auth" || kind === "config") {
    // Retrying cannot succeed; wait for the user to update the settings.
    pausedRevision = requestRevision;
    status = {
      state: "error",
      message: `${message} Requests are paused until settings change.`,
    };
    return;
  }
  if (kind === "rate") {
    retryAfter = Date.now() + rateLimitDelay;
    rateLimitDelay = Math.min(rateLimitDelay * 2, MAX_RATE_LIMIT_DELAY);
  } else {
    // Timeouts surface as cancellation and back off like network failures.
    retryAfter = Date.now() + RETRY_DELAY;
  }
  status = { state: "error", message };
}

async function getRequestControlIdentity(
  value: ISmartRankingConfig
): Promise<string> {
  // Session state must not duplicate the credential stored in trusted local storage.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([value.provider, value.endpoint, value.apiKey])
    )
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function restoreRequestControl(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const saved = value as IRequestControl;
  if (
    saved.identity !== requestControlIdentity ||
    typeof saved.paused !== "boolean" ||
    !Number.isFinite(saved.retryAfter) ||
    saved.retryAfter < 0 ||
    saved.retryAfter > Date.now() + MAX_RATE_LIMIT_DELAY ||
    !Number.isFinite(saved.rateLimitDelay) ||
    saved.rateLimitDelay < RETRY_DELAY ||
    saved.rateLimitDelay > MAX_RATE_LIMIT_DELAY ||
    !Number.isFinite(saved.lastRequest) ||
    saved.lastRequest < 0 ||
    saved.lastRequest > Date.now()
  )
    return;
  retryAfter = saved.retryAfter;
  rateLimitDelay = saved.rateLimitDelay;
  lastRequest = saved.lastRequest;
  if (saved.paused) pausedRevision = revision;
}

function persistRequestControl(): Promise<void> {
  const snapshot: IRequestControl = {
    identity: requestControlIdentity,
    paused: pausedRevision === revision,
    retryAfter,
    rateLimitDelay,
    lastRequest,
  };
  saveQueue = saveQueue
    .then(() => chrome.storage.session.set({ [REQUEST_CONTROL_KEY]: snapshot }))
    .catch(() => {});
  return saveQueue;
}

function getDay(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function resetDailyUsageIfNeeded(): void {
  const day = getDay();
  if (dailyUsage.day !== day) dailyUsage = { day, count: 0 };
}

function countRequest(): void {
  resetDailyUsageIfNeeded();
  dailyUsage.count += 1;
  const snapshot = { ...dailyUsage };
  saveQueue = saveQueue
    .then(() => chrome.storage.local.set({ [USAGE_COUNTER_KEY]: snapshot }))
    .catch(() => {});
}

/** Records visits as they happen, independent of model scheduling. */
async function observeTab(
  tabId: number,
  activationEvent = false
): Promise<void> {
  await initialize();
  if (!config.enabled || learningClearPending) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!activationEvent && !tab.active) return;
    const window = await chrome.windows.get(tab.windowId);
    if (!window.focused || learningClearPending) return;
    relations.recordVisit(tab);
    const page = getPublicTabMetadata(tab);
    if (page) recordVisit(tabId, page.domain);
    else lastObserved = undefined;
  } catch {
    // The tab or window may have closed meanwhile.
  }
}

async function observeActiveTab(): Promise<void> {
  try {
    const [active] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    if (active?.id !== undefined) await observeTab(active.id);
  } catch {
    // Ignore transient window state.
  }
}

function recordVisit(tabId: number, domain: string): void {
  if (lastObserved?.id === tabId && lastObserved.domain === domain) return;
  const history = usage.get(domain) || { visits: 0, lastVisit: 0, from: {} };
  const now = Date.now();
  // Rebase every counter before advancing their shared decay timestamp.
  history.visits = Math.min(
    10000,
    decayCount(history.visits, history.lastVisit, now) + 1
  );
  for (const source of Object.keys(history.from)) {
    history.from[source] = decayCount(
      history.from[source],
      history.lastVisit,
      now
    );
  }
  history.lastVisit = now;
  if (lastObserved && lastObserved.id !== tabId) {
    history.from[lastObserved.domain] = Math.min(
      10000,
      (history.from[lastObserved.domain] || 0) + 1
    );
    const domains = Object.keys(history.from);
    if (domains.length > MAX_DOMAINS) delete history.from[domains[0]];
  }
  usage.delete(domain);
  usage.set(domain, history);
  lastObserved = { id: tabId, domain };
  while (usage.size > MAX_DOMAINS) usage.delete(usage.keys().next().value!);
  persistHistory();
}

/** Serialize browser events so activation and navigation observations keep their order. */
function queueObservation(action: () => void | Promise<void>): void {
  const requestedLearningRevision = learningDataRevision;
  observationQueue = observationQueue
    .then(async () => {
      await initialize();
      if (
        !config.enabled ||
        learningClearPending ||
        requestedLearningRevision !== learningDataRevision
      )
        return;
      await action();
      persistRelations();
    })
    .catch(() => {});
}

function persistRelations(): void {
  const snapshot = config.enabled ? relations.serialize() : undefined;
  saveQueue = saveQueue
    .then(() =>
      snapshot
        ? chrome.storage.session.set({ [TAB_RELATIONS_KEY]: snapshot })
        : chrome.storage.session.remove(TAB_RELATIONS_KEY)
    )
    .catch(() => {});
}

function persistHistory(): void {
  const history = JSON.parse(JSON.stringify(Array.from(usage)));
  saveQueue = saveQueue
    .then(() => chrome.storage.local.set({ [HISTORY_KEY]: history }))
    .catch(() => {});
}

function persistCache(): void {
  const predictions = Array.from(cache);
  saveQueue = saveQueue
    .then(() => chrome.storage.session.set({ [CACHE_KEY]: predictions }))
    .catch(() => {});
}
