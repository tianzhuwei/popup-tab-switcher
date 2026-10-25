import assert from "assert";
import {
  createSelectionMotion,
  ISelectionMotionState,
} from "./selection-motion";

function fixture() {
  const state: ISelectionMotionState = {
    isActive: true,
    isMotionEnabled: true,
    isPointerSelection: true,
    selectedTabId: 1,
    selectedTabIndex: 0,
    protectedTabCount: 2,
    tabOrder: "1,2,3,4,5",
    zoomFactor: 1,
  };
  const classes = new Set<string>();
  const frames = new Map<number, FrameRequestCallback>();
  const animations: {
    frames: Keyframe[];
    options: KeyframeAnimationOptions;
    animation: Animation;
    cancelled: number;
  }[] = [];
  const operations: string[] = [];
  let nextFrame = 0;
  let rendered = "matrix(1, 0, 0, 1, 0, 0)";
  let reads = 0;
  let rowAnimations: Animation[] = [];
  const row = {
    get offsetTop() {
      return (
        state.selectedTabIndex * 46 + (state.selectedTabIndex >= 2 ? 16 : 0)
      );
    },
    offsetHeight: 46,
    getAnimations: () => rowAnimations,
  };
  const list = {
    classList: {
      add: (value: string) => classes.add(value),
      remove: (value: string) => classes.delete(value),
      contains: (value: string) => classes.has(value),
    },
    querySelector: () => row,
  };
  const highlight = {
    parentElement: list,
    style: { transform: "" },
    animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      const record = {
        frames: keyframes,
        options,
        cancelled: 0,
        animation: undefined as unknown as Animation,
      };
      record.animation = {
        onfinish: null,
        cancel() {
          record.cancelled++;
          operations.push("cancel");
        },
      } as unknown as Animation;
      animations.push(record);
      return record.animation;
    },
  };
  const motion = createSelectionMotion({
    state: () => state,
    highlight: () => highlight as unknown as HTMLElement,
    requestFrame(callback) {
      frames.set(++nextFrame, callback);
      return nextFrame;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    computedStyle() {
      reads++;
      operations.push("read");
      return { transform: rendered, opacity: "0.7" };
    },
  });
  return {
    state,
    classes,
    frames,
    animations,
    motion,
    highlight,
    operations,
    reads: () => reads,
    visual: (value: string) => {
      rendered = value;
    },
    rowAnimations: (value: Animation[]) => {
      rowAnimations = value;
    },
    select(index: number) {
      state.selectedTabIndex = index;
      state.selectedTabId = index + 1;
      motion.schedule();
    },
    flush() {
      const queued = [...frames];
      frames.clear();
      for (const [, callback] of queued) callback(0);
    },
  };
}

describe("Selection highlight motion", () => {
  it("coalesces a fast pointer sweep to one frame and its latest target", () => {
    const f = fixture();
    f.motion.schedule();
    f.flush();
    f.select(1);
    f.select(2);
    f.select(4);
    assert.strictEqual(f.frames.size, 1);
    assert.strictEqual(f.reads(), 0);
    f.flush();
    assert.strictEqual(f.animations.length, 1);
    assert.strictEqual(f.reads(), 1);
    assert.deepStrictEqual(f.animations[0].frames[1], {
      transform: "translateY(200px)",
      opacity: 1,
    });
    assert.strictEqual(f.animations[0].options.duration, 130);
    assert.strictEqual(
      f.animations[0].options.easing,
      "cubic-bezier(0.2, 0.75, 0.25, 1)"
    );
    f.motion.dispose();
  });

  it("retargets reversals from the rendered position without fading across groups", () => {
    const f = fixture();
    f.motion.schedule();
    f.flush();
    f.visual("matrix(1, 0, 0, 1, 0, 15)");
    f.select(3);
    f.flush();
    assert.deepStrictEqual(f.animations[0].frames[0], {
      transform: "matrix(1, 0, 0, 1, 0, 15)",
      opacity: "0.7",
    });
    f.visual("matrix(1, 0, 0, 1, 0, 40)");
    f.operations.length = 0;
    f.select(0);
    f.flush();
    assert.deepStrictEqual(f.operations, ["read", "cancel"]);
    assert.strictEqual(f.animations[0].cancelled, 1);
    assert.deepStrictEqual(f.animations[1].frames[0], {
      transform: "matrix(1, 0, 0, 1, 0, 40)",
      opacity: "0.7",
    });
    f.motion.dispose();
  });

  it("preserves the existing keyboard bounce and group-cross fade", () => {
    const f = fixture();
    f.state.isPointerSelection = false;
    f.motion.schedule();
    f.flush();
    f.select(1);
    f.flush();
    assert.strictEqual(f.animations[0].options.duration, 130);
    assert.strictEqual(
      f.animations[0].options.easing,
      "cubic-bezier(0.2, 0.75, 0.25, 1.16)"
    );
    f.select(2);
    f.flush();
    assert.deepStrictEqual(f.animations[1].frames[0], {
      transform: "translateY(113px)",
      opacity: 0.2,
    });
    assert.strictEqual(
      f.animations[1].options.easing,
      "cubic-bezier(0.2, 0.8, 0.2, 1)"
    );
    f.motion.dispose();
  });

  it("clears synchronously on pointer exit and ignores a stale frame after reentry", () => {
    const f = fixture();
    f.motion.schedule();
    f.flush();
    f.select(1);
    f.flush();
    f.select(2);
    const stale = [...f.frames.values()][0];
    f.state.isActive = false;
    f.motion.schedule();
    assert.strictEqual(f.classes.has("card__tabList_selectionActive"), false);
    assert.strictEqual(f.animations[0].cancelled, 1);
    assert.strictEqual(f.frames.size, 0);
    f.state.isActive = true;
    f.select(4);
    stale(0);
    assert.strictEqual(f.frames.size, 1);
    f.flush();
    assert.strictEqual(f.highlight.style.transform, "translateY(200px)");
    assert.strictEqual(f.animations.length, 1);
    f.motion.dispose();
  });

  it("honors disabled/reduced motion and does not restart an unchanged selection", () => {
    const f = fixture();
    f.state.isMotionEnabled = false;
    f.motion.schedule();
    assert.strictEqual(f.frames.size, 0);
    f.state.isMotionEnabled = true;
    f.motion.schedule();
    f.flush();
    f.motion.schedule();
    f.motion.schedule();
    f.flush();
    assert.strictEqual(f.animations.length, 0);
    assert.strictEqual(f.reads(), 0);
    f.state.isMotionEnabled = false;
    f.motion.schedule();
    assert.strictEqual(f.classes.size, 0);
    f.motion.dispose();
  });

  it("snaps to changed order/zoom instead of animating a stale geometry", () => {
    const f = fixture();
    f.motion.schedule();
    f.flush();
    f.state.tabOrder = "5,4,3,2,1";
    f.select(1);
    f.flush();
    assert.strictEqual(f.animations.length, 0);
    f.state.zoomFactor = 2;
    f.select(2);
    f.flush();
    assert.strictEqual(f.animations.length, 0);
    f.motion.dispose();
  });

  it("keeps the row FLIP fallback and cannot resurrect after its owner clears", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "KeyframeEffect"
    );
    class Effect {
      getKeyframes() {
        return [{ transform: "translateY(46px)" }];
      }
    }
    Object.defineProperty(globalThis, "KeyframeEffect", {
      configurable: true,
      value: Effect,
    });
    const f = fixture();
    try {
      f.motion.schedule();
      f.flush();
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      f.rowAnimations([
        {
          effect: new Effect(),
          playState: "running",
          pending: false,
          finished,
        } as unknown as Animation,
      ]);
      f.select(1);
      f.flush();
      assert.strictEqual(f.classes.size, 0);
      assert.strictEqual(f.animations.length, 0);
      f.state.isActive = false;
      f.motion.schedule();
      f.rowAnimations([]);
      finish();
      await finished;
      await Promise.resolve();
      await Promise.resolve();
      assert.strictEqual(f.frames.size, 0);
      assert.strictEqual(f.classes.size, 0);
    } finally {
      f.motion.dispose();
      if (descriptor)
        Object.defineProperty(globalThis, "KeyframeEffect", descriptor);
      else Reflect.deleteProperty(globalThis, "KeyframeEffect");
    }
  });

  it("releases its animation/frame on disposal and does no later work", () => {
    const f = fixture();
    f.motion.schedule();
    f.flush();
    f.select(1);
    f.flush();
    f.select(2);
    const stale = [...f.frames.values()][0];
    f.motion.dispose();
    stale(0);
    f.motion.schedule();
    assert.strictEqual(f.frames.size, 0);
    assert.strictEqual(f.classes.size, 0);
    assert.strictEqual(f.animations[0].cancelled, 1);
    assert.strictEqual(f.animations.length, 1);
  });
});
