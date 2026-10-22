import {
  getPinchGestureState,
  Message,
  openPopupFromGesture,
  sendMessageAndGetResponse,
  setPinchGestureState,
} from "../platform/messaging/messages-legacy"
import {
  createPinchGesture,
  IPinchWindow,
} from "../modules/switcher/pinch-gesture"
import uuid from "../platform/uuid"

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
  let stateRequest: Promise<void> | undefined;
  let needsStateRefresh = false;
  let retryTimeout: number | undefined;
  let resolveReady: (ready: boolean) => void = () => {};
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  pinchWindow.__popupTabSwitcherPinchCleanup = dispose;
  pinchWindow.__popupTabSwitcherPinchReady = ready;
  pinchWindow.__popupTabSwitcherPinchClosing = (time) =>
    enabled && !disposed && gesture.isClosing(time);

  try {
    chrome.runtime.onMessage.addListener(onMessage);
    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    syncState();
  } catch {
    dispose();
  }

  function syncState(): void {
    if (disposed || stateRequest) return;
    clearRetryTimeout();
    needsStateRefresh = false;
    readState(settingsRevision, true);
  }

  function readState(revision: number, canRetry: boolean): void {
    if (disposed || stateRequest || revision !== settingsRevision) return;
    const request = (async () => {
      try {
        // Local storage is restricted to trusted extension contexts.
        const value: unknown = await sendMessageAndGetResponse(
          getPinchGestureState(),
          1500
        );
        if (disposed || revision !== settingsRevision) return;
        if (typeof value !== "boolean") {
          throw new Error("Pinch gesture state is unavailable");
        }
        setEnabled(value);
        publishReady();
      } catch (error) {
        if (disposed || revision !== settingsRevision) return;
        if (isInvalidated(error)) {
          dispose();
        } else if (canRetry) {
          retryTimeout = window.setTimeout(() => {
            retryTimeout = undefined;
            readState(revision, false);
          }, 250);
        } else {
          // A later activation or restored page can recover without reinjection.
          publishReady();
        }
      }
    })();
    stateRequest = request;
    void request.finally(() => {
      if (stateRequest === request) {
        stateRequest = undefined;
        if (needsStateRefresh) syncState();
      }
    });
  }

  function clearRetryTimeout(): void {
    if (retryTimeout !== undefined) {
      window.clearTimeout(retryTimeout);
      retryTimeout = undefined;
    }
  }

  function onResume(): void {
    reset();
    delete pinchWindow.__popupTabSwitcherPinchRequest;
    if (document.hidden || disposed) return;
    // A response queued before BFCache/focus restoration may describe old settings.
    settingsRevision += 1;
    needsStateRefresh = true;
    syncState();
  }

  function onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) onResume();
  }

  function onVisibilityChange(): void {
    if (document.hidden) onBlur();
    else onResume();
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
      window.addEventListener("blur", onBlur);
    } else {
      delete pinchWindow.__popupTabSwitcherPinchRequest;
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
      !hasRuntime() ||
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
    needsStateRefresh = false;
    clearRetryTimeout();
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

  function onBlur(): void {
    reset();
    delete pinchWindow.__popupTabSwitcherPinchRequest;
  }

  function onKey(event: KeyboardEvent): void {
    if (!event.isTrusted) return;
    physicalControl = event.ctrlKey;
    if (
      physicalControl ||
      ((event.altKey || event.metaKey || event.shiftKey) &&
        !gesture.isConsumingPopupGesture())
    ) {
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
      event.buttons !== 0 ||
      event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      !Number.isFinite(event.deltaY) ||
      document.hidden ||
      !document.hasFocus()
    ) {
      gesture.reset();
      return;
    }
    const popup = pinchWindow.__popupTabSwitcherPinchPopup;
    const popupOpen = popup?.isOpen() === true;
    const hasModifiers = event.altKey || event.metaKey || event.shiftKey;
    if (hasModifiers && !popupOpen && !gesture.isConsumingPopupGesture()) {
      gesture.reset();
      return;
    }
    const needsEligibility = gesture.needsEligibility(
      event.timeStamp,
      event.cancelable
    );
    const scale =
      needsEligibility && !popupOpen ? window.visualViewport?.scale : undefined;
    const result = gesture.sample({
      time: event.timeStamp,
      delta: event.deltaY,
      cancelable: event.cancelable,
      popupOpen,
      eligible:
        needsEligibility &&
        !hasModifiers &&
        scale !== undefined &&
        Math.abs(scale - 1) <= 0.001 &&
        !popupOpen &&
        !event.composedPath().some(isZoomTarget),
    });
    if (result === "ignore") return;

    // A popup gesture keeps consuming after cancellation so its tail cannot zoom.
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
    if (result === "close") {
      delete pinchWindow.__popupTabSwitcherPinchRequest;
      popup?.cancel();
      return;
    }
    if (result !== "open") return;
    const requestId = uuid();
    pinchWindow.__popupTabSwitcherPinchRequest = requestId;
    void sendMessageAndGetResponse(
      openPopupFromGesture({ x: event.clientX, y: event.clientY }, requestId),
      10000
    )
      .catch((error) => {
        if (isInvalidated(error)) dispose();
      })
      .finally(() => {
        if (pinchWindow.__popupTabSwitcherPinchRequest === requestId)
          delete pinchWindow.__popupTabSwitcherPinchRequest;
      });
  }

  function isZoomTarget(target: EventTarget): boolean {
    return target instanceof Element && target.matches(ZOOM_TARGETS);
  }

  function isInvalidated(error: unknown): boolean {
    return (
      !hasRuntime() ||
      (error instanceof Error && /context invalidated/i.test(error.message))
    );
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
    window.removeEventListener("blur", onBlur);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    needsStateRefresh = false;
    resolveReady(false);
    clearRetryTimeout();
    removeListeners();
    window.removeEventListener("focus", onResume);
    window.removeEventListener("pageshow", onPageShow);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    gesture.reset();
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // The old isolated world can survive an extension reload.
    }
    if (pinchWindow.__popupTabSwitcherPinchCleanup === dispose) {
      delete pinchWindow.__popupTabSwitcherPinchCleanup;
      delete pinchWindow.__popupTabSwitcherPinchReady;
      delete pinchWindow.__popupTabSwitcherPinchRequest;
      delete pinchWindow.__popupTabSwitcherPinchClosing;
    }
  }
}
