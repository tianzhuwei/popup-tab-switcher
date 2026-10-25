import {
  bridgeRect,
  placeActionToolbar,
  TOOLBAR_GAP,
  TOOLBAR_MAX_HEIGHT,
  TOOLBAR_WIDTH,
  IActionRect,
  IActionToolbarPlacement,
} from "./action-toolbar-layout";

interface IOptions {
  element: HTMLElement;
  zoomFactor: () => number;
  isOpen: () => boolean;
  updatePosition: () => void;
  onPositionChange: () => void;
}

const SURFACES = ".card, .popup-actions, .popup-actions__bridge";

/** Layout belongs to one opening, rather than following hover or selection. */
export function createActionToolbar(options: IOptions) {
  let placement: IActionToolbarPlacement | undefined;
  let pointer: { x: number; y: number } | undefined;
  let viewportKey = "";
  let layoutKey = "";
  let observer: ResizeObserver | undefined;
  let frame: number | undefined;
  let disposed = false;
  const find = (selector: string) =>
    options.element.shadowRoot?.querySelector<HTMLElement>(selector);
  const rect = (element: HTMLElement): IActionRect => ({
    left: element.offsetLeft,
    top: element.offsetTop,
    width: element.offsetWidth,
    height: element.offsetHeight,
  });
  const clamp = (value: number, minimum: number, maximum: number) =>
    Math.max(minimum, Math.min(value, Math.max(minimum, maximum)));

  function stopObserving() {
    observer?.disconnect();
    observer = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }

  function schedule() {
    if (disposed || !options.isOpen() || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!disposed && options.isOpen()) options.updatePosition();
    });
  }

  return {
    reset(point?: { x: number; y: number }) {
      placement = undefined;
      pointer = point && { ...point };
      viewportKey = layoutKey = "";
      for (const selector of [".popup-actions", ".popup-actions__bridge"]) {
        const surface = find(selector);
        if (surface) surface.style.visibility = "hidden";
      }
    },
    observe(toolbar: HTMLElement) {
      stopObserving();
      const current = new ResizeObserver(schedule);
      observer = current;
      current.observe(toolbar);
      // The sibling card is mounted before its toolbar's ref is assigned.
      queueMicrotask(() => {
        if (disposed || observer !== current) return;
        const card = find(".card");
        if (card) current.observe(card);
        schedule();
      });
      return () => {
        current.disconnect();
        if (observer === current) stopObserving();
      };
    },
    position(card: HTMLElement) {
      const toolbar = find(".popup-actions");
      const bridge = find(".popup-actions__bridge");
      if (disposed || !toolbar || !bridge) return;
      const unit = 1 / options.zoomFactor();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const nextViewport = `${viewport.width}:${viewport.height}:${unit}`;
      const cardRect = rect(card);
      if (!placement) {
        placement = placeActionToolbar(cardRect, viewport, unit, pointer);
        cardRect.left = placement.cardLeft;
      } else if (viewportKey !== nextViewport) {
        // A viewport/zoom change may require clamping, but never switches sides.
        const margin = 20 * unit;
        const reserve = (TOOLBAR_WIDTH + TOOLBAR_GAP) * unit;
        cardRect.left = clamp(
          cardRect.left,
          margin + (placement.side === "left" ? reserve : 0),
          viewport.width -
            cardRect.width -
            margin -
            (placement.side === "right" ? reserve : 0)
        );
        placement.left =
          placement.side === "left"
            ? cardRect.left - reserve
            : cardRect.left + cardRect.width + TOOLBAR_GAP * unit;
        placement.top = clamp(
          placement.top,
          Math.min(
            margin,
            Math.max(0, (viewport.height - TOOLBAR_MAX_HEIGHT * unit) / 2)
          ),
          viewport.height - margin - TOOLBAR_MAX_HEIGHT * unit
        );
      }
      viewportKey = nextViewport;
      card.style.left = `${cardRect.left}px`;
      toolbar.style.left = `${placement.left}px`;
      toolbar.style.top = `${placement.top}px`;
      toolbar.style.visibility = "visible";
      toolbar.dataset.side = placement.side;
      const toolbarRect = {
        ...rect(toolbar),
        left: placement.left,
        top: placement.top,
      };
      // The overlap stays behind the surfaces and covers their entrance scale.
      const gap = bridgeRect(
        cardRect,
        toolbarRect,
        cardRect.width * 0.035 + unit * 2
      );
      Object.assign(bridge.style, {
        left: `${gap.left}px`,
        top: `${gap.top}px`,
        width: `${gap.width}px`,
        height: `${gap.height}px`,
        visibility: "visible",
      });
      const nextLayout = [
        cardRect.left,
        cardRect.top,
        cardRect.width,
        cardRect.height,
        toolbarRect.left,
        toolbarRect.top,
        toolbarRect.width,
        toolbarRect.height,
      ].join(":");
      if (layoutKey !== nextLayout) {
        layoutKey = nextLayout;
        options.onPositionChange();
      }
    },
    contains(target: EventTarget | null) {
      return (
        target instanceof Node &&
        Boolean(
          Array.from(
            options.element.shadowRoot?.querySelectorAll(SURFACES) || []
          ).some((surface) => surface.contains(target))
        )
      );
    },
    dispose() {
      disposed = true;
      stopObserving();
    },
  };
}
