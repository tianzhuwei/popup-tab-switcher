import type { IPinchWindow } from "./pinch-bridge";
import { getPageGestureSettings, openPopupFromGesture } from "../api/switcher";
import {
  SwitcherMessage as Message,
  setPageGestureSettings,
} from "../../modules/switcher/contracts";
import { createPinchGesture } from "../../modules/switcher/pinch-gesture";
import uuid from "../../platform/uuid";
import { showPageNotice } from "../../platform/chrome/page-notice";
import { popupOpeningFailureText } from "../../modules/switcher/contracts";
import {
  initializeRuntimeDebug,
  recordRuntimeDebug,
  recordRuntimeError,
} from "../../platform/logging/runtime-debug";
import type {
  IPageGestureSettings,
  IPopupPoint,
  PopupGesture,
} from "../../modules/switcher/contracts";
import {
  anyPageGestureEnabled,
  pageGestureSettings,
} from "../../modules/switcher/gesture-settings";
import { createHoldListener } from "./hold";
import { subscribeContextMenuDismissal } from "./context-menu-dismissal";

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

export function initializePinchGesture(): void {
  const disposeDebug = initializeRuntimeDebug("gesture");
  const pinchWindow = window as IPinchWindow;
  pinchWindow.__popupTabSwitcherPinchCleanup?.();
  const gesture = createPinchGesture();
  const hold = createHoldListener({
    isPopupOpen: () =>
      pinchWindow.__popupTabSwitcherPinchPopup?.isOpen() === true,
    open: (point) => openGesture(point, "hold"),
  });
  let disposeContextMenu: (() => void) | undefined;
  let enabled = false;
  let settings = pageGestureSettings();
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
  pinchWindow.__popupTabSwitcherGestureVersion =
    chrome.runtime.getManifest().version;
  pinchWindow.__popupTabSwitcherHoldRelease = hold.isSuppressingRelease;
  pinchWindow.__popupTabSwitcherPinchReady = ready;
  pinchWindow.__popupTabSwitcherPinchClosing = (time) =>
    settings.isPinchGestureEnabled && !disposed && gesture.isClosing(time);

  try {
    chrome.runtime.onMessage.addListener(onMessage);
    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    syncState();
  } catch (error) {
    recordRuntimeError("handler_failed", error, { reason: "failed" });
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
        const value: unknown = await getPageGestureSettings();
        if (disposed || revision !== settingsRevision) return;
        if (!isGestureSettings(value)) {
          throw new Error("Page gesture settings are unavailable");
        }
        setGestureSettings(value);
        recordRuntimeDebug("gesture_settings", {
          reason: enabled ? "enabled" : "disabled",
        });
        publishReady();
      } catch (error) {
        if (disposed || revision !== settingsRevision) return;
        recordRuntimeError("handler_failed", error, { reason: "settings" });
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

  function onResume(event?: Event): void {
    recordRuntimeDebug(
      event?.type === "focus" ? "window_focus" : "visibility_changed",
      {
        hasFocus: document.hasFocus(),
        isHidden: document.hidden,
        gesturePending: Boolean(pinchWindow.__popupTabSwitcherPinchRequest),
      }
    );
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

  function setGestureSettings(value: IPageGestureSettings): void {
    if (disposed) return;
    const next = pageGestureSettings(value);
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    reset();
    settings = next;
    hold.configure(settings.isHoldGestureEnabled, settings.holdGestureDelay);
    const active = anyPageGestureEnabled(settings);
    if (active === enabled) return;
    enabled = active;
    if (enabled) {
      // A gesture request may still be loading its first popup host.
      disposeContextMenu = subscribeContextMenuDismissal({
        shouldDismiss: () =>
          Boolean(pinchWindow.__popupTabSwitcherPinchRequest),
        dismiss: () => {
          gesture.reset();
          hold.reset();
          delete pinchWindow.__popupTabSwitcherPinchRequest;
        },
      });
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
    const update = message as Partial<
      ReturnType<typeof setPageGestureSettings>
    >;
    if (
      update.type !== Message.SetPageGestureSettings ||
      !isGestureSettings(update.settings)
    )
      return;
    settingsRevision += 1;
    needsStateRefresh = false;
    clearRetryTimeout();
    setGestureSettings(update.settings);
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
    hold.reset();
  }

  function onBlur(): void {
    recordRuntimeDebug("window_blur", {
      hasFocus: document.hasFocus(),
      isHidden: document.hidden,
      gesturePending: Boolean(pinchWindow.__popupTabSwitcherPinchRequest),
    });
    reset();
    delete pinchWindow.__popupTabSwitcherPinchRequest;
  }

  function onKey(event: KeyboardEvent): void {
    if (!event.isTrusted) return;
    if (event.type === "keydown" && event.key === "Escape")
      delete pinchWindow.__popupTabSwitcherPinchRequest;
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
    if (!settings.isPinchGestureEnabled) return;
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
    void openGesture({ x: event.clientX, y: event.clientY }, "pinch").done;
  }

  function openGesture(point: IPopupPoint, kind: PopupGesture) {
    if (disposed || pinchWindow.__popupTabSwitcherPinchRequest)
      return { cancel: () => {}, done: Promise.resolve(false) };
    const requestId = uuid();
    recordRuntimeDebug("gesture_requested", {
      traceId: requestId,
      trigger: kind,
      hasFocus: document.hasFocus(),
      isHidden: document.hidden,
    });
    pinchWindow.__popupTabSwitcherPinchRequest = requestId;
    const cancel = () => {
      if (pinchWindow.__popupTabSwitcherPinchRequest === requestId)
        delete pinchWindow.__popupTabSwitcherPinchRequest;
    };
    const done = openPopupFromGesture(point, requestId, kind)
      .catch((error) => {
        if (
          pinchWindow.__popupTabSwitcherPinchRequest === requestId &&
          !document.hidden &&
          document.hasFocus()
        ) {
          try {
            showPageNotice({
              order: Date.now(),
              text: popupOpeningFailureText("connection"),
              dark: null,
              action: Message.OpenPopupDiagnostics,
              expiresAt: Date.now() + 5000,
            });
          } catch {
            // Feedback must not prevent the gesture from releasing its guards.
          }
        }
        recordRuntimeError("gesture_result", error, {
          traceId: requestId,
          trigger: kind,
          reason: "failed",
        });
        if (isInvalidated(error)) dispose();
        return false;
      })
      .finally(cancel);
    return { cancel, done };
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
    disposeContextMenu?.();
    disposeContextMenu = undefined;
    window.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    window.removeEventListener("blur", onBlur);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    recordRuntimeDebug("content_stopped", {
      isDisposed: true,
      reason: "disposed",
    });
    disposeDebug();
    needsStateRefresh = false;
    resolveReady(false);
    clearRetryTimeout();
    removeListeners();
    window.removeEventListener("focus", onResume);
    window.removeEventListener("pageshow", onPageShow);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    gesture.reset();
    hold.dispose();
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // The old isolated world can survive an extension reload.
    }
    if (pinchWindow.__popupTabSwitcherPinchCleanup === dispose) {
      delete pinchWindow.__popupTabSwitcherPinchCleanup;
      delete pinchWindow.__popupTabSwitcherGestureVersion;
      delete pinchWindow.__popupTabSwitcherHoldRelease;
      delete pinchWindow.__popupTabSwitcherPinchReady;
      delete pinchWindow.__popupTabSwitcherPinchRequest;
      delete pinchWindow.__popupTabSwitcherPinchClosing;
    }
  }
}

function isGestureSettings(value: unknown): value is IPageGestureSettings {
  if (!value || typeof value !== "object") return false;
  const settings = value as Partial<IPageGestureSettings>;
  return (
    typeof settings.isPinchGestureEnabled === "boolean" &&
    typeof settings.isHoldGestureEnabled === "boolean" &&
    typeof settings.holdGestureDelay === "number" &&
    Number.isFinite(settings.holdGestureDelay)
  );
}
