import {
  getPinchGestureState,
  Message,
  openPopupFromGesture,
  setPinchGestureState,
} from "../utils/messages";
import { createPinchGesture } from "../utils/pinch-gesture";

interface IPinchWindow extends Window {
  __popupTabSwitcherPinchCleanup?: () => void;
  __popupTabSwitcherPinchReady?: Promise<boolean>;
}

const ZOOM_TARGETS = [
  "canvas",
  "video",
  "object",
  "embed",
  "iframe",
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='application']",
  "[role='slider']",
  "[data-popup-tab-switcher-pinch='ignore']",
].join(",");

if (window.top === window) initializePinchGesture();

function initializePinchGesture(): void {
  const pinchWindow = window as IPinchWindow;
  pinchWindow.__popupTabSwitcherPinchCleanup?.();
  const gesture = createPinchGesture();
  let enabled = false;
  let disposed = false;
  let physicalControl = false;
  let settingsRevision = 0;
  let resolveReady: (ready: boolean) => void = () => {};
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  pinchWindow.__popupTabSwitcherPinchCleanup = dispose;
  pinchWindow.__popupTabSwitcherPinchReady = ready;

  try {
    chrome.runtime.onMessage.addListener(onMessage);
    const revision = settingsRevision;
    // Local storage is restricted to trusted extension contexts.
    void chrome.runtime
      .sendMessage(getPinchGestureState())
      .then((value: unknown) => {
        if (!disposed && revision === settingsRevision) {
          if (typeof value !== "boolean") {
            dispose();
            return;
          }
          setEnabled(value);
          publishReady();
        }
      })
      .catch(() => {
        if (revision === settingsRevision) dispose();
      });
  } catch {
    dispose();
  }

  function setEnabled(value: boolean): void {
    if (disposed || value === enabled) return;
    enabled = value;
    reset();
    if (enabled) {
      window.addEventListener("wheel", onWheel, {
        capture: true,
        passive: false,
      });
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("keyup", onKey, true);
      window.addEventListener("blur", reset);
      document.addEventListener("visibilitychange", reset);
    } else {
      removeListeners();
    }
  }

  function onMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: () => void
  ): void {
    if (
      disposed ||
      sender.id !== chrome.runtime.id ||
      !message ||
      typeof message !== "object"
    )
      return;
    const update = message as Partial<ReturnType<typeof setPinchGestureState>>;
    if (
      update.type !== Message.SetPinchGestureState ||
      typeof update.enabled !== "boolean"
    )
      return;
    settingsRevision += 1;
    setEnabled(update.enabled);
    publishReady();
    sendResponse();
  }

  function publishReady(): void {
    resolveReady(enabled);
    pinchWindow.__popupTabSwitcherPinchReady = Promise.resolve(enabled);
  }

  function reset(): void {
    gesture.reset();
    physicalControl = false;
  }

  function onKey(event: KeyboardEvent): void {
    if (!event.isTrusted) return;
    physicalControl = event.ctrlKey;
    if (physicalControl || event.altKey || event.metaKey || event.shiftKey) {
      gesture.reset();
    }
  }

  function onWheel(event: WheelEvent): void {
    // Ordinary scrolling stays on this cheap path; no layout reads or DOM scans.
    if (!event.isTrusted) return;
    if (!event.ctrlKey) {
      gesture.reset();
      return;
    }
    if (!hasRuntime()) {
      dispose();
      return;
    }
    if (
      physicalControl ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      event.buttons !== 0 ||
      event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      !Number.isFinite(event.deltaY) ||
      document.hidden ||
      !document.hasFocus()
    ) {
      gesture.reset();
      return;
    }
    const needsEligibility = gesture.needsEligibility(
      event.timeStamp,
      event.cancelable
    );
    const scale = needsEligibility ? window.visualViewport?.scale : undefined;
    const result = gesture.sample({
      time: event.timeStamp,
      delta: event.deltaY,
      cancelable: event.cancelable,
      eligible:
        needsEligibility &&
        scale !== undefined &&
        Math.abs(scale - 1) <= 0.001 &&
        !isPopupOpen() &&
        !event.composedPath().some(isZoomTarget),
    });
    if (result === "ignore") return;

    // Later updates may be non-cancelable after a directionless begin. They
    // still identify an inward pinch at minimum scale, where native zoom stops.
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
    if (result !== "open") return;
    try {
      void chrome.runtime
        .sendMessage(
          openPopupFromGesture({ x: event.clientX, y: event.clientY })
        )
        .catch(disposeIfInvalidated);
    } catch (error) {
      disposeIfInvalidated(error);
    }
  }

  function isZoomTarget(target: EventTarget): boolean {
    return target instanceof Element && target.closest(ZOOM_TARGETS) !== null;
  }

  function isPopupOpen(): boolean {
    const overlay = document
      .getElementById("popup-tab-switcher")
      ?.shadowRoot?.querySelector<HTMLElement>(".overlay");
    return overlay?.style.pointerEvents === "auto";
  }

  function disposeIfInvalidated(error: unknown): void {
    if (
      !hasRuntime() ||
      (error instanceof Error && /context invalidated/i.test(error.message))
    ) {
      dispose();
    }
  }

  function hasRuntime(): boolean {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function removeListeners(): void {
    window.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    window.removeEventListener("blur", reset);
    document.removeEventListener("visibilitychange", reset);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    resolveReady(false);
    removeListeners();
    gesture.reset();
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // The old isolated world can survive an extension reload.
    }
    if (pinchWindow.__popupTabSwitcherPinchCleanup === dispose) {
      delete pinchWindow.__popupTabSwitcherPinchCleanup;
      delete pinchWindow.__popupTabSwitcherPinchReady;
    }
  }
}
