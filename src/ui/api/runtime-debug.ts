import {
  RuntimeDebugMessage,
  sanitizeRuntimeDebugRecords,
} from "../../platform/logging/runtime-debug-contracts";
import type {
  IRuntimeDebugRecord,
  IRuntimeDebugStatus,
  RuntimeDebugResponse,
} from "../../platform/logging/runtime-debug-contracts";
import { sendMessageAndGetResponse } from "../../platform/messaging/transport";

async function request<T>(message: unknown): Promise<T> {
  let response: RuntimeDebugResponse<T>;
  try {
    response = await sendMessageAndGetResponse<RuntimeDebugResponse<T>>(
      message,
      5000
    );
  } catch {
    throw new Error("Runtime debug is unavailable. Refresh and try again.");
  }
  if (!response || !response.ok)
    throw new Error(
      response && !response.ok && response.code === "denied"
        ? "Open Diagnostics from the extension settings."
        : "Runtime debug is unavailable. Refresh and try again."
    );
  return response.value;
}

export function getRuntimeDebugStatus(): Promise<IRuntimeDebugStatus> {
  return request({ type: RuntimeDebugMessage.GetRuntimeDebugStatus });
}

export function setRuntimeDebugEnabled(
  enabled: boolean
): Promise<IRuntimeDebugStatus> {
  return request({ type: RuntimeDebugMessage.SetRuntimeDebugEnabled, enabled });
}

export function clearRuntimeDebugLog(): Promise<IRuntimeDebugStatus> {
  return request({ type: RuntimeDebugMessage.ClearRuntimeDebug });
}

/** An explicit local download, independent of learning storage and clipboard APIs. */
export async function downloadRuntimeDebugLog(): Promise<number> {
  const result = await request<{ records: IRuntimeDebugRecord[] }>({
    type: RuntimeDebugMessage.ExportRuntimeDebug,
  });
  const records = sanitizeRuntimeDebugRecords(result?.records);
  const exportedAt = new Date().toISOString();
  const blob = new Blob(
    [
      JSON.stringify(
        {
          schemaVersion: 1,
          extensionVersion: chrome.runtime.getManifest().version,
          exportedAt,
          records,
        },
        null,
        2
      ),
    ],
    { type: "application/json" }
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    anchor.download = `tab-switcher-runtime-debug-${exportedAt.replace(
      /[:.]/g,
      "-"
    )}.json`;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return records.length;
}
