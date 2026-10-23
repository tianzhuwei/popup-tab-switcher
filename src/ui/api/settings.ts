import * as messages from "../../modules/settings/contracts";
import { demoSettings } from "../../modules/switcher/contracts";
import type {
  ISettings,
  ISettingsClient,
  ISetSettingsResult,
} from "../../modules/settings/contracts";
import {
  sendMessage,
  sendMessageAndGetResponse,
} from "../../platform/messaging/transport";
import areShortcutsSet from "../../platform/chrome/shortcuts";

export { areShortcutsSet };

export function getSettings(): Promise<ISettings> {
  return sendMessageAndGetResponse(messages.getSettings());
}

export async function setSettings(
  settings?: Partial<ISettings>
): Promise<void> {
  const result = await sendMessageAndGetResponse<ISetSettingsResult>(
    messages.setSettings(settings)
  );
  if (result?.error) throw new Error(result.error);
}

export function refreshSettingsPreview(): void {
  void sendMessage(demoSettings()).catch((error) => {
    console.warn("Could not refresh the settings preview", error);
  });
}

export const settingsClient: ISettingsClient = {
  update: setSettings,
  reset: setSettings,
  async getSettingsObject() {
    return getSettings();
  },
  preview: refreshSettingsPreview,
  subscribe(listener) {
    const onChanged = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (
        areaName === "local" &&
        Object.prototype.hasOwnProperty.call(changes, "settings")
      )
        listener();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  },
};

export async function getShortcutsBannerSeen(): Promise<boolean> {
  const { shortcutsBannerSeen } = await chrome.storage.local.get(
    "shortcutsBannerSeen"
  );
  return Boolean(shortcutsBannerSeen);
}

export function markShortcutsBannerSeen() {
  return chrome.storage.local.set({ shortcutsBannerSeen: true });
}

export function openShortcutSettings() {
  return chrome.tabs.create({
    active: true,
    url: "chrome://extensions/shortcuts#:~:text=Popup%20Tab%20Switcher",
  });
}

export function openDiagnostics() {
  return chrome.tabs.create({
    active: true,
    url: chrome.runtime.getURL("diagnostics/index.html"),
  });
}

export type OptionsSection =
  | "preferences"
  | "smart-ranking"
  | "data"
  | "overview";

export function openOptionsPage(section: OptionsSection = "preferences") {
  const route = ["preferences", "smart-ranking", "data", "overview"].includes(
    section
  )
    ? section
    : "preferences";
  return chrome.tabs.create({
    active: true,
    url: `${chrome.runtime.getURL("options/index.html")}#${route}`,
  });
}
