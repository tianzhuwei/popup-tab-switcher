export const PINCH_GESTURE_ORIGINS = ["http://*/*", "https://*/*"];

const GESTURE_GAP = 240;
const OPEN_COOLDOWN = 750;
const MINIMUM_DELTA = 18;
const MINIMUM_DURATION = 30;

interface IPinchSample {
  time: number;
  delta: number;
  eligible: boolean;
  cancelable: boolean;
}

/** A gesture's first sample decides whether native page zoom is preserved. */
export function createPinchGesture() {
  let previousTime = -Infinity;
  let startedAt = 0;
  let lastOpenedAt = -Infinity;
  let consuming = false;
  let opened = false;
  let distance = 0;
  let samples = 0;

  return {
    isStarting(time: number) {
      return time - previousTime > GESTURE_GAP;
    },
    reset() {
      const wasConsuming = consuming;
      previousTime = -Infinity;
      consuming = false;
      return wasConsuming;
    },
    sample({ time, delta, eligible, cancelable }: IPinchSample) {
      if (time - previousTime > GESTURE_GAP) {
        if (delta === 0) return "ignore" as const;
        startedAt = time;
        distance = 0;
        samples = 0;
        opened = false;
        consuming =
          eligible &&
          cancelable &&
          delta > 0 &&
          time - lastOpenedAt >= OPEN_COOLDOWN;
      }
      previousTime = time;
      if (!consuming) return "ignore" as const;

      distance = Math.max(0, distance + delta);
      samples += 1;
      if (
        !opened &&
        samples >= 2 &&
        distance >= MINIMUM_DELTA &&
        time - startedAt >= MINIMUM_DURATION
      ) {
        opened = true;
        lastOpenedAt = time;
        return "open" as const;
      }
      return "consume" as const;
    },
  };
}
