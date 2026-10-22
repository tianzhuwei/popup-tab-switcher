/** Local collection may run without remote prediction after startup recovery. */
export class ActivityCollectionPolicy {
  private ranking: boolean | undefined;
  private local = false;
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
    this.apply(
      this.ranking !== undefined &&
        !this.suspended &&
        (this.ranking || this.local)
    );
  }
}
