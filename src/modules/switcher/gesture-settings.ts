import { defaultSettings } from "../settings/config";
import type { ISettings } from "../settings/contracts";
import type { IPageGestureSettings, PopupGesture } from "./contracts";

/** Only gesture preferences, never arbitrary settings, enter webpage listeners. */
export function pageGestureSettings(
  settings?: Partial<ISettings>
): IPageGestureSettings {
  const delay = settings?.holdGestureDelay;
  return {
    isPinchGestureEnabled: settings?.isPinchGestureEnabled === true,
    isHoldGestureEnabled: settings?.isHoldGestureEnabled === true,
    holdGestureDelay:
      typeof delay === "number" && Number.isFinite(delay)
        ? Math.min(1200, Math.max(400, Math.round(delay)))
        : defaultSettings.holdGestureDelay,
  };
}

export function anyPageGestureEnabled(settings: IPageGestureSettings): boolean {
  return settings.isPinchGestureEnabled || settings.isHoldGestureEnabled;
}

export function isGestureEnabled(
  settings: IPageGestureSettings,
  gesture: unknown
): gesture is PopupGesture {
  return (
    (gesture === "pinch" && settings.isPinchGestureEnabled) ||
    (gesture === "hold" && settings.isHoldGestureEnabled)
  );
}
