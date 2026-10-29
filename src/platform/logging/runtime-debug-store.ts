import {
  RUNTIME_DEBUG_ENABLED_KEY,
  RUNTIME_DEBUG_EPOCH_KEY,
  RUNTIME_DEBUG_LOG_KEY,
  RuntimeDebugMessage,
  runtimeDebugBytes,
  sanitizeRuntimeDebugRecords,
} from "./runtime-debug-contracts";
import type {
  IRuntimeDebugMessages,
  IRuntimeDebugRecord,
  IRuntimeDebugResponses,
  IRuntimeDebugStatus,
  IRuntimeDebugState,
  RuntimeDebugResponse,
} from "./runtime-debug-contracts";
import type { IHandlers } from "../messaging/dispatcher";
import {
  initializeRuntimeDebug,
  recordRuntimeDebug,
  setRuntimeDebugSink,
  setRuntimeDebugState,
} from "./runtime-debug";

type Storage = Pick<chrome.storage.StorageArea, "get" | "set"> &
  Partial<Pick<chrome.storage.StorageArea, "remove">>;
interface IStoreDependencies {
  local: Storage;
  session: Storage;
  update: (enabled: boolean, epoch: string) => void;
}

/** Background-only writer. Debug records never enter the learning database. */
export class RuntimeDebugStore {
  private enabled = false;
  private records: IRuntimeDebugRecord[] = [];
  private recordsLoaded = false;
  private pending: IRuntimeDebugRecord[] = [];
  private generation = 0;
  private epoch = crypto.randomUUID();
  private timer?: ReturnType<typeof setTimeout>;
  private serial: Promise<unknown> = Promise.resolve();
  private initialized?: Promise<void>;
  constructor(private dependencies: IStoreDependencies) {}

  initialize(): Promise<void> {
    if (!this.initialized) {
      const initialized = this.run(async () => {
        const [settings, saved] = await Promise.all([
          this.dependencies.local.get(RUNTIME_DEBUG_ENABLED_KEY),
          this.dependencies.session.get(RUNTIME_DEBUG_EPOCH_KEY),
        ]);
        this.enabled = settings[RUNTIME_DEBUG_ENABLED_KEY] === true;
        if (this.enabled) await this.loadRecords();
        const epoch = saved[RUNTIME_DEBUG_EPOCH_KEY];
        if (typeof epoch === "string" && /^[a-f\d-]{36}$/i.test(epoch))
          this.epoch = epoch;
        this.dependencies.update(this.enabled, this.epoch);
      });
      this.initialized = initialized;
      void initialized.catch(() => {
        if (this.initialized === initialized) this.initialized = undefined;
      });
    }
    return this.initialized;
  }
  // Called within the serial queue; disabled worker wakes need only the epoch.
  private async loadRecords(): Promise<void> {
    if (this.recordsLoaded) return;
    const saved = await this.dependencies.session.get(RUNTIME_DEBUG_LOG_KEY);
    this.records = sanitizeRuntimeDebugRecords(saved[RUNTIME_DEBUG_LOG_KEY]);
    this.recordsLoaded = true;
  }
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.serial.then(operation);
    this.serial = result.catch(() => undefined);
    return result;
  }
  private cancelPending(): void {
    this.generation++;
    this.pending = [];
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
  append(value: unknown, epoch?: string): void {
    if (!this.enabled || (epoch !== undefined && epoch !== this.epoch)) return;
    const records = sanitizeRuntimeDebugRecords(value);
    if (!records.length) return;
    this.pending = sanitizeRuntimeDebugRecords([...this.pending, ...records]);
    if (this.timer === undefined)
      this.timer = setTimeout(
        () => void this.flush().catch(() => undefined),
        200
      );
  }
  async flush(): Promise<void> {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const generation = this.generation;
    const pending = this.pending;
    this.pending = [];
    if (!pending.length) return;
    await this.run(async () => {
      if (!this.enabled || generation !== this.generation) return;
      const next = sanitizeRuntimeDebugRecords([...this.records, ...pending]);
      await this.dependencies.session.set({
        [RUNTIME_DEBUG_LOG_KEY]: next,
        [RUNTIME_DEBUG_EPOCH_KEY]: this.epoch,
      });
      this.records = next;
    });
  }
  async status(): Promise<IRuntimeDebugStatus> {
    await this.initialize();
    await this.flush();
    await this.run(() => this.loadRecords());
    return {
      enabled: this.enabled,
      count: this.records.length,
      bytes: runtimeDebugBytes(this.records),
    };
  }
  private async removeLegacyTrace(): Promise<void> {
    try {
      await this.dependencies.session.remove?.("popupOpeningDiagnostics");
    } catch {
      /* Old versions may have left their small trace behind. */
    }
  }
  async setEnabled(enabled: boolean): Promise<IRuntimeDebugStatus> {
    await this.initialize();
    if (!enabled) this.cancelPending();
    await this.run(async () => {
      if (enabled) await this.loadRecords();
      const epoch = enabled === this.enabled ? this.epoch : crypto.randomUUID();
      await this.dependencies.session.set({ [RUNTIME_DEBUG_EPOCH_KEY]: epoch });
      await this.dependencies.local.set({
        [RUNTIME_DEBUG_ENABLED_KEY]: enabled,
      });
      this.epoch = epoch;
      this.enabled = enabled;
      this.dependencies.update(enabled, this.epoch);
      if (enabled) await this.removeLegacyTrace();
    });
    return this.status();
  }
  async clear(): Promise<IRuntimeDebugStatus> {
    await this.initialize();
    this.cancelPending();
    const nextEpoch = crypto.randomUUID();
    await this.run(async () => {
      await this.dependencies.session.set({
        [RUNTIME_DEBUG_LOG_KEY]: [],
        [RUNTIME_DEBUG_EPOCH_KEY]: nextEpoch,
      });
      this.cancelPending();
      this.epoch = nextEpoch;
      this.dependencies.update(this.enabled, this.epoch);
      this.records = [];
      this.recordsLoaded = true;
      await this.removeLegacyTrace();
    });
    return this.status();
  }
  async state(): Promise<IRuntimeDebugState> {
    await this.initialize();
    return { enabled: this.enabled, epoch: this.epoch };
  }
  async export(): Promise<IRuntimeDebugRecord[]> {
    await this.status();
    return sanitizeRuntimeDebugRecords(this.records);
  }
}

let store: RuntimeDebugStore | undefined;
function getStore(): RuntimeDebugStore {
  if (!store)
    store = new RuntimeDebugStore({
      local: chrome.storage.local,
      session: chrome.storage.session,
      update(enabled, epoch) {
        setRuntimeDebugState(enabled, epoch);
      },
    });
  return store;
}
function isOwnSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.id === chrome.runtime.id &&
    !sender.tab?.incognito &&
    (sender.frameId === 0 || sender.frameId === undefined)
  );
}
function extensionPage(
  sender: chrome.runtime.MessageSender,
  path: string
): boolean {
  return Boolean(
    sender.url && sender.url.split(/[?#]/)[0] === chrome.runtime.getURL(path)
  );
}
function canAppend(sender: chrome.runtime.MessageSender): boolean {
  if (!isOwnSender(sender)) return false;
  if (
    ["settings", "options", "diagnostics", "preview"].some((page) =>
      extensionPage(sender, `${page}/index.html`)
    )
  )
    return true;
  return (
    sender.frameId === 0 &&
    sender.tab?.id !== undefined &&
    /^(https?|file):/.test(sender.url || "")
  );
}
function canControl(sender: chrome.runtime.MessageSender): boolean {
  return isOwnSender(sender) && extensionPage(sender, "diagnostics/index.html");
}
let pendingBroadcast = Promise.resolve();
function broadcast(value: IRuntimeDebugState): Promise<void> {
  // Explicit controls from separate diagnostics tabs must reach clients in order.
  pendingBroadcast = pendingBroadcast
    .then(() => broadcastNow(value))
    .catch(() => undefined);
  return pendingBroadcast;
}
async function broadcastNow(value: IRuntimeDebugState): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs
        .filter((tab) => tab.id !== undefined && !tab.incognito)
        .map(async (tab) => {
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            // A frozen page must not hold up later Pause/Clear broadcasts.
            await Promise.race([
              chrome.tabs.sendMessage(
                tab.id!,
                {
                  type: RuntimeDebugMessage.RuntimeDebugStateChanged,
                  ...value,
                },
                { frameId: 0 }
              ),
              new Promise<void>((resolve) => {
                deadline = setTimeout(resolve, 1000);
              }),
            ]);
          } catch {
            /* Most tabs have no switcher host; no injection or retry is needed. */
          } finally {
            if (deadline !== undefined) clearTimeout(deadline);
          }
        })
    );
    // Extension pages use their own lightweight listener; content is covered above.
    try {
      chrome.runtime.sendMessage(
        { type: RuntimeDebugMessage.RuntimeDebugStateChanged, ...value },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch {
      /* The diagnostics page may have closed. */
    }
  } catch {
    /* A stopped context cannot block the Debug setting. */
  }
}
export function initializeRuntimeDebugBackground(): void {
  try {
    initializeRuntimeDebug("background");
    const current = getStore();
    setRuntimeDebugSink((records) => current.append(records));
    void current
      .initialize()
      .then(() => recordRuntimeDebug("runtime_started"))
      .catch(() => setRuntimeDebugState(false));
  } catch {
    /* Debug storage can be unavailable without affecting the extension. */
  }
}

export function createRuntimeDebugHandlers(): IHandlers<
  IRuntimeDebugMessages,
  IRuntimeDebugResponses
> {
  async function control<T>(
    sender: chrome.runtime.MessageSender,
    action: (store: RuntimeDebugStore) => Promise<T>
  ): Promise<RuntimeDebugResponse<T>> {
    if (!canControl(sender)) return { ok: false, code: "denied" };
    try {
      return { ok: true, value: await action(getStore()) };
    } catch {
      return { ok: false, code: "unavailable" };
    }
  }
  return {
    [RuntimeDebugMessage.GetRuntimeDebugState]: async (_message, sender) => {
      if (!canAppend(sender)) return { ok: false, code: "denied" };
      try {
        return { ok: true, value: await getStore().state() };
      } catch {
        return { ok: false, code: "unavailable" };
      }
    },
    [RuntimeDebugMessage.AppendRuntimeDebug]: async (message, sender) => {
      if (!canAppend(sender)) return { ok: false, code: "denied" };
      if (!Array.isArray(message.records) || message.records.length > 50)
        return { ok: false, code: "invalid_request" };
      try {
        const current = getStore();
        await current.initialize();
        const records = sanitizeRuntimeDebugRecords(message.records).map(
          (record) => {
            // Clients cannot claim a different tab/document or impersonate the worker.
            const {
              tabId: _tabId,
              windowId: _windowId,
              documentId: _documentId,
              frameId: _frameId,
              ...safe
            } = record;
            return {
              ...safe,
              scope:
                record.scope === "background"
                  ? ("content" as const)
                  : record.scope,
              ...(sender.tab?.id === undefined
                ? {}
                : { tabId: sender.tab.id, windowId: sender.tab.windowId }),
              ...(sender.frameId === undefined
                ? {}
                : { frameId: sender.frameId }),
              ...(sender.documentId ? { documentId: sender.documentId } : {}),
            };
          }
        );
        if (typeof message.epoch !== "string")
          return { ok: false, code: "invalid_request" };
        current.append(records, message.epoch);
        return { ok: true, value: true };
      } catch {
        return { ok: false, code: "unavailable" };
      }
    },
    [RuntimeDebugMessage.GetRuntimeDebugStatus]: (_message, sender) =>
      control(sender, (current) => current.status()),
    [RuntimeDebugMessage.SetRuntimeDebugEnabled]: (message, sender) => {
      if (typeof message.enabled !== "boolean")
        return Promise.resolve({
          ok: false as const,
          code: "invalid_request" as const,
        });
      return control(sender, async (current) => {
        const status = await current.setEnabled(message.enabled);
        void broadcast(await current.state());
        return status;
      });
    },
    [RuntimeDebugMessage.ClearRuntimeDebug]: (_message, sender) =>
      control(sender, async (current) => {
        const status = await current.clear();
        void broadcast(await current.state());
        return status;
      }),
    [RuntimeDebugMessage.ExportRuntimeDebug]: (_message, sender) =>
      control(sender, async (current) => ({ records: await current.export() })),
  };
}
