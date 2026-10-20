import { openPopupFromGesture } from "../utils/messages";
import { createPinchGesture } from "../utils/pinch-gesture";

interface IPinchWindow extends Window {
  __popupTabSwitcherPinchCleanup?: () => void;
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
  pinchWindow.__popupTabSwitcherPinchCleanup = dispose;

  chrome.storage.onChanged.addListener(onStorageChanged);
  const revision = settingsRevision;
  void chrome.storage.local.get("settings").then(({ settings }) => {
    if (!disposed && revision === settingsRevision) {
      setEnabled(settings?.isPinchGestureEnabled === true);
    }
  }, dispose);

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

  function onStorageChanged(
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string
  ): void {
    if (area !== "local" || !changes.settings) return;
    settingsRevision += 1;
    setEnabled(changes.settings.newValue?.isPinchGestureEnabled === true);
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
    // Chrome can expose pinch-end as a non-cancelable, zero-delta wheel.
    // When present, it separates consecutive gestures without waiting for a gap.
    if (event.deltaY === 0 && !event.cancelable) {
      if (gesture.reset()) event.stopImmediatePropagation();
      return;
    }
    const starting = gesture.isStarting(event.timeStamp);
    if (starting && event.deltaY === 0) return;
    const scale = starting ? window.visualViewport?.scale : undefined;
    const result = gesture.sample({
      time: event.timeStamp,
      delta: event.deltaY,
      cancelable: event.cancelable,
      eligible:
        starting &&
        scale !== undefined &&
        Math.abs(scale - 1) <= 0.001 &&
        !isPopupOpen() &&
        !event.composedPath().some(isZoomTarget),
    });
    if (result === "ignore") return;

    // Cancel the very first eligible sample, before Chrome commits to native zoom.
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
    removeListeners();
    gesture.reset();
    try {
      chrome.storage.onChanged.removeListener(onStorageChanged);
    } catch {
      // The old isolated world can survive an extension reload.
    }
    if (pinchWindow.__popupTabSwitcherPinchCleanup === dispose) {
      delete pinchWindow.__popupTabSwitcherPinchCleanup;
    }
  }
}
