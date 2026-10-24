import assert from "assert";
import { createHoldListener } from "./hold";

type Listener = EventListenerOrEventListenerObject;
class Surface {
  listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string, changes: object = {}) {
    let consumed = false;
    const event = {
      target: this,
      isTrusted: true,
      isPrimary: true,
      pointerType: "mouse",
      pointerId: 1,
      button: 0,
      buttons: 1,
      detail: 1,
      clientX: 20,
      clientY: 30,
      cancelable: true,
      composedPath: () => [],
      preventDefault() {
        consumed = true;
      },
      stopImmediatePropagation() {
        consumed = true;
      },
      ...changes,
    } as unknown as Event;
    for (const listener of this.listeners.get(type) || []) {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
    return consumed;
  }
  count() {
    return [...this.listeners.values()].reduce(
      (total, set) => total + set.size,
      0
    );
  }
}
class FakeElement {
  isConnected = true;
  interactive = false;
  parent?: FakeElement;
  tabIndex = -1;
  hasTabIndex = false;
  hasAttribute(name: string) {
    return name === "tabindex" && this.hasTabIndex;
  }
  get parentElement() {
    return this.parent;
  }
  matches() {
    return this.interactive;
  }
  contains(child: FakeElement): boolean {
    return (
      child === this || Boolean(child.parent && this.contains(child.parent))
    );
  }
}
class FakeFrame extends FakeElement {}

describe("Page click-and-hold listener", () => {
  const names = [
    "window",
    "document",
    "performance",
    "Element",
    "HTMLIFrameElement",
    "HTMLEmbedElement",
    "HTMLObjectElement",
  ];
  let descriptors: (PropertyDescriptor | undefined)[];
  let windowSurface: Surface;
  let documentSurface: Surface;
  let origin: FakeElement;
  let hit: FakeElement;
  let focused: boolean;
  let hidden: boolean;
  let selection: boolean;
  let popupOpen: boolean;
  let now: number;
  let nextId: number;
  let timers: Map<number, { at: number; callback: () => void }>;
  let opens: number;
  let cancellations: number;
  let listener: ReturnType<typeof createHoldListener>;

  beforeEach(() => {
    descriptors = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    windowSurface = new Surface();
    documentSurface = new Surface();
    origin = hit = new FakeElement();
    focused = true;
    hidden = selection = popupOpen = false;
    now = nextId = opens = cancellations = 0;
    timers = new Map();
    Object.assign(windowSurface, {
      setTimeout(callback: () => void, delay: number) {
        const id = ++nextId;
        timers.set(id, { at: now + delay, callback });
        return id;
      },
      clearTimeout: (id: number) => timers.delete(id),
      getSelection: () => ({ isCollapsed: !selection }),
    });
    Object.defineProperties(documentSurface, {
      hidden: { get: () => hidden },
      hasFocus: { value: () => focused },
      elementFromPoint: { value: () => hit },
    });
    const values = [
      windowSurface,
      documentSurface,
      { now: () => now },
      FakeElement,
      FakeFrame,
      FakeFrame,
      FakeFrame,
    ];
    names.forEach((name, index) =>
      Object.defineProperty(globalThis, name, {
        configurable: true,
        value: values[index],
      })
    );
    listener = createHoldListener({
      isPopupOpen: () => popupOpen,
      open: () => {
        opens++;
        return {
          cancel: () => cancellations++,
          done: new Promise<boolean>(() => {}),
        };
      },
    });
  });

  afterEach(() => {
    listener.dispose();
    names.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  function down(changes: object = {}) {
    return windowSurface.dispatch("pointerdown", {
      composedPath: () => [origin],
      ...changes,
    });
  }
  function advance(duration = 650) {
    now += duration;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
  }

  it("has no active listeners while disabled and releases all resources on disposal", () => {
    listener.configure(false, 650);
    assert.strictEqual(windowSurface.count(), 0);
    assert.strictEqual(documentSurface.count(), 0);
    listener.configure(true, 650);
    const count = windowSurface.count();
    listener.configure(true, 700);
    assert.strictEqual(windowSurface.count(), count);
    assert.strictEqual(down(), false);
    listener.configure(false, 700);
    assert.strictEqual(windowSurface.count(), 0);
    assert.strictEqual(documentSurface.count(), 0);
    assert.strictEqual(timers.size, 0);
    listener.configure(true, 650);
    down();
    listener.dispose();
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(windowSurface.count(), 0);
  });

  it("permits normal content, swallows only the deliberate hold's release, and does not close the popup", () => {
    listener.configure(true, 650);
    assert.strictEqual(down(), false);
    advance();
    assert.strictEqual(opens, 1);
    assert.strictEqual(
      windowSurface.dispatch("pointerup", { buttons: 0 }),
      true
    );
    assert.strictEqual(windowSurface.dispatch("click", { buttons: 0 }), true);
    assert.strictEqual(cancellations, 0);
    assert.strictEqual(windowSurface.dispatch("click", { buttons: 0 }), false);
  });

  it("rejects interactive ancestors, selection, hidden/unfocused pages and existing popups", () => {
    listener.configure(true, 650);
    const interactive = new FakeElement();
    interactive.interactive = true;
    down({ composedPath: () => [origin, interactive] });
    advance();
    assert.strictEqual(opens, 0);
    for (const state of ["selection", "hidden", "focus", "popup"]) {
      selection = state === "selection";
      hidden = state === "hidden";
      focused = state !== "focus";
      popupOpen = state === "popup";
      down();
      advance();
      assert.strictEqual(opens, 0);
    }
  });

  it("rechecks relocated/removed targets and rejects a newly interactive hit target", () => {
    listener.configure(true, 650);
    down();
    origin.isConnected = false;
    advance();
    assert.strictEqual(opens, 0);
    origin.isConnected = true;
    down();
    hit = new FakeElement();
    advance();
    assert.strictEqual(opens, 0);
    hit = origin;
    down();
    origin.interactive = true;
    advance();
    assert.strictEqual(opens, 0);
  });

  it("cancels on movement, wheel/scroll, dragging, keyboard, page loss and pointer cancellation", () => {
    listener.configure(true, 650);
    for (const type of [
      "wheel",
      "scroll",
      "dragstart",
      "keydown",
      "blur",
      "pagehide",
      "pointercancel",
      "lostpointercapture",
      "contextmenu",
    ]) {
      down();
      if (type === "blur") focused = false;
      assert.strictEqual(windowSurface.dispatch(type), false);
      advance();
      assert.strictEqual(opens, 0, type);
      focused = true;
    }
    down();
    windowSurface.dispatch("pointermove", { clientX: 29 });
    advance();
    assert.strictEqual(opens, 0);
    down();
    windowSurface.dispatch("pointerout", { relatedTarget: new FakeFrame() });
    advance();
    assert.strictEqual(opens, 0);
    down();
    selection = true;
    documentSurface.dispatch("selectionchange");
    advance();
    assert.strictEqual(opens, 0);
    selection = false;
    down();
    hidden = true;
    documentSurface.dispatch("visibilitychange");
    advance();
    assert.strictEqual(opens, 0);
  });

  it("ignores element blur and keeps a shown opening/release guard through its own focus cleanup", () => {
    listener.configure(true, 650);
    down();
    windowSurface.dispatch("blur", { target: origin });
    advance();
    assert.strictEqual(opens, 1);
    popupOpen = true;
    windowSurface.dispatch("blur", { target: origin });
    windowSurface.dispatch("scroll");
    selection = true;
    documentSurface.dispatch("selectionchange");
    advance(2000);
    assert.strictEqual(cancellations, 0);
    assert.strictEqual(listener.isSuppressingRelease(), true);
    assert.strictEqual(
      windowSurface.dispatch("pointerup", { buttons: 0 }),
      true
    );
    assert.strictEqual(windowSurface.dispatch("click", { buttons: 0 }), true);
  });

  it("allows negative-tabindex layout ancestors but excludes actual focusable targets", () => {
    listener.configure(true, 650);
    const layout = new FakeElement();
    layout.hasTabIndex = true;
    layout.tabIndex = -1;
    origin.parent = layout;
    down({ composedPath: () => [origin, layout] });
    advance();
    assert.strictEqual(opens, 1);
    listener.reset();
    layout.tabIndex = 0;
    down({ composedPath: () => [origin, layout] });
    advance();
    assert.strictEqual(opens, 1);
  });

  it("revokes a pending open on reset or disabling without leaking a late release into the popup", () => {
    listener.configure(true, 650);
    down();
    advance();
    listener.reset();
    assert.strictEqual(cancellations, 1);
    assert.strictEqual(
      windowSurface.dispatch("pointerup", { buttons: 0 }),
      true
    );
    assert.strictEqual(windowSurface.dispatch("click", { buttons: 0 }), true);
    down();
    advance();
    listener.configure(false, 650);
    assert.strictEqual(cancellations, 2);
    assert.strictEqual(windowSurface.count(), 0);
    assert.strictEqual(timers.size, 0);
  });
});
