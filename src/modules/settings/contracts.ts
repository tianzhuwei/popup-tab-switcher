export type ThemeMode = "auto" | "light" | "dark";

export type PopupPosition = "center" | "mouse";

export interface ISettings {
  textScrollDelay: number;
  textScrollSpeed: number;
  numberOfTabsToShow: number;
  themeMode: ThemeMode;
  isVisualEffectsEnabled: boolean;
  isPinchGestureEnabled: boolean;
  isHoldGestureEnabled: boolean;
  holdGestureDelay: number;
  isTabPreviewEnabled: boolean;
  isTabPreviewAutoEnabled: boolean;
  popupWidth: number;
  popupPosition: PopupPosition;
  tabHeight: number;
  fontSize: number;
  iconSize: number;
  opacity: number;
  isSwitchingToPreviouslyUsedTab: boolean;
  isStayingOpen: boolean;
  isHoverSelectingTab: boolean;
  isShowingTabsFromAllWindows: boolean;
}

export interface ISetSettingsResult {
  error?: string;
}

export interface ISettingsClient {
  update(settings: Partial<ISettings>): Promise<void>;
  reset(): Promise<void>;
  getSettingsObject(): Promise<ISettings>;
  preview?: () => void;
  subscribe?: (listener: () => void) => () => void;
}

export enum SettingsMessage {
  SetSettings = "SetSettings",
  GetSettings = "GetSettings",
}

export function setSettings(settings?: Partial<ISettings>) {
  return { type: SettingsMessage.SetSettings, settings } as const;
}

export function getSettings() {
  return { type: SettingsMessage.GetSettings } as const;
}

export interface ISettingsMessages {
  [SettingsMessage.SetSettings]: ReturnType<typeof setSettings>;
  [SettingsMessage.GetSettings]: ReturnType<typeof getSettings>;
}

export interface ISettingsResponses {
  [SettingsMessage.SetSettings]: ISetSettingsResult;
  [SettingsMessage.GetSettings]: ISettings;
}
