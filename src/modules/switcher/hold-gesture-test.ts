import assert from "assert";
import { createHoldGesture, IHoldPointer } from "./hold-gesture";

function fixture() {
  let time = 0;
  let nextId = 0;
  let eligible = true;
  let cancelled = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const opened: { x: number; y: number }[] = [];
  const completions: ((shown: boolean) => void)[] = [];
  const gesture = createHoldGesture({
    now: () => time,
    schedule(callback, delay) {
      const id = ++nextId;
      timers.set(id, { at: time + delay, callback });
      return id;
    },
    clear: (id) => timers.delete(id as number),
    open(point) {
      opened.push(point);
      return {
        cancel: () => cancelled++,
        done: new Promise<boolean>((resolve) => completions.push(resolve)),
      };
    },
  });
  const pointer = (changes: Partial<IHoldPointer> = {}): IHoldPointer => ({
    pointerId: 1,
    trusted: true,
    primary: true,
    mouse: true,
    button: 0,
    buttons: 1,
    modified: false,
    detail: 1,
    x: 20,
    y: 30,
    ...changes,
  });
  return {
    gesture,
    timers,
    opened,
    pointer,
    completions,
    cancelled: () => cancelled,
    eligibility: (value: boolean) => (eligible = value),
    down(changes?: Partial<IHoldPointer>) {
      gesture.down(pointer(changes), () => eligible);
    },
    advance(milliseconds: number, late = false) {
      const end = time + milliseconds;
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        time = late ? end : next[1].at;
        timers.delete(next[0]);
        next[1].callback();
      }
      time = end;
    },
  };
}

describe("Click-and-hold gesture", () => {
  it("defaults off and preserves short presses without consuming their release or click", () => {
    const f = fixture();
    f.down();
    f.advance(1000);
    assert.strictEqual(f.opened.length, 0);
    f.gesture.configure(true, 650);
    f.down();
    f.advance(649);
    assert.strictEqual(f.gesture.up(f.pointer({ buttons: 0 })), false);
    assert.strictEqual(f.gesture.click(f.pointer({ buttons: 0 })), false);
    f.advance(1);
    assert.strictEqual(f.opened.length, 0);
    assert.strictEqual(f.timers.size, 0);
  });

  it("opens once at the configured threshold and keeps a loading opening alive on release", () => {
    const f = fixture();
    f.gesture.configure(true, 650);
    f.down();
    f.advance(649);
    assert.deepStrictEqual(f.opened, []);
    f.advance(1);
    assert.deepStrictEqual(f.opened, [{ x: 20, y: 30 }]);
    assert.strictEqual(f.gesture.isSuppressingRelease(), true);
    assert.strictEqual(f.gesture.up(f.pointer({ buttons: 0 })), true);
    assert.strictEqual(f.cancelled(), 0);
    assert.strictEqual(f.gesture.click(f.pointer({ buttons: 0 })), true);
    assert.strictEqual(f.gesture.isSuppressingRelease(), false);
    f.advance(2000);
    assert.strictEqual(f.opened.length, 1);
  });

  it("does not swallow unrelated pointers or keyboard activation", () => {
    const f = fixture();
    f.gesture.configure(true, 650);
    f.down();
    f.advance(650);
    assert.strictEqual(f.gesture.up(f.pointer({ pointerId: 2 })), false);
    assert.strictEqual(f.gesture.click(f.pointer({ detail: 0 })), false);
    assert.strictEqual(f.gesture.click(f.pointer({ button: 2 })), false);
    assert.strictEqual(f.gesture.click(f.pointer({ trusted: false })), false);
    assert.strictEqual(f.gesture.up(f.pointer({ buttons: 0 })), true);
    assert.strictEqual(
      f.gesture.click(f.pointer({ pointerId: undefined })),
      true
    );
  });

  it("allows a fresh physical press instead of swallowing its next click", () => {
    const f = fixture();
    f.gesture.configure(true, 650);
    f.down();
    f.advance(650);
    f.gesture.up(f.pointer({ buttons: 0 }));
    f.down({ x: 50 });
    assert.strictEqual(f.gesture.isSuppressingRelease(), false);
    assert.strictEqual(f.gesture.up(f.pointer({ x: 50, buttons: 0 })), false);
    assert.strictEqual(
      f.gesture.click(f.pointer({ x: 50, buttons: 0 })),
      false
    );
  });

  it("expires a release whose compatibility click never arrived", () => {
    const f = fixture();
    f.gesture.configure(true, 650);
    f.down();
    f.advance(650);
    f.gesture.up(f.pointer({ buttons: 0 }));
    f.advance(750);
    assert.strictEqual(f.gesture.isSuppressingRelease(), false);
    assert.strictEqual(f.gesture.click(f.pointer()), false);
  });

  it("cancels movement, scrolling/selection interruptions and rejects ineligible input", () => {
    for (const changes of [
      { trusted: false },
      { primary: false },
      { mouse: false },
      { button: 2 },
      { buttons: 3 },
      { modified: true },
      { detail: 2 },
      { x: NaN },
    ]) {
      const f = fixture();
      f.gesture.configure(true, 650);
      f.down(changes);
      f.advance(650);
      assert.deepStrictEqual(f.opened, []);
    }
    const f = fixture();
    f.gesture.configure(true, 650);
    f.eligibility(false);
    f.down();
    assert.strictEqual(f.timers.size, 0);
    f.eligibility(true);
    f.down();
    assert.strictEqual(f.gesture.move(f.pointer({ x: 29 })), false);
    f.advance(650);
    assert.deepStrictEqual(f.opened, []);
    f.down();
    f.gesture.reset();
    f.advance(650);
    assert.deepStrictEqual(f.opened, []);
  });

  it("rechecks target eligibility and rejects a timer delayed by suspension", () => {
    const f = fixture();
    f.gesture.configure(true, 650);
    f.down();
    f.eligibility(false);
    f.advance(650);
    assert.deepStrictEqual(f.opened, []);
    f.eligibility(true);
    f.down();
    f.advance(2000, true);
    assert.deepStrictEqual(f.opened, []);
  });

  it("uses normalized boundaries and revokes pending openings when disabled or reset", async () => {
    const f = fixture();
    f.gesture.configure(true, 1);
    f.down();
    f.advance(399);
    assert.deepStrictEqual(f.opened, []);
    f.advance(1);
    assert.strictEqual(f.opened.length, 1);
    f.gesture.reset();
    assert.strictEqual(f.cancelled(), 1);
    f.gesture.configure(true, 9000);
    f.down();
    f.advance(1199);
    assert.strictEqual(f.opened.length, 1);
    f.advance(1);
    assert.strictEqual(f.opened.length, 2);
    f.completions[1](true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    f.gesture.reset();
    assert.strictEqual(f.cancelled(), 1);
    f.down();
    f.gesture.configure(false, 650);
    f.advance(1200);
    assert.strictEqual(f.opened.length, 2);
    assert.strictEqual(f.timers.size, 0);
    f.gesture.dispose();
  });

  it("consumes movement only after committing and releases it after mouse-up", () => {
    const f = fixture();
    f.gesture.configure(true, 650);
    f.down();
    assert.strictEqual(f.gesture.move(f.pointer({ x: 25 })), false);
    f.advance(650);
    assert.strictEqual(f.gesture.move(f.pointer({ x: 80 })), true);
    f.gesture.up(f.pointer({ buttons: 0 }));
    assert.strictEqual(f.gesture.move(f.pointer({ buttons: 0, x: 90 })), false);
  });
});
