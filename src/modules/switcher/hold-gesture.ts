import type { IPopupPoint } from "./contracts";

export interface IHoldPointer extends IPopupPoint {
  pointerId?: number;
  trusted: boolean;
  primary: boolean;
  mouse: boolean;
  button: number;
  buttons: number;
  modified: boolean;
  detail?: number;
}

export interface IHoldOpen {
  cancel: () => void;
  done: Promise<boolean>;
}

export interface IHoldDependencies {
  now: () => number;
  schedule: (callback: () => void, delay: number) => unknown;
  clear: (timer: unknown) => void;
  open: (point: IPopupPoint) => IHoldOpen;
}

/** An ordinary press is untouched until the hold has deliberately committed. */
export function createHoldGesture(dependencies: IHoldDependencies) {
  let enabled = false;
  let delay = 650;
  let timer: unknown;
  let releaseTimer: unknown;
  let armed:
    | { pointer: IHoldPointer; startedAt: number; eligible: () => boolean }
    | undefined;
  let release: { pointerId?: number; released: boolean } | undefined;
  let pending: IHoldOpen | undefined;

  function clearTimer() {
    if (timer !== undefined) dependencies.clear(timer);
    timer = undefined;
    armed = undefined;
  }

  function clearRelease() {
    if (releaseTimer !== undefined) dependencies.clear(releaseTimer);
    releaseTimer = undefined;
    release = undefined;
  }

  function expireRelease() {
    if (releaseTimer !== undefined) dependencies.clear(releaseTimer);
    releaseTimer = dependencies.schedule(clearRelease, 750);
  }

  function reset(cancelOpening = true) {
    clearTimer();
    if (cancelOpening) {
      pending?.cancel();
      pending = undefined;
    }
    // Keep a committed press guarded until its actual release. A focus/scroll
    // cleanup must not expose a delayed mouse-up while the user still holds it.
  }

  function matches(pointer: IHoldPointer) {
    return (
      release &&
      (pointer.pointerId === undefined ||
        pointer.pointerId === release.pointerId)
    );
  }

  return {
    configure(value: boolean, duration: number) {
      const nextDelay = Number.isFinite(duration)
        ? Math.min(1200, Math.max(400, Math.round(duration)))
        : 650;
      if (enabled === value && delay === nextDelay) return;
      reset();
      clearRelease();
      enabled = value;
      delay = nextDelay;
    },
    down(pointer: IHoldPointer, eligible: () => boolean) {
      if (!pointer.trusted) return;
      reset();
      // A fresh physical press is never mistaken for the preceding release.
      clearRelease();
      if (
        !enabled ||
        !pointer.primary ||
        !pointer.mouse ||
        pointer.button !== 0 ||
        pointer.buttons !== 1 ||
        pointer.modified ||
        (pointer.detail || 0) > 1 ||
        !Number.isFinite(pointer.x) ||
        !Number.isFinite(pointer.y) ||
        !eligible()
      )
        return;
      const press = {
        pointer: { ...pointer },
        startedAt: dependencies.now(),
        eligible,
      };
      armed = press;
      timer = dependencies.schedule(() => {
        timer = undefined;
        if (armed !== press) return;
        armed = undefined;
        const elapsed = dependencies.now() - press.startedAt;
        // Do not open unexpectedly after a suspended or heavily delayed page.
        if (elapsed < delay || elapsed > delay + 250 || !press.eligible())
          return;
        release = { pointerId: press.pointer.pointerId, released: false };
        try {
          const operation = dependencies.open({
            x: press.pointer.x,
            y: press.pointer.y,
          });
          pending = operation;
          void operation.done
            .catch(() => false)
            .finally(() => {
              if (pending === operation) pending = undefined;
            });
        } catch {
          // Still consume this deliberate hold's release after a failed opening.
        }
      }, delay);
    },
    move(pointer: IHoldPointer): boolean {
      if (!pointer.trusted) return false;
      if (armed && armed.pointer.pointerId === pointer.pointerId) {
        if (
          pointer.buttons !== 1 ||
          pointer.modified ||
          Math.hypot(pointer.x - armed.pointer.x, pointer.y - armed.pointer.y) >
            8
        )
          reset();
      }
      if (matches(pointer) && !release!.released) {
        if (pointer.buttons === 1) return true;
        release!.released = true;
        expireRelease();
      }
      return false;
    },
    up(pointer: IHoldPointer): boolean {
      if (!pointer.trusted) return false;
      if (armed?.pointer.pointerId === pointer.pointerId) clearTimer();
      if (pointer.button !== 0 || !matches(pointer)) return false;
      release!.released = true;
      expireRelease();
      return true;
    },
    click(pointer: IHoldPointer): boolean {
      if (
        !pointer.trusted ||
        pointer.button !== 0 ||
        pointer.detail === 0 ||
        !matches(pointer)
      )
        return false;
      clearRelease();
      return true;
    },
    reset,
    isSuppressingRelease: () => release !== undefined,
    dispose() {
      enabled = false;
      reset();
      clearRelease();
    },
  };
}
