import {
  DiagnosticsMessage,
  DiagnosticResponse,
  DiagnosticExportMode,
  IDiagnosticDetail,
  IDiagnosticExportPage,
  IDiagnosticList,
  IDiagnosticListRequest,
  IDiagnosticQuery,
  IDiagnosticStatus,
} from "../../modules/activity/diagnostics/contracts";
import { createDiagnosticPackage } from "../../modules/activity/diagnostics/export";
import type { ThemeMode } from "../../modules/settings/contracts";
import { sendMessageAndGetResponse } from "../../platform/messaging/transport";

async function request<T>(message: unknown): Promise<T> {
  const response = await sendMessageAndGetResponse<DiagnosticResponse<T>>(
    message,
    30_000
  );
  if (!response || !response.ok) {
    const code = response && !response.ok ? response.code : "unavailable";
    const messages = {
      stale:
        "Learning data changed. Refresh the diagnostics page and try again.",
      denied: "Open Diagnostics from the extension settings.",
      invalid_request: "Check the search fields and try again.",
      unavailable:
        "Learning storage is unavailable. Refresh to check its status.",
    };
    throw new Error(messages[code]);
  }
  return response.value;
}

export function getDiagnosticsStatus(): Promise<IDiagnosticStatus> {
  return request({ type: DiagnosticsMessage.GetDiagnosticsStatus });
}

export function queryDiagnostics(
  requested: IDiagnosticListRequest
): Promise<IDiagnosticList> {
  return request({
    type: DiagnosticsMessage.QueryDiagnostics,
    request: requested,
  });
}

export function getDiagnosticDetail(
  decisionId: string,
  dataEpoch: string
): Promise<IDiagnosticDetail | null> {
  return request({
    type: DiagnosticsMessage.GetDiagnosticDetail,
    decisionId,
    dataEpoch,
  });
}

export function clearLearningData(
  dataEpoch: string
): Promise<{ dataEpoch: string }> {
  return request({
    type: DiagnosticsMessage.ClearLearningData,
    dataEpoch,
    confirmed: true,
  });
}

export function subscribeDiagnosticsTheme(listener: (mode: ThemeMode) => void) {
  const changed = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string
  ) => {
    const mode: unknown = changes.settings?.newValue?.themeMode;
    if (
      area === "local" &&
      (mode === "auto" || mode === "light" || mode === "dark")
    )
      listener(mode);
  };
  chrome.storage.onChanged.addListener(changed);
  return () => chrome.storage.onChanged.removeListener(changed);
}

export interface IDownloadDiagnosticsOptions {
  query: IDiagnosticQuery;
  dataEpoch: string;
  mode: DiagnosticExportMode;
  decisionId?: string;
  signal?: AbortSignal;
  onProgress?: (count: number) => void;
}

/** Explicit download only; each page is bounded and the epoch must stay unchanged. */
export async function downloadDiagnostics(
  options: IDownloadDiagnosticsOptions
): Promise<{ count: number; truncated: boolean }> {
  const startedAt = Date.now();
  // A single selection exports its whole record independently of list filters.
  const query: IDiagnosticQuery = options.decisionId
    ? { decisionId: options.decisionId }
    : {
        ...options.query,
        to: Math.min(options.query.to ?? startedAt, startedAt),
      };
  const exportId = crypto.randomUUID();
  const chunks: string[] = [];
  let count = 0;
  let bytes = 0;
  let truncated = false;
  let capped = false;
  let cursor: IDiagnosticListRequest["cursor"];
  let last: ReturnType<typeof createDiagnosticPackage> | undefined;
  const abort = () => {
    if (options.signal?.aborted)
      throw new DOMException("Export cancelled.", "AbortError");
  };
  for (let pageNumber = 0; pageNumber < 2000; pageNumber++) {
    abort();
    const page: IDiagnosticExportPage = await request({
      type: DiagnosticsMessage.ExportDiagnosticsPage,
      request: {
        query,
        cursor,
        dataEpoch: options.dataEpoch,
        mode: options.mode,
        exportId,
      },
    });
    abort();
    if (page.dataEpoch !== options.dataEpoch)
      throw new Error(
        "Learning data changed during export. Refresh and try again."
      );
    for (const record of page.records) {
      const packaged = createDiagnosticPackage(record, options.mode, startedAt);
      const serialized = JSON.stringify(packaged);
      // Reserve space for the final batch manifest and count line separators.
      const size = new Blob([serialized + "\n"]).size;
      if (bytes + size > 49_992_000 || count >= 5000) {
        truncated = true;
        capped = true;
        break;
      }
      if (last) chunks.push(JSON.stringify(last) + "\n");
      last = packaged;
      bytes += size;
      count++;
      truncated ||= record.truncated;
    }
    options.onProgress?.(count);
    if (options.decisionId || !page.nextCursor) break;
    if (capped || bytes >= 50_000_000 || count >= 5000) {
      truncated = true;
      break;
    }
    if (cursor && JSON.stringify(cursor) === JSON.stringify(page.nextCursor))
      throw new Error("Export cursor did not advance. Refresh and try again.");
    cursor = page.nextCursor;
    if (pageNumber === 1999) truncated = true;
  }
  abort();
  if (!last) throw new Error("No matching decisions to export.");
  const finalPackage = {
    ...last,
    manifest: {
      ...last.manifest,
      batch: {
        startedAt,
        completed: !truncated,
        truncated,
        recordCount: count,
        consistency: "per_decision",
        note: "Each decision is read consistently; the batch is not a database-wide snapshot. Records may expire or change while exporting.",
      },
    },
  };
  if (options.decisionId) chunks.push(JSON.stringify(finalPackage, null, 2));
  else chunks.push(JSON.stringify(finalPackage) + "\n");
  abort();
  // Reject clears that happened after the final page but before the download.
  const status = await getDiagnosticsStatus();
  abort();
  if (status.control?.dataEpoch !== options.dataEpoch)
    throw new Error(
      "Learning data changed during export. Refresh and try again."
    );
  const blob = new Blob(chunks, {
    type: options.decisionId ? "application/json" : "application/x-ndjson",
  });
  if (blob.size > 50_000_000)
    throw new Error(
      "Export is too large. Narrow the time range and try again."
    );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `tab-switcher-${options.mode}-${new Date(startedAt)
    .toISOString()
    .replace(/[:.]/g, "-")}.${options.decisionId ? "json" : "jsonl"}`;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { count, truncated };
}
