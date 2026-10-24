import type { ISettings } from "./contracts";

export const defaultSettings: ISettings = {
  textScrollDelay: 1000,
  textScrollSpeed: 1,
  numberOfTabsToShow: 7,
  themeMode: "auto",
  isVisualEffectsEnabled: false,
  isPinchGestureEnabled: false,
  isHoldGestureEnabled: false,
  holdGestureDelay: 650,
  isTabPreviewEnabled: false,
  isTabPreviewAutoEnabled: true,
  popupWidth: 420,
  popupPosition: "center",
  tabHeight: 46,
  fontSize: 16,
  iconSize: 24,
  opacity: 100,
  isSwitchingToPreviouslyUsedTab: true,
  isStayingOpen: false,
  isHoverSelectingTab: false,
  isShowingTabsFromAllWindows: true,
};

export function getMinimumTabHeight(
  settings: Pick<ISettings, "fontSize" | "iconSize">
): number {
  return Math.ceil(
    Math.max(46, settings.fontSize * 1.8 + 12, settings.iconSize + 16)
  );
}
