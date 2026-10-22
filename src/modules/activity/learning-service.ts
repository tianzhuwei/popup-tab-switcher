import { ActivityStorageError } from "./database";
import { getActivityService, IActivityServices } from "./service";
import {
  setLocalActivityCollectionEnabled,
  whenActivityCollectionIdle,
} from "./collection";
import { HistoryImporter } from "./history/importer";
import type { ILearningOptions, ILearningStatus } from "./learning-contracts";

const OPTIONS_KEY = "activityLearningOptions";
const CLEAR_PENDING_KEY = "activityLearningClearPending";

interface IDependencies {
  read: () => Promise<{ options?: unknown; clearPending?: boolean }>;
  save: (options: ILearningOptions) => Promise<void>;
  load: () => Promise<IActivityServices | null>;
  hasPermission: () => Promise<boolean>;
  setLocal: (enabled: boolean) => void;
  idle: () => Promise<void>;
  importer: Pick<
    HistoryImporter,
    "initialize" | "setEnabled" | "resume" | "clear"
  >;
}

/** Serializes explicit learning controls without coupling collection to model calls. */
export class LearningCoordinator {
  private options: ILearningOptions = {
    localCollection: false,
    historyImport: false,
  };
  private initialization?: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private dependencies: IDependencies) {}

  initializeListeners(): void {
    this.dependencies.importer.initialize();
  }

  private load(): Promise<void> {
    if (!this.initialization) {
      this.initialization = (async () => {
        const saved = await this.dependencies.read();
        const value = saved.options as Partial<ILearningOptions> | undefined;
        this.options = {
          localCollection: value?.localCollection === true,
          historyImport: value?.historyImport === true && !saved.clearPending,
        };
        // A recovered clear must not automatically import the deleted evidence again.
        if (saved.clearPending) await this.dependencies.save(this.options);
        this.initializeListeners();
        if (
          this.options.historyImport &&
          !(await this.dependencies.hasPermission())
        ) {
          this.options.historyImport = false;
          await this.dependencies.save(this.options);
          await this.dependencies.importer.clear();
        }
        if (!this.options.historyImport) {
          const services = await this.services();
          const history = await services.repository.getHistoryStatus();
          // Retry an interrupted disable/revocation cleanup on the next wake.
          if (history.visits || history.summaries || history.state)
            await this.dependencies.importer.clear();
        }
        await this.apply();
      })().catch((error) => {
        this.initialization = undefined;
        throw error;
      });
    }
    return this.initialization;
  }

  async initialize(): Promise<void> {
    await this.load();
    // Startup work is bounded; subsequent visits or an explicit Continue resume it.
    void this.dependencies.importer.resume().catch(() => undefined);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async services(dataEpoch?: string): Promise<IActivityServices> {
    const services = await this.dependencies.load();
    if (!services) throw new ActivityStorageError("unavailable");
    if (
      dataEpoch &&
      (await services.repository.getControl()).dataEpoch !== dataEpoch
    )
      throw new ActivityStorageError("conflict");
    return services;
  }

  private async apply(): Promise<void> {
    this.dependencies.setLocal(
      this.options.localCollection || this.options.historyImport
    );
    await this.dependencies.idle();
    this.dependencies.importer.setEnabled(this.options.historyImport);
  }

  async status(): Promise<ILearningStatus> {
    await this.load();
    const services = await this.services();
    const control = await services.repository.getControl();
    const [historyPermission, history, summaries] = await Promise.all([
      this.dependencies.hasPermission(),
      services.repository.getHistoryStatus(),
      services.repository.getHistorySummaries(20),
    ]);
    if (
      (await services.repository.getControl()).dataEpoch !== control.dataEpoch
    )
      throw new ActivityStorageError("conflict");
    return {
      dataEpoch: control.dataEpoch,
      options: { ...this.options },
      collectionEnabled: control.collectionEnabled,
      historyPermission,
      history,
      summaries,
      readiness: {},
    };
  }

  update(
    dataEpoch: string,
    options: ILearningOptions
  ): Promise<ILearningStatus> {
    // Validate before enqueueing; callers cannot mutate this object while awaiting permission.
    if (
      !options ||
      typeof options.localCollection !== "boolean" ||
      typeof options.historyImport !== "boolean"
    )
      return Promise.reject(new ActivityStorageError("invalid_record"));
    const next = {
      localCollection: options.localCollection,
      historyImport: options.historyImport,
    };
    return this.enqueue(async () => {
      await this.load();
      await this.services(dataEpoch);
      if (
        (next.localCollection || next.historyImport) &&
        (await this.dependencies.read()).clearPending
      )
        throw new ActivityStorageError("unavailable");
      if (next.historyImport && !(await this.dependencies.hasPermission()))
        throw new ActivityStorageError("unavailable");
      await this.services(dataEpoch);
      // Stop pending browser reads before persisting an explicit disable.
      if (!next.historyImport) this.dependencies.importer.setEnabled(false);
      await this.dependencies.save(next);
      this.options = next;
      await this.apply();
      if (!next.historyImport) await this.dependencies.importer.clear();
      if (next.historyImport)
        void this.dependencies.importer.resume().catch(() => undefined);
      return this.status();
    });
  }

  continueImport(dataEpoch: string): Promise<ILearningStatus> {
    return this.enqueue(async () => {
      await this.load();
      await this.services(dataEpoch);
      if (this.options.historyImport) await this.dependencies.importer.resume();
      return this.status();
    });
  }

  /** Called before the activity database clear; persist the no-reimport boundary. */
  prepareClear(): Promise<void> {
    this.dependencies.importer.setEnabled(false);
    return this.enqueue(async () => {
      await this.load();
      this.dependencies.importer.setEnabled(false);
      const next = { ...this.options, historyImport: false };
      await this.dependencies.save(next);
      this.options = next;
      // The surrounding clear owns collection suspension/recovery. Do not await
      // the collection queue here: a queued recovery can itself await this clear.
      this.dependencies.setLocal(next.localCollection);
      await this.dependencies.importer.clear();
    });
  }

  permissionRevoked(): Promise<void> {
    return this.prepareClear();
  }
}

let coordinator: LearningCoordinator | undefined;
export function getLearningCoordinator(): LearningCoordinator {
  if (!coordinator) {
    const importer = new HistoryImporter({
      getContext: async () => {
        const services = await getActivityService();
        return services
          ? { ...services, control: await services.repository.getControl() }
          : null;
      },
      onPermissionRevoked: () => getLearningCoordinator().permissionRevoked(),
      onCleanupFailed: () => getLearningCoordinator().permissionRevoked(),
    });
    coordinator = new LearningCoordinator({
      read: async () => {
        const saved = await chrome.storage.local.get([
          OPTIONS_KEY,
          CLEAR_PENDING_KEY,
        ]);
        return {
          options: saved[OPTIONS_KEY],
          clearPending: saved[CLEAR_PENDING_KEY] === true,
        };
      },
      save: (options) => chrome.storage.local.set({ [OPTIONS_KEY]: options }),
      load: getActivityService,
      hasPermission: () =>
        chrome.permissions.contains({ permissions: ["history"] }),
      setLocal: setLocalActivityCollectionEnabled,
      idle: whenActivityCollectionIdle,
      importer,
    });
  }
  return coordinator;
}
