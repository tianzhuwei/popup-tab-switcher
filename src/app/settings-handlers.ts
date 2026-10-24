import type { IHandlers } from "../platform/messaging/dispatcher";
import { SettingsMessage as Message } from "../modules/settings/contracts";
import type {
  ISettingsMessages,
  ISettingsResponses,
} from "../modules/settings/contracts";
import { SettingsService } from "../modules/settings/service";
import { log } from "../platform/logging/logger";
import { setPageGestures } from "../modules/switcher/pinch-registration";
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
    let gestureError: string | undefined;
    const changesPageGestures =
      !settings ||
      [
        "isPinchGestureEnabled",
        "isHoldGestureEnabled",
        "holdGestureDelay",
      ].some((key) => Object.prototype.hasOwnProperty.call(settings, key));
    if (settings) {
      const next = { ...settings };
      if (
        (next.isPinchGestureEnabled === true ||
          next.isHoldGestureEnabled === true) &&
        !(await chrome.permissions.contains({ origins: PINCH_GESTURE_ORIGINS }))
      ) {
        if (next.isPinchGestureEnabled === true)
          next.isPinchGestureEnabled = false;
        if (next.isHoldGestureEnabled === true)
          next.isHoldGestureEnabled = false;
        gestureError = "Website access is required for page gestures.";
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
    if (changesPageGestures) {
      try {
        await setPageGestures(currentSettings);
      } catch (error) {
        // Failure of the new opt-in must not turn off an existing gesture.
        const rollback: Partial<typeof currentSettings> = {};
        if (
          !settings ||
          Object.prototype.hasOwnProperty.call(
            settings,
            "isPinchGestureEnabled"
          )
        )
          rollback.isPinchGestureEnabled = false;
        if (
          !settings ||
          Object.prototype.hasOwnProperty.call(settings, "isHoldGestureEnabled")
        )
          rollback.isHoldGestureEnabled = false;
        await currentSettings.update(rollback);
        await setPageGestures(currentSettings).catch(() => {});
        log("[Page gesture registration failed]", error);
        gestureError = error instanceof Error ? error.message : String(error);
      }
    }
    scheduleSmartRanking();
    return { error: gestureError };
  },
  [Message.GetSettings]: async () => {
    log(`[Settings requested]`);
    const currentSettings = await SettingsService.getSettings();
    return currentSettings.getSettingsObject();
  },
};
