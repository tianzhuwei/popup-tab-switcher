import assert from "assert";
import { createSelectionInteraction } from "./selection-interaction";

const pointerMove = { isTrusted: true, type: "mousemove" };

describe("Keyboard and pointer selection ownership", () => {
  it("preserves the initial keyboard selection when a pointer leaves", () => {
    const selection = createSelectionInteraction();
    assert.strictEqual(selection.mode(), "tabs");
    assert.strictEqual(selection.isPointerSelection(), false);
    assert.strictEqual(selection.clearPointer(), false);
    assert.strictEqual(selection.mode(), "tabs");
  });

  it("clears the last hover target on exit and keeps it unconfirmable until another selection", () => {
    const selection = createSelectionInteraction();
    selection.pointer(pointerMove);
    assert.strictEqual(selection.isPointerSelection(), true);
    assert.strictEqual(selection.clearPointer(), true);
    assert.strictEqual(selection.mode(), "none");
    assert.strictEqual(selection.clearPointer(), false);
    selection.pointer(pointerMove);
    assert.strictEqual(selection.mode(), "tabs");
  });

  it("restores keyboard selection after leaving and does not clear it on another exit", () => {
    const selection = createSelectionInteraction();
    selection.pointer(pointerMove);
    selection.clearPointer();
    selection.keyboard();
    assert.strictEqual(selection.mode(), "tabs");
    assert.strictEqual(selection.isPointerSelection(), false);
    assert.strictEqual(selection.clearPointer(), false);
  });

  it("lets actual keyboard navigation take ownership while the pointer is still over a row", () => {
    const selection = createSelectionInteraction();
    selection.pointer(pointerMove);
    selection.keyboard();
    assert.strictEqual(selection.clearPointer(), false);
    assert.strictEqual(selection.mode(), "tabs");
  });

  it("does not restore a cleared hover from synthetic movement or layout-driven mouseenter", () => {
    const selection = createSelectionInteraction();
    selection.pointer(pointerMove);
    selection.clearPointer();
    assert.strictEqual(
      selection.pointer({ ...pointerMove, isTrusted: false }),
      false
    );
    assert.strictEqual(
      selection.pointer({ ...pointerMove, type: "mouseenter" }),
      false
    );
    assert.strictEqual(selection.mode(), "none");
    assert.strictEqual(selection.pointer(pointerMove), true);
    assert.strictEqual(selection.mode(), "tabs");
  });

  it("keeps sidebar and continuous-close modes distinct from deselected hover", () => {
    const selection = createSelectionInteraction();
    selection.pointer(pointerMove);
    selection.actions();
    assert.strictEqual(selection.clearPointer(), false);
    assert.strictEqual(selection.mode(), "actions");
    selection.closing();
    assert.strictEqual(selection.clearPointer(), false);
    assert.strictEqual(selection.mode(), "closing");
    selection.pointer(pointerMove);
    assert.strictEqual(selection.mode(), "tabs");
  });
});
