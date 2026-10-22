import type { IHandlers } from "../platform/messaging/dispatcher";
import { SettingsMessage as Message } from "../modules/settings/contracts";
import type {
  ISettingsMessages,
  ISettingsResponses,
} from "../modules/settings/contracts";
import { SettingsService } from "../modules/settings/service";
import { log } from "../platform/logging/logger";
import { setPinchGesturesEnabled } from "../modules/switcher/pinch-registration";
import { PINCH_GESTURE_ORIGINS } from "../platform/chrome/gesture-permissions";
import { setTabPreviewsEnabled } from "../modules/previews/service";
import {
  resetSmartRanking,
  scheduleSmartRanking,
} from "../modules/ranking/service";

// Configuration changes coordinate multiple features at the application boundary.
export const settingsHandlers: Partial<
  IHandlers<ISettingsMessages, ISettingsResponses>
> = {
  [Message.SetSettings]: async ({ settings }) => {
    log(`[Settings received]`, settings);
    const currentSettings = await SettingsService.getSettings();
    let pinchError: string | undefined;
    const changesPinchGesture =
      !settings ||
      Object.prototype.hasOwnProperty.call(settings, "isPinchGestureEnabled");
    if (settings) {
      const next = { ...settings };
      if (
        next.isPinchGestureEnabled === true &&
        !(await chrome.permissions.contains({
          origins: PINCH_GESTURE_ORIGINS,
        }))
      ) {
        next.isPinchGestureEnabled = false;
        pinchError = "Website access is required for pinch to open.";
      }
      await currentSettings.update(next);
    } else {
      await currentSettings.reset();
      await resetSmartRanking();
    }
    if (
      currentSettings.isTabPreviewEnabled &&
      !(await chrome.permissions.contains({ origins: ["<all_urls>"] }))
    ) {
      await currentSettings.update({ isTabPreviewEnabled: false });
    }
    await setTabPreviewsEnabled(currentSettings.isTabPreviewEnabled);
    if (changesPinchGesture) {
      try {
        await setPinchGesturesEnabled(currentSettings.isPinchGestureEnabled);
      } catch (error) {
        await currentSettings.update({ isPinchGestureEnabled: false });
        log("[Pinch gesture registration failed]", error);
        pinchError = error instanceof Error ? error.message : String(error);
      }
    }
    scheduleSmartRanking();
    return { error: pinchError };
  },
  [Message.GetSettings]: async () => {
    log(`[Settings requested]`);
    const currentSettings = await SettingsService.getSettings();
    return currentSettings.getSettingsObject();
  },
};
