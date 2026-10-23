import * as messages from "../../modules/ranking/contracts";
import type {
  ISmartRankingConfig,
  ISmartRankingProviders,
  ISmartRankingSettings,
  ISmartRankingTestResult,
  IPopupRankingUpdate,
} from "../../modules/ranking/contracts";
import {
  sendMessage,
  sendMessageAndGetResponse,
} from "../../platform/messaging/transport";
import {
  requestPermissions,
  PermissionCallback,
} from "../../platform/chrome/permissions";

export function getSmartRankingUpdate(
  popupId: string
): Promise<IPopupRankingUpdate | undefined> {
  return sendMessageAndGetResponse(messages.getSmartRankingUpdate(popupId));
}

export function getSmartRankingSettings() {
  return sendMessage<ISmartRankingSettings>(messages.getSmartRankingSettings());
}

export function setSmartRankingConfig(
  config: ISmartRankingConfig,
  providers?: ISmartRankingProviders
) {
  return sendMessage<ISmartRankingSettings>(
    messages.setSmartRankingConfig(config, providers)
  );
}

export function testSmartRankingConfig(config: ISmartRankingConfig) {
  return sendMessage<ISmartRankingTestResult>(
    messages.testSmartRankingConfig(config)
  );
}

export function setSmartRankingEnabled(enabled: boolean) {
  return sendMessageAndGetResponse<ISmartRankingSettings>(
    messages.setSmartRankingEnabled(enabled)
  );
}

export function requestRankingPermission(
  origin: string,
  callback: PermissionCallback
): void {
  requestPermissions({ origins: [origin] }, callback);
}

export function subscribeRankingSettingsChanged(callback: () => void) {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ) => {
    if (
      areaName === "local" &&
      (changes.smartRankingConfig || changes.smartRankingProviders)
    )
      callback();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// Pure local ordering uses the same policy as the backend candidate projection.
export { orderPopupTabs } from "../../modules/ranking/ordering";
