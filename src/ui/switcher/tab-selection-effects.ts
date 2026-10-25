interface ISelectionState {
  isSelected: boolean;
  isActive: boolean;
  isReducedMotion: boolean;
  isPointerSelection: boolean;
  textScrollSpeed: number;
  textScrollDelay: number;
}

interface IEffects {
  schedule: (callback: () => void) => number;
  cancel: (frame: number) => void;
  focus: () => void;
  startText: () => void;
  cancelText: () => void;
}

/** Pointer sweeps never scroll focus or measure a row that has already been left. */
export function createTabSelectionEffects(effects: IEffects) {
  let state: ISelectionState | undefined;
  let frame: number | undefined;
  let generation = 0;
  let disposed = false;

  function cancelText() {
    generation++;
    if (frame !== undefined) effects.cancel(frame);
    frame = undefined;
    effects.cancelText();
  }

  return {
    update(next: ISelectionState) {
      if (disposed) return;
      const previous = state;
      state = { ...next };
      if (
        next.isSelected &&
        next.isActive &&
        !next.isPointerSelection &&
        (!previous?.isSelected ||
          !previous.isActive ||
          previous.isPointerSelection)
      )
        effects.focus();

      // Changing input ownership alone must not restart an existing marquee.
      if (
        previous &&
        previous.isSelected === next.isSelected &&
        previous.isActive === next.isActive &&
        previous.isReducedMotion === next.isReducedMotion &&
        previous.textScrollSpeed === next.textScrollSpeed &&
        previous.textScrollDelay === next.textScrollDelay
      )
        return;
      cancelText();
      if (!next.isSelected || !next.isActive || next.isReducedMotion) return;
      const request = generation;
      frame = effects.schedule(() => {
        if (disposed || request !== generation) return;
        frame = undefined;
        if (state?.isSelected && state.isActive && !state.isReducedMotion)
          effects.startText();
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelText();
    },
  };
}
