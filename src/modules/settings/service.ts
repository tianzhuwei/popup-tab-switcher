import type { ISettings } from "./contracts";
import { log } from "../../platform/logging/logger";
import { defaultSettings, getMinimumTabHeight } from "./config";

type LocalStorageArea = chrome.storage.LocalStorageArea;

function normalizeSettings(settings: ISettings): void {
  function normalizeNumber(
    key:
      | "textScrollDelay"
      | "textScrollSpeed"
      | "holdGestureDelay"
      | "numberOfTabsToShow"
      | "popupWidth"
      | "tabHeight"
      | "fontSize"
      | "iconSize"
      | "opacity",
    min: number,
    max = 10000,
    integer = false
  ) {
    const value = Number.isFinite(settings[key])
      ? settings[key]
      : defaultSettings[key];
    settings[key] = Math.min(
      max,
      Math.max(min, integer ? Math.round(value) : value)
    );
  }

  normalizeNumber("textScrollDelay", 0);
  normalizeNumber("textScrollSpeed", 0, 100);
  normalizeNumber("holdGestureDelay", 400, 1200, true);
  normalizeNumber("numberOfTabsToShow", 0, 10000, true);
  normalizeNumber("popupWidth", 200);
  normalizeNumber("fontSize", 8);
  normalizeNumber("iconSize", 8);
  normalizeNumber("opacity", 0, 100);
  const minimumTabHeight = getMinimumTabHeight(settings);
  normalizeNumber(
    "tabHeight",
    minimumTabHeight,
    Math.max(10000, minimumTabHeight)
  );
  if (settings.popupPosition !== "mouse") {
    settings.popupPosition = "center";
  }
  settings.isTabPreviewEnabled = settings.isTabPreviewEnabled === true;
  settings.isTabPreviewAutoEnabled = settings.isTabPreviewAutoEnabled !== false;
  settings.isPinchGestureEnabled = settings.isPinchGestureEnabled === true;
  settings.isHoldGestureEnabled = settings.isHoldGestureEnabled === true;
}

/**
 * Migrates the legacy `isDarkTheme` boolean to the new `themeMode` field.
 * Manual dark/light choices are preserved; the default becomes "auto".
 */
function migrateThemeMode(settings: ISettings): void {
  const legacy = settings as Partial<ISettings> & { isDarkTheme?: boolean };
  if (typeof legacy.isDarkTheme === "boolean") {
    settings.themeMode = legacy.isDarkTheme ? "dark" : "light";
    delete legacy.isDarkTheme;
  }
}

export interface ISettingsService extends ISettings {
  update(settings: Partial<ISettings>): Promise<void>;
  reset(): Promise<void>;
  getSettingsObject(): ISettings;
}

export async function getSettings(
  storage: LocalStorageArea
): Promise<ISettingsService> {
  const { settings: stored } = await storage.get("settings");
  const merged: ISettings = {
    ...defaultSettings,
    ...stored,
  };
  migrateThemeMode(merged);
  const beforeNormalization = { ...merged };
  normalizeSettings(merged);
  if (
    Object.keys(merged).some(
      (key) =>
        merged[key as keyof ISettings] !==
        beforeNormalization[key as keyof ISettings]
    )
  ) {
    await storage.set({ settings: merged });
  }
  let mutation: Promise<void> = Promise.resolve();
  return {
    ...merged,
    update(this: ISettingsService, newSettings: Partial<ISettings>) {
      const changes = { ...newSettings };
      const pending = mutation.then(async () => {
        const next = { ...this.getSettingsObject(), ...changes };
        normalizeSettings(next);
        // Publish only a successful save. Later mutations start from that state.
        await storage.set({ settings: next });
        Object.assign(this, next);
      });
      mutation = pending.catch(() => undefined);
      return pending;
    },
    async reset(this: ISettingsService) {
      await this.update(defaultSettings);
    },
    getSettingsObject(this: ISettingsService): ISettings {
      return {
        textScrollDelay: this.textScrollDelay,
        textScrollSpeed: this.textScrollSpeed,
        numberOfTabsToShow: this.numberOfTabsToShow,
        themeMode: this.themeMode,
        isVisualEffectsEnabled: this.isVisualEffectsEnabled,
        isPinchGestureEnabled: this.isPinchGestureEnabled,
        isHoldGestureEnabled: this.isHoldGestureEnabled,
        holdGestureDelay: this.holdGestureDelay,
        isTabPreviewEnabled: this.isTabPreviewEnabled,
        isTabPreviewAutoEnabled: this.isTabPreviewAutoEnabled,
        popupWidth: this.popupWidth,
        popupPosition: this.popupPosition,
        tabHeight: this.tabHeight,
        fontSize: this.fontSize,
        iconSize: this.iconSize,
        opacity: this.opacity,
        isSwitchingToPreviouslyUsedTab: this.isSwitchingToPreviouslyUsedTab,
        isStayingOpen: this.isStayingOpen,
        isHoverSelectingTab: this.isHoverSelectingTab,
        isShowingTabsFromAllWindows: this.isShowingTabsFromAllWindows,
      };
    },
  };
}

export class SettingsService {
  private static settingsCache: ISettingsService | undefined;

  private static settingsInitialization: Promise<ISettingsService> | undefined;

  static async getSettings(): Promise<ISettingsService> {
    if (SettingsService.settingsInitialization) {
      return SettingsService.settingsInitialization;
    }
    if (SettingsService.settingsCache) {
      return SettingsService.settingsCache;
    }
    SettingsService.settingsInitialization = getSettings(chrome.storage.local)
      .then((settings) => {
        SettingsService.settingsCache = settings;
        log(`[Settings initialized]`, settings);
        return settings;
      })
      .finally(() => {
        SettingsService.settingsInitialization = undefined;
      });
    return SettingsService.settingsInitialization;
  }
}
