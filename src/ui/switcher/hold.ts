import type { IPopupPoint } from "../../modules/switcher/contracts";
import {
  createHoldGesture,
  IHoldOpen,
  IHoldPointer,
} from "../../modules/switcher/hold-gesture";

const INTERACTIVE_TARGETS = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "summary",
  "audio",
  "video",
  "canvas",
  "iframe",
  "object",
  "embed",
  "[draggable='true']",
  "[contenteditable]:not([contenteditable='false'])",
  ...[
    "application",
    "button",
    "checkbox",
    "combobox",
    "grid",
    "gridcell",
    "link",
    "listbox",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "radio",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "textbox",
    "tree",
    "treeitem",
  ].map((role) => `[role='${role}']`),
  "[data-popup-tab-switcher-hold='ignore']",
  "[id='popup-tab-switcher']",
].join(",");

export interface IHoldListenerDependencies {
  isPopupOpen: () => boolean;
  open: (point: IPopupPoint) => IHoldOpen;
}

/** Page-local click-and-hold; it does not inspect raw trackpad pressure. */
export function createHoldListener(dependencies: IHoldListenerDependencies) {
  const gesture = createHoldGesture({
    now: () => performance.now(),
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    clear: (timer) => window.clearTimeout(timer as number),
    open: dependencies.open,
  });
  let listening = false;
  let disposed = false;

  function isInteractive(target: Element) {
    return (
      target.matches(INTERACTIVE_TARGETS) ||
      (target.hasAttribute("tabindex") && (target as HTMLElement).tabIndex >= 0)
    );
  }

  function reset() {
    // The popup itself focuses/scrolls content before the opening reply settles.
    gesture.reset(!dependencies.isPopupOpen());
  }

  function hasSelection() {
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed);
  }

  function eligible(path: EventTarget[], origin: Element, point: IPopupPoint) {
    if (
      !origin.isConnected ||
      document.hidden ||
      !document.hasFocus() ||
      dependencies.isPopupOpen() ||
      hasSelection() ||
      path.some((target) => target instanceof Element && isInteractive(target))
    )
      return false;
    let hit = document.elementFromPoint(point.x, point.y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || (hit !== origin && !origin.contains(hit))) return false;
    for (
      let ancestor: Element | null = hit;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      if (isInteractive(ancestor)) return false;
    }
    return true;
  }

  function sample(event: MouseEvent): IHoldPointer {
    const pointer = event as PointerEvent;
    return {
      pointerId:
        typeof pointer.pointerId === "number" ? pointer.pointerId : undefined,
      trusted: event.isTrusted,
      primary: pointer.isPrimary === true,
      mouse: pointer.pointerType === "mouse",
      button: event.button,
      buttons: event.buttons,
      modified:
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey,
      detail: event.detail,
      x: event.clientX,
      y: event.clientY,
    };
  }

  function consume(event: Event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onDown(event: PointerEvent) {
    const path = event.composedPath();
    const origin = path.find(
      (target): target is Element => target instanceof Element
    );
    const point = { x: event.clientX, y: event.clientY };
    gesture.down(sample(event), () =>
      Boolean(origin && eligible(path, origin, point))
    );
  }

  function onMove(event: PointerEvent) {
    if (gesture.move(sample(event))) consume(event);
  }

  function onUp(event: PointerEvent) {
    if (gesture.up(sample(event))) consume(event);
  }

  function onClick(event: MouseEvent) {
    if (gesture.click(sample(event))) consume(event);
  }

  function onSelectionChange() {
    if (hasSelection()) reset();
  }

  function onInterrupt(event: Event) {
    if (event.isTrusted) reset();
  }

  function onDrag(event: DragEvent) {
    if (!event.isTrusted) return;
    if (gesture.isSuppressingRelease()) consume(event);
    reset();
  }

  function onOut(event: PointerEvent) {
    if (!event.isTrusted) return;
    const next = event.relatedTarget;
    if (
      !next ||
      next instanceof HTMLIFrameElement ||
      next instanceof HTMLEmbedElement ||
      next instanceof HTMLObjectElement
    )
      reset();
  }

  function onWindowBlur(event: Event) {
    if (event.isTrusted && event.target === window && !document.hasFocus())
      reset();
  }

  function onVisibilityChange() {
    if (document.hidden) reset();
  }

  const listeners: [string, EventListener][] = [
    ["pointerdown", onDown as EventListener],
    ["pointermove", onMove as EventListener],
    ["pointerup", onUp as EventListener],
    ["click", onClick as EventListener],
    ["pointercancel", onInterrupt],
    ["lostpointercapture", onInterrupt],
    ["pointerout", onOut as EventListener],
    ["wheel", onInterrupt],
    ["scroll", onInterrupt],
    ["keydown", onInterrupt],
    ["blur", onWindowBlur],
    ["pagehide", onInterrupt],
    ["contextmenu", onInterrupt],
    ["dragstart", onDrag as EventListener],
  ];

  function removeListeners() {
    for (const [type, listener] of listeners)
      window.removeEventListener(type, listener, true);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    listening = false;
  }

  return {
    configure(enabled: boolean, delay: number) {
      if (disposed) return;
      gesture.configure(enabled, delay);
      if (enabled && !listening) {
        for (const [type, listener] of listeners)
          window.addEventListener(type, listener, {
            capture: true,
            passive: false,
          });
        document.addEventListener("selectionchange", onSelectionChange);
        document.addEventListener("visibilitychange", onVisibilityChange);
        listening = true;
      } else if (!enabled && listening) removeListeners();
    },
    reset,
    isSuppressingRelease: gesture.isSuppressingRelease,
    dispose() {
      if (disposed) return;
      disposed = true;
      removeListeners();
      gesture.dispose();
    },
  };
}
