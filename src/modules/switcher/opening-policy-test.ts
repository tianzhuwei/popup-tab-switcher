import assert from "assert";
import { createOpeningSession } from "./opening-policy";

function session() {
  let id = 0;
  return createOpeningSession(
    () => String(++id),
    () => 100
  );
}

describe("popup opening ownership", () => {
  it("reuses the opening on repeats and locks a pending update immediately", async () => {
    const state = session();
    const opening = state.begin();
    assert.strictEqual(state.begin(), opening);
    assert.strictEqual(opening.startedAt, 100);
    const result = Promise.resolve().then(() =>
      state.canApply(opening, opening.id)
    );
    assert.strictEqual(state.lock(), true);
    assert.strictEqual(await result, false);
    assert.strictEqual(state.lock(), false);
  });

  it("rejects mismatched and already applied updates", () => {
    const state = session();
    const opening = state.begin();
    assert.strictEqual(state.canApply(opening, "another-opening"), false);
    assert.strictEqual(state.canApply(opening, opening.id), true);
    opening.updateApplied = true;
    assert.strictEqual(state.canApply(opening, opening.id), false);
  });

  it("invalidates synchronously and lets a new opening bypass an old pending request", async () => {
    const state = session();
    const old = state.begin();
    const generation = state.generation;
    let release!: () => void;
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    const applied: string[] = [];
    const stale = state.enqueue(async () => {
      await response;
      if (generation === state.generation && state.canApply(old, old.id))
        applied.push("old");
    });
    await Promise.resolve();
    state.invalidate();
    assert.strictEqual(state.opening, undefined);
    assert.strictEqual(state.generation, generation + 1);
    const next = state.begin();
    await state.enqueue(async () => {
      applied.push(next.id);
    });
    release();
    await stale;
    assert.deepStrictEqual(applied, [next.id]);
    assert.strictEqual(state.canApply(old, old.id), false);
  });

  it("keeps shortcut requests in order and recovers after one fails", async () => {
    const state = session();
    const events: number[] = [];
    const first = state.enqueue(async () => {
      events.push(1);
      throw new Error("unavailable");
    });
    const second = state.enqueue(async () => {
      events.push(2);
    });
    const third = state.enqueue(async () => {
      events.push(3);
    });
    await assert.rejects(first, /unavailable/);
    await Promise.all([second, third]);
    assert.deepStrictEqual(events, [1, 2, 3]);
  });
});
