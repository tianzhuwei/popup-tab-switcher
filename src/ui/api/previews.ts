import * as messages from "../../modules/previews/contracts";
import type { IPreviewImage } from "../../modules/previews/contracts";
import {
  sendMessage,
  sendMessageAndGetResponse,
} from "../../platform/messaging/transport";
import {
  requestPermissions,
  PermissionCallback,
} from "../../platform/chrome/permissions";

export function openTabPreview(): Promise<string | undefined> {
  return sendMessageAndGetResponse(messages.openTabPreview());
}

export function getTabPreview(
  token: string,
  tabId: number
): Promise<IPreviewImage | undefined> {
  return sendMessageAndGetResponse(messages.getTabPreview(token, tabId));
}

export function closeTabPreview() {
  return sendMessage(messages.closeTabPreview());
}

export function requestTabPreviewPermission(
  callback: PermissionCallback
): void {
  requestPermissions({ origins: ["<all_urls>"] }, callback);
}
