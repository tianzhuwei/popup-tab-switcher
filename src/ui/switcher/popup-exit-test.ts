import assert from "assert";
import { watchPopupExit } from "./popup-exit";

function fixture() {
  let callback!: () => void;
  let current = true;
  let hidden = 0;
  let cancelled = 0;
  let recovered = 0;
  const exit = watchPopupExit({
    isCurrent: () => current,
    hide: () => {
      hidden++;
    },
    onTimeout: () => {
      recovered++;
    },
    schedule(next, delay) {
      assert.strictEqual(delay, 250);
      callback = next;
      return () => {
        cancelled++;
      };
    },
  });
  return {
    exit,
    fire: () => callback(),
    stale: () => {
      current = false;
    },
    counts: () => ({ hidden, cancelled, recovered }),
  };
}

describe("Popup exit completion", () => {
  it("hides a stuck exit when no finish event arrives", () => {
    const f = fixture();
    f.fire();
    assert.deepStrictEqual(f.counts(), {
      hidden: 1,
      cancelled: 1,
      recovered: 1,
    });
    f.exit.finish();
    f.fire();
    assert.strictEqual(f.counts().hidden, 1);
  });

  it("finishes normally or on animation cancellation exactly once", () => {
    const f = fixture();
    f.exit.finish();
    f.exit.finish();
    f.fire();
    assert.deepStrictEqual(f.counts(), {
      hidden: 1,
      cancelled: 1,
      recovered: 0,
    });
  });

  it("does not let a prior close hide a reopened popup", () => {
    const f = fixture();
    f.stale();
    f.fire();
    f.exit.finish();
    assert.deepStrictEqual(f.counts(), {
      hidden: 0,
      cancelled: 1,
      recovered: 0,
    });
  });

  it("cleans the fallback on reopen or disposal and ignores queued callbacks", () => {
    const f = fixture();
    f.exit.cancel();
    f.exit.cancel();
    f.fire();
    f.exit.finish();
    assert.deepStrictEqual(f.counts(), {
      hidden: 0,
      cancelled: 1,
      recovered: 0,
    });
  });
});
