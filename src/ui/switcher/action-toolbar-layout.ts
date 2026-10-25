export const TOOLBAR_WIDTH = 36;
export const TOOLBAR_GAP = 10;
export const TOOLBAR_MAX_HEIGHT = 96;

export interface IActionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface IActionToolbarPlacement {
  side: "left" | "right";
  cardLeft: number;
  left: number;
  top: number;
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function positive(value: number): number {
  return Math.max(0, finite(value));
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, Math.max(minimum, maximum)));
}

/** Choose once per opening; selection, pointer motion and Undo do not re-place it. */
export function placeActionToolbar(
  card: IActionRect,
  viewport: { width: number; height: number },
  unit: number,
  pointer?: { x: number; y: number }
): IActionToolbarPlacement {
  unit = Number.isFinite(unit) && unit > 0 ? unit : 1;
  const viewportWidth = positive(viewport.width);
  const viewportHeight = positive(viewport.height);
  const width = TOOLBAR_WIDTH * unit;
  const height = TOOLBAR_MAX_HEIGHT * unit;
  const gap = TOOLBAR_GAP * unit;
  const margin = 20 * unit;
  const cardWidth = positive(card.width);
  let cardLeft = clamp(finite(card.left), 0, viewportWidth - cardWidth);
  const pointerIsValid =
    pointer !== undefined &&
    Number.isFinite(pointer.x) &&
    Number.isFinite(pointer.y) &&
    pointer.x >= 0 &&
    pointer.x < viewportWidth &&
    pointer.y >= 0 &&
    pointer.y < viewportHeight;
  const preferred =
    pointerIsValid &&
    Math.abs(pointer!.x - (cardLeft + cardWidth)) <
      Math.abs(pointer!.x - cardLeft)
      ? "right"
      : "left";
  const leftFits = cardLeft - gap - width >= margin;
  const rightFits =
    cardLeft + cardWidth + gap + width <= viewportWidth - margin;
  let side: "left" | "right" = preferred;
  if (!(preferred === "left" ? leftFits : rightFits)) {
    if (preferred === "left" ? rightFits : leftFits) {
      side = preferred === "left" ? "right" : "left";
    } else {
      // The card's CSS reserves the toolbar width and gap. Nudge only when a
      // centered card leaves too little space on both sides of that reservation.
      cardLeft =
        side === "left"
          ? margin + width + gap
          : viewportWidth - margin - width - gap - cardWidth;
      cardLeft = clamp(cardLeft, 0, viewportWidth - cardWidth);
    }
  }
  const desiredLeft =
    side === "left" ? cardLeft - gap - width : cardLeft + cardWidth + gap;
  const desiredTop = pointerIsValid
    ? pointer!.y + 8 * unit
    : finite(card.top) +
      Math.min(46 * unit, Math.max(0, positive(card.height) / 2 - 33 * unit));
  // Below the physical minimum viewport size the toolbar cannot fit in full;
  // keep its leading edge reachable rather than producing negative coordinates.
  const verticalMargin = Math.min(
    margin,
    Math.max(0, (viewportHeight - height) / 2)
  );
  return {
    side,
    cardLeft,
    left: clamp(desiredLeft, 0, viewportWidth - width),
    top: clamp(
      desiredTop,
      verticalMargin,
      viewportHeight - verticalMargin - height
    ),
  };
}

/** Fill only the horizontal air gap, not a bounding box over the tab panel. */
export function bridgeRect(
  card: IActionRect,
  toolbar: IActionRect,
  overlap = 0
): IActionRect {
  const cardLeft = finite(card.left);
  const cardRight = cardLeft + positive(card.width);
  const toolbarLeft = finite(toolbar.left);
  const toolbarRight = toolbarLeft + positive(toolbar.width);
  const top = Math.min(finite(card.top), finite(toolbar.top));
  const bottom = Math.max(
    finite(card.top) + positive(card.height),
    finite(toolbar.top) + positive(toolbar.height)
  );
  overlap = positive(overlap);
  if (toolbarRight <= cardLeft) {
    return {
      left: toolbarRight - overlap,
      top,
      width: cardLeft - toolbarRight + 2 * overlap,
      height: bottom - top,
    };
  }
  if (cardRight <= toolbarLeft) {
    return {
      left: cardRight - overlap,
      top,
      width: toolbarLeft - cardRight + 2 * overlap,
      height: bottom - top,
    };
  }
  return {
    left: Math.max(cardLeft, toolbarLeft),
    top,
    width: 0,
    height: bottom - top,
  };
}
