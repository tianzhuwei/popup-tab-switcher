export interface ISelectionMotionState {
  isActive: boolean;
  isMotionEnabled: boolean;
  isPointerSelection: boolean;
  selectedTabId: number | undefined;
  selectedTabIndex: number;
  protectedTabCount: number;
  tabOrder: string;
  zoomFactor: number;
}

interface IPosition {
  tabId: number;
  index: number;
  top: number;
  height: number;
  isProtected: boolean;
  tabOrder: string;
  zoomFactor: number;
}

interface IOptions {
  state: () => ISelectionMotionState;
  highlight: () => HTMLElement | undefined;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (frame: number) => void;
  computedStyle?: (
    element: Element
  ) => Pick<CSSStyleDeclaration, "transform" | "opacity">;
}

/** One highlight follows the latest selection, including an interrupted glide. */
export function createSelectionMotion(options: IOptions) {
  const requestFrame =
    options.requestFrame || ((callback) => requestAnimationFrame(callback));
  const cancelFrame =
    options.cancelFrame || ((frame) => cancelAnimationFrame(frame));
  const computedStyle =
    options.computedStyle || ((element) => window.getComputedStyle(element));
  let animation: Animation | undefined;
  let frame: number | undefined;
  let previous: IPosition | undefined;
  let generation = 0;
  let frameGeneration = 0;
  let disposed = false;

  function cancelAnimation() {
    if (!animation) return;
    animation.onfinish = null;
    animation.cancel();
    animation = undefined;
  }

  function reset() {
    generation++;
    frameGeneration++;
    if (frame !== undefined) cancelFrame(frame);
    frame = undefined;
    cancelAnimation();
    options
      .highlight()
      ?.parentElement?.classList.remove("card__tabList_selectionActive");
    previous = undefined;
  }

  function schedule() {
    if (disposed) return;
    const state = options.state();
    if (!state.isActive || !state.isMotionEnabled) {
      reset();
      return;
    }
    generation++;
    // Solid's keyed rows settle before the frame; a sweep keeps only its latest target.
    if (frame !== undefined) return;
    const scheduled = ++frameGeneration;
    frame = requestFrame(() => {
      if (disposed || scheduled !== frameGeneration) return;
      frame = undefined;
      update(generation);
    });
  }

  function update(request: number) {
    if (disposed || request !== generation) return;
    const state = options.state();
    if (!state.isActive || !state.isMotionEnabled) {
      reset();
      return;
    }
    const highlight = options.highlight();
    const list = highlight?.parentElement;
    const row = list?.querySelector<HTMLElement>(".tab_selected");
    if (!highlight || !list || !row || state.selectedTabId === undefined) {
      reset();
      return;
    }
    const next: IPosition = {
      tabId: state.selectedTabId,
      index: state.selectedTabIndex,
      top: row.offsetTop,
      height: row.offsetHeight,
      isProtected: state.selectedTabIndex < state.protectedTabCount,
      tabOrder: state.tabOrder,
      zoomFactor: state.zoomFactor,
    };
    const rowAnimations = row.getAnimations().filter((item) => {
      const effect = item.effect;
      return (
        (item.playState === "running" || item.pending) &&
        effect instanceof KeyframeEffect &&
        effect
          .getKeyframes()
          .some((keyframe) => keyframe.transform !== undefined)
      );
    });
    if (rowAnimations.length) {
      // The row's own background follows its pin/ranking FLIP without drifting.
      list.classList.remove("card__tabList_selectionActive");
      cancelAnimation();
      previous = next;
      void Promise.allSettled(rowAnimations.map((item) => item.finished)).then(
        () => {
          if (!disposed && request === generation) schedule();
        }
      );
      return;
    }
    const wasVisible = list.classList.contains("card__tabList_selectionActive");
    if (
      wasVisible &&
      previous?.tabId === next.tabId &&
      previous.top === next.top &&
      previous.height === next.height &&
      previous.tabOrder === next.tabOrder &&
      previous.zoomFactor === next.zoomFactor
    )
      return;
    const shouldAnimate =
      wasVisible &&
      previous !== undefined &&
      previous.tabId !== next.tabId &&
      previous.tabOrder === next.tabOrder &&
      previous.height === next.height &&
      previous.zoomFactor === next.zoomFactor;
    const crossedGroup =
      !state.isPointerSelection &&
      previous !== undefined &&
      (previous.isProtected !== next.isProtected ||
        Math.abs(previous.index - next.index) > 2);
    // Read before cancel(): a reversed pointer sweep starts where the glow is now.
    const start = shouldAnimate ? computedStyle(highlight) : undefined;
    const startTransform = start?.transform;
    const startOpacity = start?.opacity;
    cancelAnimation();
    const transform = `translateY(${next.top}px)`;
    highlight.style.transform = transform;
    list.classList.add("card__tabList_selectionActive");
    if (shouldAnimate) {
      const nextAnimation = highlight.animate(
        [
          crossedGroup
            ? {
                transform: `translateY(${next.top + 5 / state.zoomFactor}px)`,
                opacity: 0.2,
              }
            : { transform: startTransform, opacity: startOpacity },
          { transform, opacity: 1 },
        ],
        {
          duration: 130,
          easing: state.isPointerSelection
            ? "cubic-bezier(0.2, 0.75, 0.25, 1)"
            : crossedGroup
            ? "cubic-bezier(0.2, 0.8, 0.2, 1)"
            : "cubic-bezier(0.2, 0.75, 0.25, 1.16)",
        }
      );
      animation = nextAnimation;
      nextAnimation.onfinish = () => {
        if (animation === nextAnimation) animation = undefined;
      };
    }
    previous = next;
  }

  return {
    schedule,
    dispose() {
      disposed = true;
      reset();
    },
  };
}
