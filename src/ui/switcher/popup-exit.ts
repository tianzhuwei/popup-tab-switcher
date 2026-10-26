interface IOptions {
  isCurrent: () => boolean;
  hide: () => void;
  schedule?: (callback: () => void, delay: number) => () => void;
  onTimeout?: () => void;
}

/** Animation events are best-effort; an old close must never hide a new popup. */
export function watchPopupExit(options: IOptions) {
  let active = true;
  let cancelTimer = () => {};
  const finish = () => {
    if (!active) return;
    active = false;
    cancelTimer();
    if (options.isCurrent()) options.hide();
  };
  const schedule =
    options.schedule ||
    ((callback, delay) => {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    });
  cancelTimer = schedule(() => {
    if (active && options.isCurrent()) options.onTimeout?.();
    finish();
  }, 250);
  return {
    finish,
    cancel() {
      if (!active) return;
      active = false;
      cancelTimer();
    },
  };
}
