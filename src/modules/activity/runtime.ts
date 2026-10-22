import uuid from "../../platform/uuid";
import type { ICollectionToken } from "./contracts";

const STORAGE_KEY = "activityRuntime";
const MAX_TAB_KEYS = 2_000;
const UUID =
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

interface IRuntimeSource {
  getControl(): Promise<ICollectionToken & { collectionEnabled: boolean }>;
}

interface ISessionStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface IRuntimeState extends ICollectionToken {
  recordVersion: 1;
  runtimeSessionId: string;
  tabKeys: [number, string][];
}

export interface IRuntimeIdentity {
  runtimeSessionId: string;
  workerRunId: string;
}

/** Background-only instance identities. No navigation or collection listeners. */
export class ActivityRuntime {
  private state: IRuntimeState | undefined;
  private pending: Promise<unknown> = Promise.resolve();
  private readonly workerRunId = uuid();

  constructor(
    private source: IRuntimeSource,
    private storage: ISessionStorage = chrome.storage.session
  ) {}

  initialize(token: ICollectionToken): Promise<IRuntimeIdentity | null> {
    return this.update(token, (state) => ({
      runtimeSessionId: state.runtimeSessionId,
      workerRunId: this.workerRunId,
    }));
  }

  getTabKey(tabId: number, token: ICollectionToken): Promise<string | null> {
    if (!isTabId(tabId)) return Promise.resolve(null);
    return this.update(token, (state, enabled) => {
      if (!enabled) return null;
      const existing = state.tabKeys.find(([id]) => id === tabId);
      if (existing) return existing[1];
      // Do not evict live instances and silently give them another identity.
      if (state.tabKeys.length >= MAX_TAB_KEYS) return null;
      const tabKey = uuid();
      state.tabKeys.push([tabId, tabKey]);
      return tabKey;
    });
  }

  removeTab(tabId: number, token: ICollectionToken): Promise<boolean> {
    if (!isTabId(tabId)) return Promise.resolve(false);
    return this.update(token, (state) => {
      state.tabKeys = state.tabKeys.filter(([id]) => id !== tabId);
      return true;
    }).then(Boolean);
  }

  replaceTab(
    addedTabId: number,
    removedTabId: number,
    token: ICollectionToken
  ): Promise<boolean> {
    if (!isTabId(addedTabId) || !isTabId(removedTabId)) {
      return Promise.resolve(false);
    }
    return this.update(token, (state, enabled) => {
      if (!enabled) return false;
      const previous = state.tabKeys.find(([id]) => id === removedTabId);
      // Missing evidence never links two instances based on a matching URL.
      if (!previous) return false;
      state.tabKeys = state.tabKeys.filter(
        ([id]) => id !== removedTabId && id !== addedTabId
      );
      state.tabKeys.push([addedTabId, previous[1]]);
      return true;
    }).then(Boolean);
  }

  reconcileTabs(tabIds: number[], token: ICollectionToken): Promise<boolean> {
    if (tabIds.length > MAX_TAB_KEYS || !tabIds.every(isTabId)) {
      return Promise.resolve(false);
    }
    const liveIds = new Set(tabIds);
    return this.update(token, (state) => {
      state.tabKeys = state.tabKeys.filter(([id]) => liveIds.has(id));
      return true;
    }).then(Boolean);
  }

  private update<T>(
    token: ICollectionToken,
    mutate: (state: IRuntimeState, enabled: boolean) => T
  ): Promise<T | null> {
    // Copy tokens now, before this operation waits behind another storage write.
    const expected = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    const operation = this.pending.then(async () => {
      const control = await this.source.getControl();
      if (!isCurrent(control, expected)) return null;
      if (!this.state) {
        const stored = (await this.storage.get(STORAGE_KEY))[STORAGE_KEY];
        this.state = isRuntimeState(stored) ? stored : undefined;
      }
      const previous = this.state;
      const state: IRuntimeState = {
        recordVersion: 1,
        runtimeSessionId: previous?.runtimeSessionId || uuid(),
        ...expected,
        tabKeys:
          previous && isCurrent(previous, expected)
            ? previous.tabKeys.slice()
            : [],
      };
      const result = mutate(state, control.collectionEnabled);
      if (!isCurrent(await this.source.getControl(), expected)) return null;
      const changed =
        !previous ||
        !isCurrent(previous, expected) ||
        state.tabKeys.length !== previous.tabKeys.length ||
        state.tabKeys.some((pair, index) => pair !== previous.tabKeys[index]);
      if (changed) await this.storage.set({ [STORAGE_KEY]: state });
      if (!isCurrent(await this.source.getControl(), expected)) {
        this.state = undefined;
        return null;
      }
      this.state = state;
      return result;
    });
    this.pending = operation.catch(() => {
      // A failed write has no acknowledged identity; reload before the next call.
      this.state = undefined;
    });
    return operation;
  }
}

function isCurrent(
  current: ICollectionToken,
  token: ICollectionToken
): boolean {
  return (
    current.dataEpoch === token.dataEpoch &&
    current.collectionRevision === token.collectionRevision
  );
}

function isTabId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isRuntimeState(value: unknown): value is IRuntimeState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<IRuntimeState>;
  if (
    state.recordVersion !== 1 ||
    typeof state.runtimeSessionId !== "string" ||
    !UUID.test(state.runtimeSessionId) ||
    typeof state.dataEpoch !== "string" ||
    !UUID.test(state.dataEpoch) ||
    !Number.isSafeInteger(state.collectionRevision) ||
    state.collectionRevision! < 0 ||
    !Array.isArray(state.tabKeys) ||
    state.tabKeys.length > MAX_TAB_KEYS
  ) {
    return false;
  }
  const ids = new Set<number>();
  const keys = new Set<string>();
  return state.tabKeys.every((pair: unknown) => {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !isTabId(pair[0]) ||
      typeof pair[1] !== "string" ||
      !UUID.test(pair[1]) ||
      ids.has(pair[0]) ||
      keys.has(pair[1])
    ) {
      return false;
    }
    ids.add(pair[0]);
    keys.add(pair[1]);
    return true;
  });
}
