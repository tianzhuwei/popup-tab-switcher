import {
  RuntimeDebugMessage,
  sanitizeRuntimeDebugError,
  sanitizeRuntimeDebugRecord,
} from "./runtime-debug-contracts";
import type {
  IRuntimeDebugFields,
  IRuntimeDebugRecord,
  RuntimeDebugEvent,
  RuntimeDebugScope,
} from "./runtime-debug-contracts";

interface IDebugState {
  enabled: boolean;
  known: boolean;
  epoch: string;
  revision: number;
  users: number;
  queue: IRuntimeDebugRecord[];
  timer?: ReturnType<typeof setTimeout>;
  sink?: (records: IRuntimeDebugRecord[]) => void;
  update: (enabled: boolean, epoch: string) => void;
  dispose: () => void;
}
const GLOBAL_KEY = "__tabpopRuntimeDebugV1";
type DebugGlobal = typeof globalThis & { [GLOBAL_KEY]?: IDebugState };
let scope: RuntimeDebugScope = "content";

function state(): IDebugState | undefined {
  return (globalThis as DebugGlobal)[GLOBAL_KEY];
}

/** One listener set shared by the independently injected gesture/content bundles. */
export function initializeRuntimeDebug(
  nextScope: RuntimeDebugScope
): () => void {
  scope = nextScope;
  try {
    if (
      typeof chrome === "undefined" ||
      !chrome.runtime?.id ||
      chrome.extension?.inIncognitoContext
    )
      return () => undefined;
    let shared = state();
    if (!shared) {
      shared = createState();
      (globalThis as DebugGlobal)[GLOBAL_KEY] = shared;
    }
    const current = shared;
    current.users++;
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (--current.users === 0) {
        try {
          current.dispose();
        } catch {
          /* Invalidated contexts cannot break host disposal. */
        } finally {
          delete (globalThis as DebugGlobal)[GLOBAL_KEY];
        }
      }
    };
  } catch {
    return () => undefined;
  }
}

function createState(): IDebugState {
  let errorsAttached = false;
  const shared: IDebugState = {
    enabled: false,
    known: false,
    epoch: "",
    revision: 0,
    users: 0,
    queue: [],
    update(enabled, epoch) {
      shared.revision++;
      const initial = !shared.known;
      const initialRecords = initial ? shared.queue : [];
      shared.known = true;
      const changed = epoch !== shared.epoch;
      shared.enabled = enabled;
      shared.epoch = epoch;
      if (!enabled || changed) {
        shared.queue = [];
        if (shared.timer !== undefined) clearTimeout(shared.timer);
        shared.timer = undefined;
      }
      if (initial && enabled && shared.sink && initialRecords.length)
        shared.sink(initialRecords);
      if (
        enabled &&
        !errorsAttached &&
        typeof globalThis.addEventListener === "function"
      ) {
        globalThis.addEventListener("error", onError);
        globalThis.addEventListener("unhandledrejection", onRejection);
        errorsAttached = true;
      } else if (!enabled && errorsAttached) {
        globalThis.removeEventListener("error", onError);
        globalThis.removeEventListener("unhandledrejection", onRejection);
        errorsAttached = false;
      }
    },
    dispose() {
      if (shared.enabled) flush(shared, true);
      shared.update(false, shared.epoch);
      chrome.runtime.onMessage?.removeListener(onState);
    },
  };
  const onError = (event: ErrorEvent) => {
    try {
      const sanitized = sanitizeRuntimeDebugError(
        event.error,
        chrome.runtime.id
      );
      // Content shares a page event target; only accept this extension's frames.
      if (sanitized.frames.length)
        recordRuntimeError("uncaught_error", event.error);
    } catch {
      /* Debug must not throw from an error listener. */
    }
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    try {
      const sanitized = sanitizeRuntimeDebugError(
        event.reason,
        chrome.runtime.id
      );
      if (sanitized.frames.length)
        recordRuntimeError("unhandled_rejection", event.reason);
    } catch {
      /* A foreign rejection/getter cannot break the extension. */
    }
  };
  const onState = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (
      sender.id !== chrome.runtime.id ||
      !message ||
      typeof message !== "object"
    )
      return;
    const input = message as {
      type?: unknown;
      enabled?: unknown;
      epoch?: unknown;
    };
    if (
      input.type === RuntimeDebugMessage.RuntimeDebugStateChanged &&
      typeof input.enabled === "boolean" &&
      typeof input.epoch === "string"
    )
      shared.update(input.enabled, input.epoch);
  };
  chrome.runtime.onMessage?.addListener(onState);
  if (scope !== "background") {
    const revision = shared.revision;
    try {
      chrome.runtime.sendMessage(
        { type: RuntimeDebugMessage.GetRuntimeDebugState },
        (response) => {
          const error = chrome.runtime.lastError;
          if (
            !error &&
            state() === shared &&
            revision === shared.revision &&
            response?.ok === true &&
            typeof response.value?.enabled === "boolean" &&
            typeof response.value.epoch === "string"
          )
            shared.update(response.value.enabled, response.value.epoch);
        }
      );
    } catch {
      // A removed/replaced extension context simply remains disabled.
    }
  }
  return shared;
}

/** Backend installs its in-process sink; clients never access session storage. */
export function setRuntimeDebugSink(
  sink: (records: IRuntimeDebugRecord[]) => void
): void {
  const shared = state();
  if (shared) shared.sink = sink;
}
export function setRuntimeDebugState(enabled: boolean, epoch = ""): void {
  try {
    state()?.update(enabled, epoch);
  } catch {
    /* A retired listener target cannot change feature behavior. */
  }
}
export function isRuntimeDebugEnabled(): boolean {
  return state()?.enabled === true;
}
export function createRuntimeDebugTraceId(): string | undefined {
  if (
    !isRuntimeDebugEnabled() &&
    !(scope === "background" && state()?.known === false)
  )
    return;
  try {
    return crypto.randomUUID();
  } catch {
    return;
  }
}

function record(
  event: RuntimeDebugEvent,
  fields: IRuntimeDebugFields,
  error?: unknown
): void {
  const shared = state();
  if (
    !shared ||
    (!shared.enabled && !(scope === "background" && !shared.known))
  )
    return;
  try {
    const entry = sanitizeRuntimeDebugRecord({
      ...fields,
      time: Date.now(),
      scope,
      event,
      level: error === undefined ? "info" : "error",
      ...(error === undefined
        ? {}
        : { error: sanitizeRuntimeDebugError(error, chrome.runtime.id) }),
    });
    if (!entry) return;
    if (!shared.known) {
      shared.queue.push(entry);
      if (shared.queue.length > 50) shared.queue.shift();
      return;
    }
    if (shared.sink) {
      shared.sink([entry]);
      return;
    }
    shared.queue.push(entry);
    if (shared.queue.length > 200) shared.queue.shift();
    if (shared.timer === undefined)
      shared.timer = setTimeout(() => flush(shared), 100);
  } catch {
    // Logging must never change the result of an operation being observed.
  }
}
function flush(shared: IDebugState, final = false): void {
  if (shared.timer !== undefined) clearTimeout(shared.timer);
  shared.timer = undefined;
  if (!shared.enabled || state() !== shared) return;
  const records = shared.queue.splice(0, 50);
  if (!records.length) return;
  try {
    chrome.runtime.sendMessage(
      {
        type: RuntimeDebugMessage.AppendRuntimeDebug,
        records,
        epoch: shared.epoch,
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  } catch {
    // Navigation/reload can retire a content context at any point.
  }
  if (shared.queue.length) {
    if (final) flush(shared, true);
    else shared.timer = setTimeout(() => flush(shared), 100);
  }
}
export function recordRuntimeDebug(
  event: RuntimeDebugEvent,
  fields: IRuntimeDebugFields = {}
): void {
  record(event, fields);
}
export function recordRuntimeError(
  event: RuntimeDebugEvent,
  error: unknown,
  fields: IRuntimeDebugFields = {}
): void {
  record(event, fields, error);
}
