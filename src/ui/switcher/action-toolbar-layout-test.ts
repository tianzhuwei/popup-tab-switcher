import assert from "assert";
import {
  bridgeRect,
  placeActionToolbar,
  TOOLBAR_MAX_HEIGHT,
  TOOLBAR_WIDTH,
} from "./action-toolbar-layout";

const viewport = { width: 1000, height: 700 };
const card = { left: 300, top: 180, width: 420, height: 300 };

describe("Detached action toolbar placement", () => {
  it("prefers the opening pointer's nearest side and defaults left without one", () => {
    assert.deepStrictEqual(placeActionToolbar(card, viewport, 1), {
      side: "left",
      cardLeft: 300,
      left: 254,
      top: 226,
    });
    assert.strictEqual(
      placeActionToolbar(card, viewport, 1, { x: 740, y: 260 }).side,
      "right"
    );
    assert.strictEqual(
      placeActionToolbar(card, viewport, 1, { x: 280, y: 260 }).top,
      268
    );
  });

  it("switches sides when the preferred side has no room without moving the card", () => {
    const nearLeft = placeActionToolbar({ ...card, left: 20 }, viewport, 1, {
      x: 10,
      y: 100,
    });
    assert.deepStrictEqual(nearLeft, {
      side: "right",
      cardLeft: 20,
      left: 450,
      top: 108,
    });
    const nearRight = placeActionToolbar({ ...card, left: 560 }, viewport, 1, {
      x: 990,
      y: 100,
    });
    assert.strictEqual(nearRight.side, "left");
    assert.strictEqual(nearRight.cardLeft, 560);
    assert.strictEqual(nearRight.left, 514);
  });

  it("nudges a reserved-width card only when neither side initially fits", () => {
    const narrowViewport = { width: 600, height: 700 };
    const wideCard = { ...card, left: 43, width: 514 };
    const left = placeActionToolbar(wideCard, narrowViewport, 1);
    assert.deepStrictEqual(left, {
      side: "left",
      cardLeft: 66,
      left: 20,
      top: 226,
    });
    const right = placeActionToolbar(wideCard, narrowViewport, 1, {
      x: 580,
      y: 200,
    });
    assert.strictEqual(right.side, "right");
    assert.strictEqual(right.cardLeft, 20);
    assert.strictEqual(right.left, 544);
    assert.strictEqual(right.left + TOOLBAR_WIDTH, 580);
  });

  it("scales gaps, width, margins and pointer offset with page zoom", () => {
    const placement = placeActionToolbar(
      { left: 150, top: 90, width: 210, height: 150 },
      { width: 500, height: 350 },
      0.5,
      { x: 140, y: 120 }
    );
    assert.deepStrictEqual(placement, {
      side: "left",
      cardLeft: 150,
      left: 127,
      top: 124,
    });
  });

  it("reserves the third Undo slot before it appears and clamps near both vertical edges", () => {
    const below = placeActionToolbar(card, viewport, 1, { x: 280, y: 690 });
    assert.strictEqual(below.top, 700 - 20 - TOOLBAR_MAX_HEIGHT);
    const above = placeActionToolbar({ ...card, top: -100 }, viewport, 1);
    assert.strictEqual(above.top, 20);
    assert.deepStrictEqual(
      placeActionToolbar(card, viewport, 1, { x: 280, y: 690 }),
      below
    );
    // Actual two-/three-button height is deliberately not an input.
    assert.strictEqual(TOOLBAR_MAX_HEIGHT, 96);
  });

  it("uses default placement for invalid pointers and finite fallbacks for tiny viewports", () => {
    assert.deepStrictEqual(
      placeActionToolbar(card, viewport, 1, { x: NaN, y: 100 }),
      placeActionToolbar(card, viewport, 1)
    );
    assert.deepStrictEqual(
      placeActionToolbar(card, viewport, 1, { x: 100, y: Infinity }),
      placeActionToolbar(card, viewport, 1)
    );
    for (const width of [0, 20, 60, 100]) {
      const result = placeActionToolbar(
        { left: NaN, top: Infinity, width: 0, height: 0 },
        { width, height: 20 },
        NaN
      );
      assert(
        Object.values(result).every(
          (value) => typeof value === "string" || Number.isFinite(value)
        )
      );
      assert(result.left >= 0);
      assert(result.top >= 0);
    }
  });
});

describe("Detached action toolbar gap bridge", () => {
  it("covers only the left/right air gap with optional edge overlap", () => {
    assert.deepStrictEqual(
      bridgeRect(card, { left: 254, top: 200, width: 36, height: 66 }),
      { left: 290, top: 180, width: 10, height: 300 }
    );
    assert.deepStrictEqual(
      bridgeRect(card, { left: 730, top: 160, width: 36, height: 96 }, 0.5),
      { left: 719.5, top: 160, width: 11, height: 320 }
    );
  });

  it("tracks closing panel bounds without repositioning the toolbar or covering panel contents", () => {
    const toolbar = { left: 254, top: 268, width: 36, height: 96 };
    assert.deepStrictEqual(
      bridgeRect({ ...card, top: 400, height: 60 }, toolbar),
      { left: 290, top: 268, width: 10, height: 192 }
    );
    assert.strictEqual(bridgeRect(card, { ...toolbar, left: 400 }).width, 0);
  });
});
