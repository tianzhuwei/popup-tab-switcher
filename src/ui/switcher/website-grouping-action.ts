import type { IWebsiteGroupingResult } from "../../modules/tabs/contracts";

interface IOptions {
  isOpen: () => boolean;
  onBusyChange: (busy: boolean) => void;
  perform: (undo: boolean) => Promise<IWebsiteGroupingResult>;
  onResult: (
    result: IWebsiteGroupingResult,
    undo: boolean,
    wasUndoFocused: boolean
  ) => void;
  onError: (error: unknown, undo: boolean) => void;
}

/** UI ownership ends on close; an already-sent browser action is never replayed. */
export function createWebsiteGroupingAction(options: IOptions) {
  let active: object | undefined;
  let disposed = false;
  let revision = 0;

  function invalidate() {
    revision += 1;
    if (active) {
      active = undefined;
      options.onBusyChange(false);
    }
    return revision;
  }

  const isCurrent = (snapshot: number) =>
    !disposed && snapshot === revision && options.isOpen();

  return {
    invalidate,
    isCurrent,
    dispose() {
      disposed = true;
      invalidate();
    },
    async run(undo: boolean, wasUndoFocused = false) {
      if (disposed || active || !options.isOpen()) return;
      const operation = {};
      const snapshot = ++revision;
      active = operation;
      const ownsAction = () => active === operation && isCurrent(snapshot);
      try {
        options.onBusyChange(true);
        const result = await options.perform(undo);
        if (!ownsAction()) return;
        if (!result)
          throw new Error("The extension is unavailable. Reopen the switcher.");
        options.onResult(result, undo, wasUndoFocused);
      } catch (error) {
        if (ownsAction()) options.onError(error, undo);
      } finally {
        if (active === operation) {
          active = undefined;
          options.onBusyChange(false);
        }
      }
    },
  };
}
