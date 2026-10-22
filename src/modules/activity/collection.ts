import { getActivityService } from "./service";
import type { IActivityServices } from "./service";
import type { IActivityControl, ICollectionToken } from "./contracts";
import type { IRuntimeIdentity } from "./runtime";
import { ActivityStorageError } from "./database";
import { ActivityCollectionPolicy } from "./collection-policy";

export interface IActivityContext {
  services: IActivityServices;
  control: IActivityControl;
  session: IRuntimeIdentity;
  generation: number;
  configRevision: number;
}

interface ICollectionHooks {
  recover?: (context: IActivityContext) => Promise<void>;
  interrupt?: (context: IActivityContext) => Promise<void>;
}

interface IQueueItem {
  run: () => Promise<void>;
  discard: () => void;
  administrative: boolean;
}

const MAX_PENDING = 128;
const CONFIGURE_RETRY_DELAY = 5_000;

/** A bounded backend queue. Display and tab operations never wait for it. */
export class ActivityCollection {
  private generation = 0;
  private enabled: boolean | undefined;
  private initialized = false;
  private context: IActivityContext | null = null;
  private services: IActivityServices | null = null;
  private configuringGeneration: number | undefined;
  private retryAfter = 0;
  private hooks: ICollectionHooks = {};
  private items: IQueueItem[] = [];
  private running = false;
  private clearing = false;
  private idle: (() => void)[] = [];
  private boundaries = new Set<() => void>();
  private status = { dropped: 0, failures: 0, code: null as string | null };

  constructor(
    private load = getActivityService,
    private liveTabs = () => chrome.tabs.query({}),
    private now = Date.now
  ) {}

  initialize(hooks: ICollectionHooks): void {
    if (this.initialized) return;
    this.initialized = true;
    this.hooks = hooks;
    if (this.enabled !== undefined) this.configure(this.enabled);
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.generation++;
    this.context = null;
    for (const reset of this.boundaries) {
      try {
        reset();
      } catch {
        this.fail();
      }
    }
    if (this.initialized) this.configure(enabled);
  }

  private configure(enabled: boolean): void {
    const generation = this.generation;
    this.configuringGeneration = generation;
    const finish = () => {
      if (this.configuringGeneration !== generation) return;
      this.configuringGeneration = undefined;
      this.retryAfter = this.now() + CONFIGURE_RETRY_DELAY;
    };
    // Start the persistent revision barrier immediately, before a slow queued
    // HMAC/request continuation can try to commit using the old collection round.
    const barrier = (
      this.services ? Promise.resolve(this.services) : this.load()
    )
      .then(async (services) => {
        if (!services) return null;
        this.services = services;
        return {
          services,
          control: await services.repository.setCollectionEnabled(enabled),
        };
      })
      .catch(() => {
        this.fail();
        return null;
      });
    this.enqueue(
      async () => {
        try {
          const prepared = await barrier;
          if (!prepared || generation !== this.generation) return;
          const { services, control } = prepared;
          const session = await services.runtime.initialize(control);
          if (!session || generation !== this.generation) return;
          const context: IActivityContext = {
            services,
            control,
            session,
            generation,
            configRevision: await services.repository.getConfigRevision(),
          };
          if (!enabled) {
            await this.hooks.interrupt?.(context);
            return;
          }
          const tabs = await this.liveTabs();
          if (generation !== this.generation) return;
          const ids = tabs.flatMap((tab) =>
            tab.id === undefined ? [] : [tab.id]
          );
          if (!(await services.runtime.reconcileTabs(ids, control))) return;
          await this.hooks.recover?.(context);
          if (generation === this.generation && !this.clearing)
            this.context = context;
        } finally {
          finish();
        }
      },
      finish,
      true
    );
  }

  request<T>(
    task: (context: IActivityContext) => Promise<T>
  ): Promise<T | null> {
    if (!this.enabled || this.clearing) return Promise.resolve(null);
    if (
      this.initialized &&
      !this.context &&
      this.configuringGeneration !== this.generation &&
      this.now() >= this.retryAfter
    ) {
      // Retry on new activity only. Do not retain or replay events dropped while
      // storage was unavailable, and do not poll an unavailable database.
      this.configure(true);
    }
    const generation = this.generation;
    return new Promise((resolve) => {
      this.enqueue(
        async () => {
          const context = this.context;
          if (!context || generation !== this.generation) {
            resolve(null);
            return;
          }
          const control = await context.services.repository.getControl();
          if (
            generation === this.generation &&
            control.collectionEnabled &&
            (control.dataEpoch !== context.control.dataEpoch ||
              control.collectionRevision !== context.control.collectionRevision)
          ) {
            // An explicit clear starts a new observation boundary. Discard this
            // old task, then reconcile before admitting any new work.
            this.generation++;
            this.context = null;
            for (const reset of this.boundaries) {
              try {
                reset();
              } catch {
                this.fail();
              }
            }
            this.configure(true);
          }
          if (
            generation !== this.generation ||
            !control.collectionEnabled ||
            control.dataEpoch !== context.control.dataEpoch ||
            control.collectionRevision !== context.control.collectionRevision
          ) {
            resolve(null);
            return;
          }
          try {
            const result = await task({ ...context, control });
            resolve(generation === this.generation ? result : null);
          } catch {
            this.fail();
            resolve(null);
          }
        },
        () => resolve(null)
      );
    });
  }

  advanceConfigRevision(): void {
    this.enqueue(
      async () => {
        const services = this.services || (await this.load());
        if (!services) return;
        this.services = services;
        const revision = await services.repository.advanceConfigRevision();
        if (this.context) this.context.configRevision = revision;
      },
      () => {},
      true
    );
  }

  /** Explicit user action; invalidate old producers before either storage awaits. */
  async clearLearningData(
    dataEpoch: string,
    clearLegacy: () => Promise<void>,
    prepare?: () => Promise<void>
  ): Promise<IActivityControl> {
    if (this.clearing) throw new ActivityStorageError("conflict");
    this.clearing = true;
    let invalidated = false;
    try {
      const services = this.services || (await this.load());
      if (!services) throw new ActivityStorageError("unavailable");
      this.services = services;
      const previous = await services.repository.getControl();
      if (previous.dataEpoch !== dataEpoch)
        throw new ActivityStorageError("conflict");
      this.generation++;
      this.context = null;
      invalidated = true;
      for (const reset of this.boundaries) {
        try {
          reset();
        } catch {
          this.fail();
        }
      }
      await prepare?.();
      const control = await services.repository.clearLearningData(dataEpoch);
      await clearLegacy();
      return control;
    } finally {
      this.clearing = false;
      if (invalidated && this.initialized && this.enabled !== undefined)
        this.configure(this.enabled);
    }
  }

  private enqueue(
    run: () => Promise<void>,
    discard: () => void,
    administrative = false
  ): void {
    if (this.items.length >= MAX_PENDING) {
      const replace = administrative
        ? this.items.findIndex((item) => !item.administrative)
        : -1;
      if (replace >= 0) this.items.splice(replace, 1)[0].discard();
      else {
        this.status.dropped++;
        discard();
        return;
      }
      this.status.dropped++;
    }
    this.items.push({ run, discard, administrative });
    if (!this.running) {
      this.running = true;
      void this.drain();
    }
  }

  private async drain(): Promise<void> {
    while (this.items.length) {
      const item = this.items.shift()!;
      try {
        await item.run();
      } catch {
        this.fail();
        item.discard();
      }
    }
    this.running = false;
    this.idle.splice(0).forEach((resolve) => resolve());
  }

  private fail(): void {
    this.status.failures++;
    this.status.code = "activity_unavailable";
  }

  getGeneration(): number {
    return this.generation;
  }
  isEnabled(): boolean {
    return this.enabled === true;
  }
  getToken(): ICollectionToken | null {
    return this.context
      ? {
          dataEpoch: this.context.control.dataEpoch,
          collectionRevision: this.context.control.collectionRevision,
        }
      : null;
  }
  onBoundary(reset: () => void): void {
    this.boundaries.add(reset);
  }
  getStatus() {
    return { ...this.status };
  }
  whenIdle(): Promise<void> {
    return this.running
      ? new Promise((resolve) => this.idle.push(resolve))
      : Promise.resolve();
  }
}

const collection = new ActivityCollection();
const policy = new ActivityCollectionPolicy((enabled) =>
  collection.setEnabled(enabled)
);
export function initActivityCollection(hooks: ICollectionHooks): void {
  collection.initialize(hooks);
}
export function setActivityCollectionEnabled(enabled: boolean): void {
  policy.setRanking(enabled);
}
export function setLocalActivityCollectionEnabled(enabled: boolean): void {
  policy.setLocal(enabled);
}
export function setActivityCollectionSuspended(suspended: boolean): void {
  policy.setSuspended(suspended);
}
export function whenActivityCollectionIdle(): Promise<void> {
  return collection.whenIdle();
}
export function requestActivity<T>(
  task: (context: IActivityContext) => Promise<T>
): Promise<T | null> {
  return collection.request(task);
}
export function queueActivity(
  task: (context: IActivityContext) => Promise<void>
): void {
  void collection.request(task);
}
export function advanceActivityConfigRevision(): void {
  collection.advanceConfigRevision();
}
export function getActivityGeneration(): number {
  return collection.getGeneration();
}
export function isActivityCollectionEnabled(): boolean {
  return collection.isEnabled();
}
export function getCachedCollectionToken(): ICollectionToken | null {
  return collection.getToken();
}
export function onActivityBoundary(reset: () => void): void {
  collection.onBoundary(reset);
}
export function getActivityCollectionStatus() {
  return collection.getStatus();
}

export function clearActivityLearningData(
  dataEpoch: string,
  clearLegacy: () => Promise<void>,
  prepare?: () => Promise<void>
): Promise<IActivityControl> {
  return collection.clearLearningData(dataEpoch, clearLegacy, prepare);
}
