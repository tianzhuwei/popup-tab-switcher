export interface IRankingOpening {
  id: string;
  startedAt: number;
  locked: boolean;
  updateRequested: boolean;
  updateApplied: boolean;
  ignoreLayoutScroll: boolean;
}

/** Local ownership only: locking and invalidation never wait for a message. */
export function createOpeningSession(
  createId: () => string,
  now: () => number
) {
  let generation = 0;
  let opening: IRankingOpening | undefined;
  let pending = Promise.resolve();

  return {
    get generation() {
      return generation;
    },
    get opening() {
      return opening;
    },
    begin(): IRankingOpening {
      return (opening ||= {
        id: createId(),
        startedAt: now(),
        locked: false,
        updateRequested: false,
        updateApplied: false,
        ignoreLayoutScroll: false,
      });
    },
    invalidate(): void {
      generation += 1;
      pending = Promise.resolve();
      opening = undefined;
    },
    lock(): boolean {
      if (!opening || opening.locked) return false;
      opening.locked = true;
      opening.ignoreLayoutScroll = false;
      return true;
    },
    canApply(target: IRankingOpening, popupId: string): boolean {
      return (
        target.id === popupId &&
        opening === target &&
        !target.locked &&
        !target.updateApplied
      );
    },
    enqueue(operation: () => Promise<void>): Promise<void> {
      const request = pending.then(operation);
      // A failed request must not prevent later shortcuts from being processed.
      pending = request.catch(() => {});
      return request;
    },
  };
}
