export const PINCH_GESTURE_ORIGINS = ["http://*/*", "https://*/*"];

export interface IPinchWindow extends Window {
  __popupTabSwitcherPinchCleanup?: () => void;
  __popupTabSwitcherPinchReady?: Promise<boolean>;
  __popupTabSwitcherPinchRequest?: string;
  __popupTabSwitcherPinchClosing?: (time: number) => boolean;
  __popupTabSwitcherPinchPopup?: {
    isOpen: () => boolean;
    cancel: () => void;
  };
}

const GESTURE_GAP = 240;
const OPEN_COOLDOWN = 750;
const MINIMUM_DELTA = 18;

interface IPinchSample {
  time: number;
  delta: number;
  eligible: boolean;
  popupOpen: boolean;
  cancelable: boolean;
}

/** Decide native zoom eligibility before the first directional pinch update. */
export function createPinchGesture() {
  let previousTime = -Infinity;
  let previousCancelable: boolean | undefined;
  let lastOpenedAt = -Infinity;
  let allowed = false;
  let direction = 0;
  let consuming = false;
  let popupGesture = false;
  let triggered = false;
  let distance = 0;

  return {
    needsEligibility(time: number, cancelable: boolean) {
      return isStarting(time, cancelable) || direction === 0;
    },
    isConsumingPopupGesture() {
      return popupGesture && consuming;
    },
    isClosing(time: number) {
      return (
        popupGesture &&
        consuming &&
        !triggered &&
        direction <= 0 &&
        time - previousTime <= GESTURE_GAP
      );
    },
    reset() {
      previousTime = -Infinity;
      previousCancelable = undefined;
      allowed = false;
      direction = 0;
      consuming = false;
      popupGesture = false;
    },
    sample({ time, delta, eligible, popupOpen, cancelable }: IPinchSample) {
      if (isStarting(time, cancelable)) {
        distance = 0;
        triggered = false;
        direction = 0;
        // Keep this mode for the whole gesture, including events after dismissal.
        popupGesture = popupOpen;
        allowed = popupGesture
          ? cancelable
          : eligible && time - lastOpenedAt >= OPEN_COOLDOWN;
        // Reserve even a directionless begin before native zoom can take over.
        consuming = popupGesture && allowed;
      } else if (direction === 0) {
        // A directionless begin may precede native smart zoom. Recheck its scale.
        allowed = allowed && (popupGesture ? popupOpen : eligible);
      }
      previousTime = time;
      previousCancelable = cancelable;
      if (direction === 0 && delta !== 0) {
        direction = Math.sign(delta);
        if (!popupGesture) consuming = allowed && direction > 0;
      }
      if (!consuming) return "ignore" as const;

      if (popupGesture && !popupOpen) allowed = false;
      distance = Math.max(0, distance + (popupGesture ? -delta : delta));
      // Coalesced updates can already contain an intentional, full pinch.
      if (
        !triggered &&
        allowed &&
        (!popupGesture || direction < 0) &&
        distance >= MINIMUM_DELTA
      ) {
        triggered = true;
        if (popupGesture) return "close" as const;
        lastOpenedAt = time;
        return "open" as const;
      }
      return "consume" as const;
    },
  };

  function isStarting(time: number, cancelable: boolean) {
    // Chromium offers a new cancellation decision at each gesture's first update.
    return (
      time - previousTime > GESTURE_GAP ||
      (cancelable && previousCancelable === false)
    );
  }
}
