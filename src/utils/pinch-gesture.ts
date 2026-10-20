export const PINCH_GESTURE_ORIGINS = ["http://*/*", "https://*/*"];

const GESTURE_GAP = 240;
const OPEN_COOLDOWN = 750;
const MINIMUM_DELTA = 18;

interface IPinchSample {
  time: number;
  delta: number;
  eligible: boolean;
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
  let opened = false;
  let distance = 0;

  return {
    needsEligibility(time: number, cancelable: boolean) {
      return isStarting(time, cancelable) || direction === 0;
    },
    reset() {
      previousTime = -Infinity;
      previousCancelable = undefined;
      allowed = false;
      direction = 0;
      consuming = false;
    },
    sample({ time, delta, eligible, cancelable }: IPinchSample) {
      if (isStarting(time, cancelable)) {
        distance = 0;
        opened = false;
        direction = 0;
        consuming = false;
        allowed = eligible && time - lastOpenedAt >= OPEN_COOLDOWN;
      } else if (direction === 0) {
        // A directionless begin may precede native smart zoom. Recheck its scale.
        allowed = allowed && eligible;
      }
      previousTime = time;
      previousCancelable = cancelable;
      if (direction === 0 && delta !== 0) {
        direction = Math.sign(delta);
        consuming = allowed && direction > 0;
      }
      if (!consuming) return "ignore" as const;

      distance = Math.max(0, distance + delta);
      // Coalesced updates can already contain an intentional, full pinch.
      if (!opened && distance >= MINIMUM_DELTA) {
        opened = true;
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
