import assert from "assert";
import { createTabSelectionEffects } from "./tab-selection-effects";

function fixture() {
  const frames = new Map<number, () => void>();
  const scheduled: (() => void)[] = [];
  const cancellations: number[] = [];
  let sequence = 0;
  let focusCount = 0;
  let startCount = 0;
  let stopCount = 0;
  const selection = {
    isSelected: true,
    isActive: true,
    isReducedMotion: false,
    isPointerSelection: true,
    textScrollSpeed: 1,
    textScrollDelay: 1000,
  };
  const effects = createTabSelectionEffects({
    schedule(callback) {
      scheduled.push(callback);
      frames.set(++sequence, callback);
      return sequence;
    },
    cancel(id) {
      cancellations.push(id);
      frames.delete(id);
    },
    focus: () => {
      focusCount++;
    },
    startText: () => {
      startCount++;
    },
    cancelText: () => {
      stopCount++;
    },
  });
  return {
    effects,
    frames,
    scheduled,
    cancellations,
    selection,
    counts: () => ({ focus: focusCount, start: startCount, stop: stopCount }),
    flush() {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback();
      }
    },
  };
}

describe("Tab selection focus and marquee work", () => {
  it("never focuses hover selections and schedules text measurement once per settled selection", () => {
    const f = fixture();
    f.effects.update(f.selection);
    f.effects.update(f.selection);
    assert.strictEqual(f.frames.size, 1);
    assert.strictEqual(f.scheduled.length, 1);
    assert.deepStrictEqual(f.counts(), { focus: 0, start: 0, stop: 1 });
    f.flush();
    assert.deepStrictEqual(f.counts(), { focus: 0, start: 1, stop: 1 });
    f.effects.dispose();
  });

  it("focuses keyboard selections immediately without restarting text when only input ownership changes", () => {
    const f = fixture();
    f.effects.update(f.selection);
    f.flush();
    f.effects.update({ ...f.selection, isPointerSelection: false });
    f.effects.update({ ...f.selection, isPointerSelection: false });
    assert.deepStrictEqual(f.counts(), { focus: 1, start: 1, stop: 1 });
    assert.strictEqual(f.scheduled.length, 1);
    f.effects.update({
      ...f.selection,
      isSelected: false,
      isPointerSelection: false,
    });
    f.effects.update({ ...f.selection, isPointerSelection: false });
    assert.strictEqual(f.counts().focus, 2);
    f.effects.dispose();
  });

  it("does not measure transient rows or resurrect their cancelled frame callbacks", () => {
    const f = fixture();
    f.effects.update(f.selection);
    const oldFrame = f.scheduled[0];
    f.effects.update({ ...f.selection, isSelected: false });
    assert.deepStrictEqual(f.cancellations, [1]);
    assert.strictEqual(f.frames.size, 0);
    oldFrame();
    assert.strictEqual(f.counts().start, 0);
    f.effects.update(f.selection);
    f.flush();
    oldFrame();
    assert.strictEqual(f.counts().start, 1);
    f.effects.dispose();
  });

  it("cancels pending and active work on close, reduced motion or disposal", () => {
    for (const changes of [{ isActive: false }, { isReducedMotion: true }]) {
      const f = fixture();
      f.effects.update(f.selection);
      const oldFrame = f.scheduled[0];
      f.effects.update({ ...f.selection, ...changes });
      oldFrame();
      f.flush();
      assert.strictEqual(f.counts().start, 0);
      assert.strictEqual(f.counts().focus, 0);
      f.effects.dispose();
      const stops = f.counts().stop;
      f.effects.dispose();
      f.effects.update(f.selection);
      oldFrame();
      assert.strictEqual(f.counts().stop, stops);
      assert.strictEqual(f.counts().start, 0);

      const running = fixture();
      running.effects.update(running.selection);
      running.flush();
      const beforeStop = running.counts().stop;
      running.effects.update({ ...running.selection, ...changes });
      assert.strictEqual(running.counts().start, 1);
      assert.strictEqual(running.counts().stop, beforeStop + 1);
      assert.strictEqual(running.frames.size, 0);
      running.effects.dispose();
    }
  });

  it("retains normal keyboard focus under reduced motion and restarts text only for settings changes", () => {
    const f = fixture();
    const keyboard = { ...f.selection, isPointerSelection: false };
    f.effects.update({ ...keyboard, isReducedMotion: true });
    assert.strictEqual(f.counts().focus, 1);
    assert.strictEqual(f.frames.size, 0);
    f.effects.update(keyboard);
    f.flush();
    f.effects.update({ ...keyboard, textScrollSpeed: 2, textScrollDelay: 200 });
    assert.strictEqual(f.frames.size, 1);
    f.flush();
    assert.deepStrictEqual(f.counts(), { focus: 1, start: 2, stop: 3 });
    f.effects.dispose();
  });
});
