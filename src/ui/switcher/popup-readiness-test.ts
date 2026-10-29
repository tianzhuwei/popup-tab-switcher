import assert from "assert";
import { isPopupMounted } from "./popup-readiness";

describe("Popup mounted acknowledgement", () => {
  let measurements: number;
  let visibility: string;
  let card: {
    isConnected: boolean;
    getBoundingClientRect: () => unknown;
    ownerDocument: unknown;
  };
  let element: HTMLElement;

  beforeEach(() => {
    measurements = 0;
    visibility = "visible";
    card = {
      isConnected: true,
      ownerDocument: {
        defaultView: { getComputedStyle: () => ({ visibility }) },
      },
      getBoundingClientRect: () => {
        measurements++;
        return { width: 400, height: 300 };
      },
    };
    element = {
      isConnected: true,
      style: { display: "block" },
      shadowRoot: { querySelector: () => card },
    } as unknown as HTMLElement;
  });

  it("acknowledges a connected card with actual layout", () => {
    assert.strictEqual(isPopupMounted(element, true), true);
    assert.strictEqual(measurements, 1);
  });

  it("rejects hidden and disconnected hosts before any layout measurement", () => {
    assert.strictEqual(isPopupMounted(element, false), false);
    element.style.display = "none";
    assert.strictEqual(isPopupMounted(element, true), false);
    element.style.display = "block";
    Object.assign(element, { isConnected: false });
    assert.strictEqual(isPopupMounted(element, true), false);
    assert.strictEqual(measurements, 0);
  });

  it("rejects missing and disconnected cards, even if the host is connected", () => {
    card.isConnected = false;
    assert.strictEqual(isPopupMounted(element, true), false);
    Object.assign(element, { shadowRoot: { querySelector: () => null } });
    assert.strictEqual(isPopupMounted(element, true), false);
    assert.strictEqual(measurements, 0);
  });

  it("rejects stylesheet-hidden cards without mistaking entrance opacity for failure", () => {
    for (visibility of ["hidden", "collapse"])
      assert.strictEqual(isPopupMounted(element, true), false);
    assert.strictEqual(measurements, 0);
    visibility = "visible";
    assert.strictEqual(isPopupMounted(element, true), true);
  });

  it("rejects a card suppressed by page layout without treating animation opacity as failure", () => {
    for (const rect of [
      { width: 0, height: 300 },
      { width: 400, height: 0 },
    ]) {
      card.getBoundingClientRect = () => rect;
      assert.strictEqual(isPopupMounted(element, true), false);
    }
    card.getBoundingClientRect = () => ({ width: 380, height: 285 });
    assert.strictEqual(isPopupMounted(element, true), true);
  });
});
