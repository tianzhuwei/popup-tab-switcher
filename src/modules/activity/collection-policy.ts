/** Local collection may run without remote prediction after startup recovery. */
export class ActivityCollectionPolicy {
  private ranking: boolean | undefined;
  private local: boolean | undefined;
  private suspended = false;

  constructor(private apply: (enabled: boolean) => void) {}

  setRanking(enabled: boolean): void {
    this.ranking = enabled;
    this.update();
  }

  setLocal(enabled: boolean): void {
    this.local = enabled;
    this.update();
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    this.update();
  }

  private update(): void {
    // Worker startup must restore both saved sources before changing the
    // persisted collection revision and sealing a still-valid focus interval.
    if (
      !this.suspended &&
      (this.ranking === undefined || this.local === undefined)
    )
      return;
    this.apply(
      !this.suspended && (this.ranking === true || this.local === true)
    );
  }
}
