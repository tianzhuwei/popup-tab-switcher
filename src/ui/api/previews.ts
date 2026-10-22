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

interface IPreviewInvalidationHandlers {
  onEnabledChanged(enabled: boolean): void;
  onPermissionRemoved(): void;
  onTabRemoved(tabId: number): void;
  onTabNavigated(tabId: number): void;
}

/** The iframe owns this subscription; no additional requests or storage reads. */
export function subscribeTabPreviewInvalidation(
  handlers: IPreviewInvalidationHandlers
): () => void {
  const onSettingsChanged = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string
  ) => {
    if (area !== "local" || !changes.settings) return;
    handlers.onEnabledChanged(
      changes.settings.newValue?.isTabPreviewEnabled === true
    );
  };
  const onPermissionsRemoved = (
    permissions: chrome.permissions.Permissions
  ) => {
    if (permissions.origins?.length) handlers.onPermissionRemoved();
  };
  const onTabRemoved = (tabId: number) => handlers.onTabRemoved(tabId);
  const onTabUpdated = (tabId: number, change: chrome.tabs.TabChangeInfo) => {
    if (change.status === "loading" || typeof change.url === "string") {
      handlers.onTabNavigated(tabId);
    }
  };

  chrome.storage.onChanged.addListener(onSettingsChanged);
  chrome.permissions.onRemoved.addListener(onPermissionsRemoved);
  chrome.tabs.onRemoved.addListener(onTabRemoved);
  chrome.tabs.onUpdated.addListener(onTabUpdated);
  return () => {
    chrome.storage.onChanged.removeListener(onSettingsChanged);
    // @types/chrome 0.0.235 omits removeListener, though Chrome provides it.
    (
      chrome.permissions.onRemoved as chrome.events.Event<
        typeof onPermissionsRemoved
      >
    ).removeListener(onPermissionsRemoved);
    chrome.tabs.onRemoved.removeListener(onTabRemoved);
    chrome.tabs.onUpdated.removeListener(onTabUpdated);
  };
}
