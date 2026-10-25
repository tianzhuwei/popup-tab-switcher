import assert from "assert";
import { createActionToolbar } from "./action-toolbar";

class FakeNode {}
class FakeElement extends FakeNode {
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeNode[] = [];
  left = 0;
  top = 0;
  offsetWidth = 0;
  offsetHeight = 0;

  get offsetLeft() {
    return this.style.left === undefined
      ? this.left
      : parseFloat(this.style.left);
  }
  get offsetTop() {
    return this.style.top === undefined ? this.top : parseFloat(this.style.top);
  }
  contains(target: FakeNode): boolean {
    return (
      target === this ||
      this.children.some(
        (child) =>
          child === target ||
          (child instanceof FakeElement && child.contains(target))
      )
    );
  }
  element(): HTMLElement {
    return this as unknown as HTMLElement;
  }
}

class FakeResizeObserver {
  observed = new Set<HTMLElement>();
  disconnected = false;
  constructor(readonly callback: () => void) {}
  observe(element: HTMLElement) {
    this.observed.add(element);
  }
  disconnect() {
    this.disconnected = true;
    this.observed.clear();
  }
  emit() {
    this.callback();
  }
}

describe("Detached action toolbar opening ownership", () => {
  const names = [
    "window",
    "Node",
    "ResizeObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "queueMicrotask",
  ];
  let descriptors: (PropertyDescriptor | undefined)[];
  let card: FakeElement;
  let toolbar: FakeElement;
  let bridge: FakeElement;
  let surfaces: Map<string, FakeElement>;
  let viewport: { width: number; height: number };
  let zoom: number;
  let open: boolean;
  let frames: Map<number, FrameRequestCallback>;
  let cancelledFrames: number[];
  let microtasks: (() => void)[];
  let observers: FakeResizeObserver[];
  let updates: number;
  let notifications: number;
  let actions: ReturnType<typeof createActionToolbar>;

  beforeEach(() => {
    descriptors = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    card = Object.assign(new FakeElement(), {
      left: 300,
      top: 180,
      offsetWidth: 420,
      offsetHeight: 300,
    });
    toolbar = Object.assign(new FakeElement(), {
      offsetWidth: 36,
      offsetHeight: 66,
    });
    bridge = new FakeElement();
    surfaces = new Map([
      [".card", card],
      [".popup-actions", toolbar],
      [".popup-actions__bridge", bridge],
    ]);
    viewport = { width: 1000, height: 700 };
    zoom = 1;
    open = true;
    updates = notifications = 0;
    frames = new Map();
    cancelledFrames = [];
    microtasks = [];
    observers = [];
    let frameId = 0;
    const values = [
      {
        get innerWidth() {
          return viewport.width;
        },
        get innerHeight() {
          return viewport.height;
        },
      },
      FakeNode,
      class extends FakeResizeObserver {
        constructor(callback: () => void) {
          super(callback);
          observers.push(this);
        }
      },
      (callback: FrameRequestCallback) => {
        frames.set(++frameId, callback);
        return frameId;
      },
      (id: number) => {
        cancelledFrames.push(id);
        frames.delete(id);
      },
      (callback: () => void) => microtasks.push(callback),
    ];
    names.forEach((name, index) =>
      Object.defineProperty(globalThis, name, {
        configurable: true,
        value: values[index],
      })
    );
    const root = {
      querySelector: (selector: string) => surfaces.get(selector),
      querySelectorAll: () => [...surfaces.values()],
    };
    actions = createActionToolbar({
      element: { shadowRoot: root } as unknown as HTMLElement,
      zoomFactor: () => zoom,
      isOpen: () => open,
      updatePosition: () => {
        updates++;
        actions.position(card.element());
      },
      onPositionChange: () => notifications++,
    });
  });

  afterEach(() => {
    actions.dispose();
    names.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  function flushMicrotasks() {
    for (const task of microtasks.splice(0)) task();
  }
  function flushFrames() {
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(0);
    }
  }

  it("copies the opening pointer and keeps placement through card motion and Undo growth", () => {
    const point = { x: 740, y: 260 };
    actions.reset(point);
    point.x = 280;
    point.y = 600;
    assert.strictEqual(toolbar.style.visibility, "hidden");
    actions.position(card.element());
    assert.strictEqual(toolbar.dataset.side, "right");
    assert.strictEqual(toolbar.style.left, "730px");
    assert.strictEqual(toolbar.style.top, "268px");
    card.style.left = "340px";
    card.style.top = "220px";
    card.offsetHeight = 60;
    toolbar.offsetHeight = 96;
    actions.position(card.element());
    assert.strictEqual(toolbar.style.left, "730px");
    assert.strictEqual(toolbar.style.top, "268px");
    assert.strictEqual(toolbar.dataset.side, "right");
    assert.strictEqual(toolbar.style.visibility, "visible");
    assert.strictEqual(bridge.style.visibility, "visible");
    actions.reset();
    actions.position(card.element());
    assert.strictEqual(toolbar.dataset.side, "left");
    assert.strictEqual(toolbar.style.left, "294px");
    assert.strictEqual(toolbar.style.top, "220px");
  });

  it("clamps resized viewports without switching the opening's chosen side", () => {
    actions.reset({ x: 740, y: 690 });
    actions.position(card.element());
    assert.strictEqual(toolbar.dataset.side, "right");
    assert.strictEqual(toolbar.style.top, "584px");
    viewport.width = 600;
    viewport.height = 250;
    card.offsetWidth = 514;
    actions.position(card.element());
    assert.strictEqual(toolbar.dataset.side, "right");
    assert.strictEqual(card.style.left, "20px");
    assert.strictEqual(toolbar.style.left, "544px");
    assert.strictEqual(toolbar.style.top, "134px");
    actions.reset({ x: 10, y: 200 });
    card.style.left = "20px";
    card.offsetWidth = 420;
    viewport.width = 1000;
    viewport.height = 700;
    actions.position(card.element());
    assert.strictEqual(toolbar.dataset.side, "right");
    viewport.width = 1200;
    actions.position(card.element());
    // The newly spacious preferred-left side does not move an existing opening.
    assert.strictEqual(toolbar.dataset.side, "right");
  });

  it("contains all three surfaces and descendants, excluding outside/non-node targets", () => {
    const button = new FakeElement();
    const icon = new FakeElement();
    button.children.push(icon);
    toolbar.children.push(button);
    for (const target of [card, toolbar, bridge, button, icon])
      assert.strictEqual(
        actions.contains(target as unknown as EventTarget),
        true
      );
    assert.strictEqual(
      actions.contains(new FakeElement() as unknown as EventTarget),
      false
    );
    assert.strictEqual(actions.contains(null), false);
    assert.strictEqual(actions.contains({} as EventTarget), false);
    surfaces.clear();
    assert.strictEqual(
      actions.contains(button as unknown as EventTarget),
      false
    );
  });

  it("coalesces observer changes, updates once, and releases observers and queued work", () => {
    const cleanup = actions.observe(toolbar.element());
    assert(observers[0].observed.has(toolbar.element()));
    assert(!observers[0].observed.has(card.element()));
    observers[0].emit();
    observers[0].emit();
    flushMicrotasks();
    assert(observers[0].observed.has(card.element()));
    assert.strictEqual(frames.size, 1);
    flushFrames();
    assert.strictEqual(updates, 1);
    observers[0].emit();
    assert.strictEqual(frames.size, 1);
    cleanup();
    assert.strictEqual(frames.size, 0);
    assert.strictEqual(cancelledFrames.length, 1);
    assert(observers[0].disconnected);
    actions.dispose();
    observers[0].emit();
    flushMicrotasks();
    flushFrames();
    assert.strictEqual(updates, 1);
  });

  it("ignores late mounting microtasks after replacement/disposal and pauses scheduling while closed", () => {
    actions.observe(toolbar.element());
    const cleanup = actions.observe(toolbar.element());
    assert(observers[0].disconnected);
    open = false;
    flushMicrotasks();
    assert.strictEqual(frames.size, 0);
    assert(!observers[0].observed.has(card.element()));
    assert(observers[1].observed.has(card.element()));
    open = true;
    observers[1].emit();
    actions.dispose();
    cleanup();
    flushFrames();
    assert.strictEqual(updates, 0);
    assert(observers[1].disconnected);

    // A separate mount is disposed before its sibling-card microtask runs.
    const late = createActionToolbar({
      element: {
        shadowRoot: { querySelector: () => card.element() },
      } as unknown as HTMLElement,
      zoomFactor: () => 1,
      isOpen: () => true,
      updatePosition: () => {
        updates++;
      },
      onPositionChange: () => {},
    });
    late.observe(toolbar.element());
    late.dispose();
    flushMicrotasks();
    assert.strictEqual(frames.size, 0);
    assert(observers[2].disconnected);
    assert(!observers[2].observed.has(card.element()));
  });

  it("notifies preview layout only for changed geometric inputs", () => {
    actions.position(card.element());
    assert.strictEqual(notifications, 1);
    actions.position(card.element());
    assert.strictEqual(notifications, 1);
    toolbar.offsetHeight = 96;
    actions.position(card.element());
    // Undo growth changes preview exclusion bounds without moving the rail.
    assert.strictEqual(notifications, 2);
    card.offsetHeight = 200;
    actions.position(card.element());
    assert.strictEqual(notifications, 3);
    card.style.top = "210px";
    actions.position(card.element());
    assert.strictEqual(notifications, 4);
    actions.position(card.element());
    assert.strictEqual(notifications, 4);
    zoom = 2;
    toolbar.offsetWidth = 18;
    toolbar.offsetHeight = 48;
    actions.position(card.element());
    assert.strictEqual(notifications, 5);
  });
});
