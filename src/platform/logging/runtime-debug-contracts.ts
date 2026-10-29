/** Runtime troubleshooting is separate from browsing/learning data. */
export const RUNTIME_DEBUG_ENABLED_KEY = "runtimeDebugEnabled";
export const RUNTIME_DEBUG_LOG_KEY = "runtimeDebugLog";
export const RUNTIME_DEBUG_EPOCH_KEY = "runtimeDebugEpoch";
export const RUNTIME_DEBUG_MAX_RECORDS = 1000;
export const RUNTIME_DEBUG_MAX_BYTES = 1024 * 1024;

export const RUNTIME_DEBUG_EVENTS = [
  "request_ignored",
  "grouping_changed",
  "gesture_settings",
  "runtime_started",
  "command_received",
  "gesture_requested",
  "gesture_result",
  "delivery_started",
  "delivery_succeeded",
  "delivery_rejected",
  "delivery_failed",
  "delivery_retry",
  "delivery_recovered",
  "probe_missing",
  "probe_unhealthy",
  "probe_uncertain",
  "probe_ready",
  "injection_started",
  "injection_failed",
  "initialization_recovery",
  "initialization_ready",
  "initialization_failed",
  "content_started",
  "content_stopped",
  "host_connected",
  "host_disconnected",
  "host_replaced",
  "select_received",
  "gesture_received",
  "settings_preview_received",
  "close_received",
  "model_requested",
  "model_ready",
  "model_failed",
  "popup_opened",
  "popup_closed",
  "window_blur",
  "window_focus",
  "visibility_changed",
  "close_deferred",
  "close_ignored",
  "position_resolved",
  "tab_activated",
  "window_focus_changed",
  "settings_connected",
  "settings_disconnected",
  "handler_failed",
  "uncaught_error",
  "unhandled_rejection",
] as const;
export type RuntimeDebugEvent = typeof RUNTIME_DEBUG_EVENTS[number];
export const RUNTIME_DEBUG_SCOPES = [
  "background",
  "content",
  "gesture",
  "settings",
  "options",
  "diagnostics",
  "preview",
] as const;
export type RuntimeDebugScope = typeof RUNTIME_DEBUG_SCOPES[number];
export const RUNTIME_DEBUG_REASONS = [
  "requested",
  "missing",
  "unhealthy",
  "uncertain",
  "timeout",
  "rejected",
  "failed",
  "recovered",
  "stale",
  "cancelled",
  "hidden",
  "blur",
  "focus",
  "visibility",
  "context_menu",
  "outside",
  "escape",
  "selection",
  "disposed",
  "replacement",
  "settings",
  "grouping",
  "pending",
  "not_open",
  "not_mounted",
  "no_pointer",
  "center",
  "mouse",
  "closed",
  "opened",
  "disabled",
  "enabled",
  "tab_change",
  "window_change",
  "document_change",
  "pagehide",
  "disconnect",
  "no_active_tab",
  "forbidden_page",
  "inactive_document",
  "permission_or_setting",
  "invalid_gesture_request",
  "context_changed",
  "fallback_previous",
  "settings_disconnect",
  "no_focus",
  "duplicate",
  "invalid_request",
  "context_invalidated",
  "not_ready",
  "iframe_focus",
  "model_unavailable",
] as const;
export type RuntimeDebugReason = typeof RUNTIME_DEBUG_REASONS[number];

export interface IRuntimeDebugFields {
  traceId?: string;
  popupId?: string;
  documentId?: string;
  tabId?: number;
  windowId?: number;
  frameId?: number;
  durationMs?: number;
  attempt?: number;
  revision?: number;
  generation?: number;
  isConnected?: boolean;
  isOpen?: boolean;
  isVisible?: boolean;
  isSettingsDemo?: boolean;
  isDisposed?: boolean;
  isMounted?: boolean;
  hasFocus?: boolean;
  isHidden?: boolean;
  hasPointer?: boolean;
  isGroupingBusy?: boolean;
  hasDeferredBlur?: boolean;
  gesturePending?: boolean;
  reason?: RuntimeDebugReason;
  trigger?: "shortcut" | "pinch" | "hold" | "settings";
  position?: "center" | "mouse";
}
export interface IRuntimeDebugError {
  name: string;
  category:
    | "context_invalidated"
    | "missing_receiver"
    | "port_closed"
    | "timeout"
    | "permission"
    | "other";
  frames: string[];
}
export interface IRuntimeDebugRecord extends IRuntimeDebugFields {
  time: number;
  scope: RuntimeDebugScope;
  event: RuntimeDebugEvent;
  level: "info" | "error";
  error?: IRuntimeDebugError;
}
export interface IRuntimeDebugState {
  enabled: boolean;
  epoch: string;
}
export interface IRuntimeDebugStatus {
  enabled: boolean;
  count: number;
  bytes: number;
}
export interface IRuntimeDebugExport {
  records: IRuntimeDebugRecord[];
}
export type RuntimeDebugResponse<T> =
  | { ok: true; value: T }
  | { ok: false; code: "denied" | "invalid_request" | "unavailable" };
export enum RuntimeDebugMessage {
  GetRuntimeDebugState = "GetRuntimeDebugState",
  AppendRuntimeDebug = "AppendRuntimeDebug",
  RuntimeDebugStateChanged = "RuntimeDebugStateChanged",
  GetRuntimeDebugStatus = "GetRuntimeDebugStatus",
  SetRuntimeDebugEnabled = "SetRuntimeDebugEnabled",
  ClearRuntimeDebug = "ClearRuntimeDebug",
  ExportRuntimeDebug = "ExportRuntimeDebug",
}
export interface IRuntimeDebugMessages {
  [RuntimeDebugMessage.GetRuntimeDebugState]: {
    type: RuntimeDebugMessage.GetRuntimeDebugState;
  };
  [RuntimeDebugMessage.AppendRuntimeDebug]: {
    type: RuntimeDebugMessage.AppendRuntimeDebug;
    records: unknown;
    epoch: string;
  };
  [RuntimeDebugMessage.GetRuntimeDebugStatus]: {
    type: RuntimeDebugMessage.GetRuntimeDebugStatus;
  };
  [RuntimeDebugMessage.SetRuntimeDebugEnabled]: {
    type: RuntimeDebugMessage.SetRuntimeDebugEnabled;
    enabled: boolean;
  };
  [RuntimeDebugMessage.ClearRuntimeDebug]: {
    type: RuntimeDebugMessage.ClearRuntimeDebug;
  };
  [RuntimeDebugMessage.ExportRuntimeDebug]: {
    type: RuntimeDebugMessage.ExportRuntimeDebug;
  };
}
export interface IRuntimeDebugResponses {
  [RuntimeDebugMessage.GetRuntimeDebugState]: RuntimeDebugResponse<IRuntimeDebugState>;
  [RuntimeDebugMessage.AppendRuntimeDebug]: RuntimeDebugResponse<boolean>;
  [RuntimeDebugMessage.GetRuntimeDebugStatus]: RuntimeDebugResponse<IRuntimeDebugStatus>;
  [RuntimeDebugMessage.SetRuntimeDebugEnabled]: RuntimeDebugResponse<IRuntimeDebugStatus>;
  [RuntimeDebugMessage.ClearRuntimeDebug]: RuntimeDebugResponse<IRuntimeDebugStatus>;
  [RuntimeDebugMessage.ExportRuntimeDebug]: RuntimeDebugResponse<IRuntimeDebugExport>;
}
export const getRuntimeDebugStatus =
  (): IRuntimeDebugMessages[RuntimeDebugMessage.GetRuntimeDebugStatus] => ({
    type: RuntimeDebugMessage.GetRuntimeDebugStatus,
  });
export const setRuntimeDebugEnabled = (
  enabled: boolean
): IRuntimeDebugMessages[RuntimeDebugMessage.SetRuntimeDebugEnabled] => ({
  type: RuntimeDebugMessage.SetRuntimeDebugEnabled,
  enabled,
});
export const clearRuntimeDebug =
  (): IRuntimeDebugMessages[RuntimeDebugMessage.ClearRuntimeDebug] => ({
    type: RuntimeDebugMessage.ClearRuntimeDebug,
  });
export const exportRuntimeDebug =
  (): IRuntimeDebugMessages[RuntimeDebugMessage.ExportRuntimeDebug] => ({
    type: RuntimeDebugMessage.ExportRuntimeDebug,
  });

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const SCRIPT =
  "(?:background|content|pinch-gesture|settings/index|options/index|preview/index|diagnostics/index)\\.js";
const FRAME = new RegExp(`^${SCRIPT}:\\d{1,8}:\\d{1,8}$`);
const names = [
  "Error",
  "TypeError",
  "ReferenceError",
  "SyntaxError",
  "RangeError",
  "URIError",
  "EvalError",
  "DOMException",
];
const categories: IRuntimeDebugError["category"][] = [
  "context_invalidated",
  "missing_receiver",
  "port_closed",
  "timeout",
  "permission",
  "other",
];
const boolFields = [
  "isConnected",
  "isOpen",
  "isVisible",
  "isSettingsDemo",
  "isDisposed",
  "isMounted",
  "hasFocus",
  "isHidden",
  "hasPointer",
  "isGroupingBusy",
  "hasDeferredBlur",
  "gesturePending",
] as const;

export function sanitizeRuntimeDebugRecord(
  value: unknown
): IRuntimeDebugRecord | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Partial<IRuntimeDebugRecord>;
  if (
    !RUNTIME_DEBUG_EVENTS.includes(input.event!) ||
    !RUNTIME_DEBUG_SCOPES.includes(input.scope!) ||
    typeof input.time !== "number" ||
    !Number.isFinite(input.time) ||
    input.time < 0
  )
    return;
  const result: IRuntimeDebugRecord = {
    time: input.time,
    scope: input.scope!,
    event: input.event!,
    level: input.level === "error" ? "error" : "info",
  };
  for (const key of ["traceId", "popupId", "documentId"] as const)
    if (typeof input[key] === "string" && UUID.test(input[key]!))
      result[key] = input[key];
  for (const key of [
    "tabId",
    "windowId",
    "frameId",
    "attempt",
    "revision",
    "generation",
  ] as const)
    if (
      Number.isSafeInteger(input[key]) &&
      input[key]! >= (key === "windowId" ? -1 : 0)
    )
      result[key] = input[key];
  if (
    typeof input.durationMs === "number" &&
    Number.isFinite(input.durationMs) &&
    input.durationMs >= 0 &&
    input.durationMs <= 86400000
  )
    result.durationMs = input.durationMs;
  for (const key of boolFields)
    if (typeof input[key] === "boolean") result[key] = input[key];
  if (RUNTIME_DEBUG_REASONS.includes(input.reason!))
    result.reason = input.reason;
  if (["shortcut", "pinch", "hold", "settings"].includes(input.trigger!))
    result.trigger = input.trigger;
  if (input.position === "center" || input.position === "mouse")
    result.position = input.position;
  if (input.error && typeof input.error === "object")
    result.error = {
      name: names.includes(input.error.name) ? input.error.name : "Error",
      category: categories.includes(input.error.category)
        ? input.error.category
        : "other",
      frames: Array.isArray(input.error.frames)
        ? input.error.frames
            .slice(0, 24)
            .filter(
              (frame): frame is string =>
                typeof frame === "string" &&
                frame.length <= 80 &&
                FRAME.test(frame)
            )
            .slice(0, 8)
        : [],
    };
  return result;
}
export function runtimeDebugBytes(
  records: readonly IRuntimeDebugRecord[]
): number {
  return new TextEncoder().encode(JSON.stringify(records)).byteLength;
}
export function sanitizeRuntimeDebugRecords(
  value: unknown
): IRuntimeDebugRecord[] {
  if (!Array.isArray(value)) return [];
  const records = value
    .slice(-RUNTIME_DEBUG_MAX_RECORDS)
    .map(sanitizeRuntimeDebugRecord)
    .filter((record): record is IRuntimeDebugRecord => Boolean(record));
  // Count each record once; remove the oldest prefix without reserializing it.
  const encoder = new TextEncoder();
  const sizes = records.map(
    (record) => encoder.encode(JSON.stringify(record)).byteLength
  );
  let bytes =
    2 +
    sizes.reduce((sum, size) => sum + size, 0) +
    Math.max(0, sizes.length - 1);
  let first = 0;
  while (first < records.length && bytes > RUNTIME_DEBUG_MAX_BYTES) {
    bytes -= sizes[first++] + (first < records.length ? 1 : 0);
  }
  return records.slice(first);
}
export function sanitizeRuntimeDebugError(
  error: unknown,
  extensionId: string
): IRuntimeDebugError {
  const input = error instanceof Error ? error : undefined;
  const message = (input?.message || "").slice(0, 2048);
  const category: IRuntimeDebugError["category"] =
    /extension context invalidated/i.test(message)
      ? "context_invalidated"
      : /receiving end does not exist/i.test(message)
      ? "missing_receiver"
      : /(?:message )?(?:port|channel) closed/i.test(message)
      ? "port_closed"
      : /timed?\s*out|timeout/i.test(message)
      ? "timeout"
      : /permission|cannot access|not allowed/i.test(message)
      ? "permission"
      : "other";
  const frames: string[] = [];
  for (const line of (input?.stack || "")
    .slice(0, 16384)
    .split("\n")
    .slice(0, 24)) {
    const prefix = `chrome-extension://${extensionId}/`;
    const start = line.indexOf(prefix);
    if (start < 0) continue;
    const frame = line.slice(start + prefix.length).replace(/[)\s].*$/, "");
    if (FRAME.test(frame)) frames.push(frame);
    if (frames.length === 8) break;
  }
  return {
    name: input && names.includes(input.name) ? input.name : "Error",
    category,
    frames,
  };
}
