import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import {
  notifyContentScriptStarted,
  notifyContentScriptStopped,
  subscribePopupCommands,
} from "../api/switcher";
import { switchTab, createTab } from "../api/tabs";
import { closeTabPreview } from "../api/previews";
import { getSmartRankingUpdate } from "../api/ranking";
import type {
  IPopupPoint,
  PopupGesture,
} from "../../modules/switcher/contracts";
import { log } from "../../platform/logging/logger";
import {
  isRuntimeDebugEnabled,
  recordRuntimeDebug,
} from "../../platform/logging/runtime-debug";
import type {
  IRuntimeDebugFields,
  RuntimeDebugEvent,
} from "../../platform/logging/runtime-debug-contracts";
import { createPopupStore } from "./popup-store";
import { createTabCloseLayout } from "./tab-close-layout";
import { createActionToolbar } from "./action-toolbar";
import { createSelectionInteraction } from "./selection-interaction";
import { subscribeContextMenuDismissal } from "./context-menu-dismissal";
import { createTabContextMenu } from "./tab-context-menu";
import { watchPopupExit } from "./popup-exit";
import { isPopupMounted } from "./popup-readiness";
import { TOOLBAR_WIDTH, TOOLBAR_GAP } from "./action-toolbar-layout";
import uuid from "../../platform/uuid";
import { SelectionAndFocus } from "./selection-and-focus";
import { createThemeMode } from "../theme/use-theme-mode";
import { getMinimumTabHeight } from "../../modules/settings/config";
import {
  beginDecisionTrace,
  recordDecisionTrace,
  subscribeDecisionProbe,
} from "../api/activity";
import { createDecisionTrace } from "./decision-trace";
import type { ISelectionTrace } from "../../modules/activity/trace-contracts";
import type {
  IDecisionOutcome,
  IPresentationRecord,
  ProtectedReason,
} from "../../modules/activity/contracts";
import type { IPinchWindow } from "./pinch-bridge";
import {
  createOpeningSession,
  IRankingOpening,
} from "../../modules/switcher/opening-policy";

type ITab = chrome.tabs.Tab;

export function createPopupController(
  element: HTMLElement,
  onReady?: (check: () => boolean) => void
) {
  const {
    store,
    syncStoreWithBackground,
    applyRankingUpdate,
    openPopup,
    closePopup: closeStorePopup,
    selectNextTab,
    selectTabIndex,
    togglePin,
    isPinned,
    isProtected,
    removeTab,
  } = createPopupStore();
  const protectedTabCount = createMemo(
    () => store.tabs.filter((tab) => isProtected(tab.id)).length
  );
  const tabOrder = createMemo(() => store.tabs.map((tab) => tab.id).join(","));
  // Settings previews stay open when focus moves back to the settings panel.
  let isSettingsDemo = false;
  let settingsPreviewId: string | undefined;
  let isGestureOpening = false;
  const decisionTrace = createDecisionTrace({
    begin: beginDecisionTrace,
    record: recordDecisionTrace,
  });
  const pinchWindow = window as IPinchWindow;
  const pinchPopup = {
    isOpen: (): boolean => isPopupReady() && store.isOpen && !isSettingsDemo,
    cancel: (): void => {
      if (pinchPopup.isOpen()) closePopup("outward_pinch");
    },
  };
  // Resolves the effective theme (auto follows the OS, or a manual choice).
  const isDark = createThemeMode(() => store.settings.themeMode);
  const [isVisible, setIsVisible] = createSignal(false);
  const selectionInteraction = createSelectionInteraction();
  const interactionMode = selectionInteraction.mode;
  const isPointerSelection = selectionInteraction.isPointerSelection;
  const [previewHoveredTabId, setPreviewHoveredTabId] = createSignal<number>();
  const [previewFocusedTabId, setPreviewFocusedTabId] = createSignal<number>();
  const [previewSessionRevision, setPreviewSessionRevision] = createSignal(0);
  const [popupLayoutRevision, setPopupLayoutRevision] = createSignal(0);
  const isManualPreviewEnabled = () =>
    store.settings.isTabPreviewEnabled &&
    !store.settings.isTabPreviewAutoEnabled;
  const previewTab = () => {
    if (interactionMode() !== "tabs") return undefined;
    if (store.settings.isTabPreviewAutoEnabled) {
      return store.tabs[store.selectedTabIndex];
    }
    const tabId = previewHoveredTabId() ?? previewFocusedTabId();
    return tabId !== undefined && store.tabPreviewIds.includes(tabId)
      ? store.tabs.find((tab) => tab.id === tabId)
      : undefined;
  };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const [isReducedMotion, setIsReducedMotion] = createSignal(
    reducedMotion.matches
  );
  const isMotionEnabled = () =>
    store.settings.isVisualEffectsEnabled && !isReducedMotion();
  let popupAnimation: Animation | undefined;
  let actionsAnimation: Animation | undefined;
  let popupExit: ReturnType<typeof watchPopupExit> | undefined;
  let popupTransition = 0;
  let closeWithoutAnimation = false;
  let isDisposed = false;
  const openingSession = createOpeningSession(uuid, () => performance.now());
  let rankingAnimationFrame: number | undefined;
  let rankingOpeningFrame: number | undefined;
  const rankingAnimations = new Set<Animation>();
  let isRankingHoverSuppressed = false;
  let lastPointerPosition: { x: number; y: number } | undefined;
  // Stores the last active element before the popup was opened.
  const selectionAndFocus = new SelectionAndFocus();
  let cleanUpListeners = () => {};
  let pendingPresentation:
    | { opening: IRankingOpening; reason: IPresentationRecord["reason"] }
    | undefined;
  let openingRequestFailed = false;
  let debugTraceId: string | undefined;

  // Mouse hover state tracking
  let isMouseOverCard = false;
  let mouseIdleTimeout: number | undefined;
  const MOUSE_IDLE_DURATION = 3000;
  let suppressAutoCloseUntil = 0;
  let isGroupingBusy = false;
  const busyActionSources = new Set<"website" | "context">();
  let hasDeferredBlur = false;
  let focusLossTimeout: number | undefined;
  let prevTabPositions: Map<number, number> | null = null;
  let mousePosition: { x: number; y: number } | undefined;
  let popupAnchor: { x: number; y: number } | undefined;
  let cardPosition: { left: number; top: number } | undefined;
  let isHoverSelectionReady = true;
  const tabCloseLayout = createTabCloseLayout({
    element,
    zoomFactor: () => store.zoomFactor,
    isMotionEnabled,
    onCloseStart: () => {
      selectionInteraction.closing();
      resetManualPreview();
    },
  });

  const actionsToolbar = createActionToolbar({
    element,
    zoomFactor: () => store.zoomFactor,
    isOpen: () => store.isOpen,
    updatePosition: updatePopupPosition,
    onPositionChange: () => setPopupLayoutRevision((value) => value + 1),
  });
  const tabContextMenu = createTabContextMenu({
    onOpen: () => {
      lockRankingOrder("pointer");
      tabCloseLayout.clearRelay();
      tabCloseLayout.cancelMotion();
      clearMouseIdleTimeout();
      onActionsInteraction();
    },
    onClose: () => {
      if (!isDisposed) resetMouseIdleTimeout();
    },
    onBusyChange: (busy) => setGroupingBusy(busy, "context"),
    onComplete: (action) => {
      if (
        action === "duplicate" ||
        action === "move-to-window" ||
        action === "move-to-existing-window"
      ) {
        // The explicit native action owns focus; never bring the old page back.
        dismissInactivePopup("blur");
      } else {
        closePopup("unknown", "interrupted");
      }
    },
  });

  function snapshotTabPositions() {
    if (!isMotionEnabled()) {
      return;
    }
    const tabElements = element.shadowRoot?.querySelectorAll(".tab");
    const nextMap = new Map<number, number>();
    tabElements?.forEach((el) => {
      const id = Number((el as HTMLElement).dataset.tabId);
      if (Number.isFinite(id)) {
        nextMap.set(id, el.getBoundingClientRect().top);
      }
    });
    prevTabPositions = nextMap;
  }

  onMount(() => {
    log(`[start switcher]`);
    cleanUpListeners = setUpListeners();
    onReady?.(isHostReady);
    debugPopup("content_started");
    pinchWindow.__popupTabSwitcherPinchPopup = pinchPopup;
    reducedMotion.addEventListener("change", onMotionPreferenceChange);
    notifyLifecycle(notifyContentScriptStarted);
  });

  onCleanup(() => {
    log(`[stop switcher]`);
    isDisposed = true;
    debugPopup("content_stopped", { reason: "disposed" });
    tabContextMenu.close();
    if (pinchWindow.__popupTabSwitcherPinchPopup === pinchPopup)
      delete pinchWindow.__popupTabSwitcherPinchPopup;
    openingSession.invalidate();
    pendingPresentation = undefined;
    decisionTrace.end("interrupted", "unknown");
    cancelRankingMotion();
    cancelRankingOpeningFrame();
    popupTransition += 1;
    cancelPopupAnimation();
    cancelRowAnimations();
    tabCloseLayout.reset();
    reducedMotion.removeEventListener("change", onMotionPreferenceChange);
    cleanUpListeners();
    actionsToolbar.dispose();
    clearMouseIdleTimeout();
    clearFocusLossTimeout();
    restorePageSelection();
    notifyLifecycle(notifyContentScriptStopped);
  });

  createEffect(() => {
    store.tabs;
    if (!prevTabPositions) {
      return;
    }
    if (isMotionEnabled()) animateTabDisplacements(prevTabPositions);
    prevTabPositions = null;
  });

  createEffect(on(() => store.isOpen, updateOverlayVisibility));

  createEffect(
    on(
      () => [
        store.isOpen,
        store.settings.isTabPreviewEnabled,
        store.settings.isTabPreviewAutoEnabled,
      ],
      resetManualPreview
    )
  );

  createEffect(() => {
    if (store.isOpen) {
      updateOverlayAppearance();
    }
  });

  createEffect(
    on(isMotionEnabled, (enabled) => {
      if (!enabled) {
        cancelPopupAnimation();
        cancelRowAnimations();
        tabCloseLayout.cancelMotion();
        if (!store.isOpen) {
          hideOverlay();
        }
      }
    })
  );

  createEffect(
    on(isReducedMotion, (reduced) => {
      if (reduced) cancelRankingMotion();
    })
  );

  return {
    store,
    tabContextMenu,
    isVisible,
    isDark,
    isMotionEnabled,
    isReducedMotion,
    interactionMode,
    isPointerSelection,
    protectedTabCount,
    tabOrder,
    isPinned,
    isManualPreviewEnabled,
    previewTab,
    previewSessionRevision,
    popupLayoutRevision,
    observeActionsToolbar,
    onMouseEnterCard,
    onMouseLeaveCard,
    onMouseMoveOnCard,
    onActionsInteraction,
    openNewTab,
    setGroupingBusy,
    onGroupingAction,
    switchTo,
    onPreviewHover,
    onPreviewFocus,
    onTogglePin,
    onHoverTab,
    onCloseTab,
    isSettingsDemo: () => isSettingsDemo,
  };

  function observeActionsToolbar(toolbar: HTMLDivElement) {
    onCleanup(actionsToolbar.observe(toolbar));
  }

  function notifyLifecycle(notify: () => Promise<void>): void {
    try {
      void notify().catch((error) => {
        log("[Popup lifecycle notification unavailable]", error);
      });
    } catch (error) {
      // A replaced extension's isolated world can outlive its runtime context.
      log("[Popup lifecycle notification unavailable]", error);
    }
  }

  function debugPopup(
    event: RuntimeDebugEvent,
    fields: IRuntimeDebugFields = {}
  ) {
    if (!isRuntimeDebugEnabled()) return;
    // Diagnostics must not add reactive dependencies or perform layout reads.
    untrack(() =>
      recordRuntimeDebug(event, {
        traceId: debugTraceId,
        popupId: openingSession.opening?.id,
        generation: openingSession.generation,
        isConnected: element.isConnected,
        isOpen: store.isOpen,
        isVisible: isVisible(),
        isSettingsDemo,
        isDisposed,
        hasFocus: document.hasFocus(),
        isHidden: document.hidden,
        hasPointer: Boolean(mousePosition),
        isGroupingBusy,
        hasDeferredBlur,
        gesturePending: Boolean(pinchWindow.__popupTabSwitcherPinchRequest),
        ...fields,
      })
    );
  }

  function isPopupReady(): boolean {
    return element.isConnected && !isDisposed;
  }

  function isHostReady(): boolean {
    return (
      isPopupReady() && (!store.isOpen || isPopupMounted(element, isVisible()))
    );
  }

  function restorePageSelection(): void {
    try {
      selectionAndFocus.apply();
    } catch (error) {
      // The saved frame or selection may have disappeared while the popup was open.
      selectionAndFocus.resetState();
      log("[Page selection restoration unavailable]", error);
    }
  }

  function setStylePropertiesThatDependOnPageZoom() {
    /*
     NOTE:
     The popup tries to look the same independent of a page zoom level.
     Unfortunately there is no way of getting zoom level reliably (https://stackoverflow.com/questions/1713771/how-to-detect-page-zoom-level-in-all-modern-browsers).
     - Using outerWidth/innerWidth will give wrong results if a side bar is open (eg. dev tools,
       menu in FF).
     - The usage of 'vw' unit has the same flaws as outerWidth/innerWidth approach.
     - The window.devicePixelRatio (DPR) changes on zoom but you can't rely on it on high DPI devices
       because there is no way of getting base DPR that corresponds to zoom 100% (https://www.w3.org/community/respimg/2013/04/06/devicenormalpixelratio-proposal-for-zoom-independent-devicepixelratio-for-hd-retina-games/).

     Currently extension specific API browser.tabs.getZoom() is used to get tab zoom factor.
     Restrictions:
     - The minimal font size on large zoom levels can't be rewritten.
    */
    const { fontSize, numberOfTabsToShow, tabHeight, popupWidth, iconSize } =
      store.settings;
    const zoomFactor = store.zoomFactor;
    const rowHeight = Math.max(tabHeight, getMinimumTabHeight(store.settings));
    const visibleTabCount =
      numberOfTabsToShow > 0
        ? numberOfTabsToShow
        : Math.max(store.tabs.length, 1);
    const groupSpacing =
      protectedTabCount() > 0 && protectedTabCount() < store.tabs.length
        ? 16
        : 0;
    // Card padding/borders (18px) plus the list's two 4px insets.
    const maxPopupHeight = visibleTabCount * rowHeight + 26 + groupSpacing;
    const popupBorderRadius = 16;
    const tabHorizontalPadding = 12;
    element.style.setProperty("--popup-unit", `${1 / zoomFactor}px`);
    element.style.setProperty("--popup-button-size", `${24 / zoomFactor}px`);
    element.style.setProperty("--popup-width", `${popupWidth / zoomFactor}px`);
    element.style.setProperty(
      "--popup-max-height",
      `${maxPopupHeight / zoomFactor}px`
    );
    element.style.setProperty(
      "--popup-border-radius",
      `${popupBorderRadius / zoomFactor}px`
    );
    element.style.setProperty("--tab-height", `${rowHeight / zoomFactor}px`);
    element.style.setProperty(
      "--tab-horizontal-padding",
      `${tabHorizontalPadding / zoomFactor}px`
    );
    element.style.setProperty("--font-size", `${fontSize / zoomFactor}px`);
    element.style.setProperty("--icon-size", `${iconSize / zoomFactor}px`);
  }

  function showOverlay() {
    element.style.display = "block";
    element.style.pointerEvents = "auto";
    updateOverlayAppearance();
  }

  function updateOverlayAppearance() {
    element.style.setProperty(
      "--popup-opacity",
      `${store.settings.opacity / 100}`
    );
    setStylePropertiesThatDependOnPageZoom();
    const transition = popupTransition;
    queueMicrotask(() => {
      if (!isDisposed && store.isOpen && transition === popupTransition) {
        updatePopupPosition();
      }
    });
  }

  function updatePopupPosition() {
    const card = element.shadowRoot?.querySelector<HTMLElement>(".card");
    if (!card) return;
    const unit = 1 / store.zoomFactor;
    const margin = 20 * unit;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    // Closing retains the existing anchor and real close-button hit boxes.
    if (!tabCloseLayout.applyPosition()) {
      if (!cardPosition) {
        if (store.settings.popupPosition === "mouse" && popupAnchor) {
          const selectedTab = card.querySelector<HTMLElement>(".tab_selected");
          const cardRect = card.getBoundingClientRect();
          const selectedRect = selectedTab?.getBoundingClientRect();
          const rowOffset = selectedRect
            ? selectedRect.top - cardRect.top + selectedRect.height / 2
            : height / 2;
          // Center the side toolbar under the opening pointer when space allows.
          const gap = (TOOLBAR_WIDTH / 2 + TOOLBAR_GAP) * unit;
          cardPosition = {
            left:
              popupAnchor.x + gap + width <= window.innerWidth - margin
                ? popupAnchor.x + gap
                : popupAnchor.x - gap - width,
            top: popupAnchor.y - rowOffset,
          };
        } else {
          cardPosition = {
            left: (window.innerWidth - width) / 2,
            top: (window.innerHeight - height) / 2,
          };
        }
      }
      cardPosition.left = Math.max(
        margin,
        Math.min(cardPosition.left, window.innerWidth - width - margin)
      );
      cardPosition.top = Math.max(
        margin,
        Math.min(cardPosition.top, window.innerHeight - height - margin)
      );
      Object.assign(card.style, {
        position: "absolute",
        left: `${cardPosition.left}px`,
        top: `${cardPosition.top}px`,
      });
    }
    actionsToolbar.position(card);
    if (cardPosition) cardPosition.left = card.offsetLeft;
  }

  function updateOverlayVisibility(isOpen: boolean) {
    if (isDisposed) {
      return;
    }
    const transition = ++popupTransition;
    if (isOpen) {
      selectionAndFocus.saveState();
      cancelPopupAnimation();
      tabCloseLayout.reset();
      selectionInteraction.keyboard();
      closeWithoutAnimation = false;
      const openingPointer =
        mousePosition &&
        document.hasFocus() &&
        !document.pointerLockElement &&
        mousePosition.x >= 0 &&
        mousePosition.x < window.innerWidth &&
        mousePosition.y >= 0 &&
        mousePosition.y < window.innerHeight
          ? { ...mousePosition }
          : undefined;
      popupAnchor =
        store.settings.popupPosition === "mouse" ? openingPointer : undefined;
      debugPopup("position_resolved", {
        position: popupAnchor ? "mouse" : "center",
        reason:
          store.settings.popupPosition === "mouse" && !openingPointer
            ? "no_pointer"
            : "requested",
        hasPointer: Boolean(openingPointer),
      });
      actionsToolbar.reset(openingPointer);
      cardPosition = undefined;
      isHoverSelectionReady = !popupAnchor;
      showOverlay();
      setIsVisible(true);
      // Wait for the card to mount, without replaying entrance on selection changes.
      queueMicrotask(() => {
        if (
          isDisposed ||
          transition !== popupTransition ||
          !store.isOpen ||
          !isMotionEnabled()
        ) {
          return;
        }
        const cardElement =
          element.shadowRoot?.querySelector<HTMLElement>(".card");
        if (!cardElement) {
          return;
        }
        const keyframes: Keyframe[] = [
          {
            opacity: 0,
            transform: `translateY(${10 / store.zoomFactor}px) scale(0.94)`,
            offset: 0,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          },
          {
            opacity: 1,
            transform: `translateY(${-2 / store.zoomFactor}px) scale(1.025)`,
            offset: 0.48,
            easing: "ease-in-out",
          },
          {
            opacity: 1,
            transform: `translateY(${1 / store.zoomFactor}px) scale(0.994)`,
            offset: 0.72,
            easing: "ease-in-out",
          },
          {
            opacity: 1,
            transform: "translateY(0) scale(1.004)",
            offset: 0.88,
            easing: "ease-in-out",
          },
          { opacity: 1, transform: "translateY(0) scale(1)", offset: 1 },
        ];
        const timing = { duration: 320, easing: "linear" };
        const animation = cardElement.animate(keyframes, timing);
        actionsAnimation = element.shadowRoot
          ?.querySelector<HTMLElement>(".popup-actions")
          ?.animate(keyframes, timing);
        popupAnimation = animation;
        animation.onfinish = () => {
          if (popupAnimation === animation) {
            popupAnimation = undefined;
          }
        };
      });
      return;
    }

    // Release page interaction and focus as soon as dismissal starts.
    element.style.pointerEvents = "none";
    restorePageSelection();
    isMouseOverCard = false;
    clearMouseIdleTimeout();
    cancelRowAnimations();
    tabCloseLayout.reset();
    const cardElement = element.shadowRoot?.querySelector<HTMLElement>(".card");
    const shouldAnimate = isMotionEnabled() && !closeWithoutAnimation;
    closeWithoutAnimation = false;
    if (cardElement && shouldAnimate) {
      const currentStyle = window.getComputedStyle(cardElement);
      const start = {
        opacity: currentStyle.opacity,
        transform: currentStyle.transform,
      };
      cancelPopupAnimation();
      const exit = watchPopupExit({
        isCurrent: () =>
          !isDisposed && transition === popupTransition && !store.isOpen,
        hide: hideOverlay,
        onTimeout: () =>
          console.warn(
            "[Popup Tab Switcher] Recovered an unfinished popup exit animation."
          ),
      });
      popupExit = exit;
      try {
        const animation = cardElement.animate(
          [
            start,
            {
              opacity: 0,
              transform: `translateY(${3 / store.zoomFactor}px) scale(0.99)`,
            },
          ],
          { duration: 100, easing: "ease-out", fill: "forwards" }
        );
        popupAnimation = animation;
        actionsAnimation = element.shadowRoot
          ?.querySelector<HTMLElement>(".popup-actions")
          ?.animate(
            [
              { opacity: 1, transform: "none" },
              {
                opacity: 0,
                transform: `translateY(${3 / store.zoomFactor}px) scale(0.99)`,
              },
            ],
            { duration: 100, easing: "ease-out", fill: "forwards" }
          );
        animation.onfinish = exit.finish;
        animation.oncancel = exit.finish;
      } catch {
        exit.finish();
      }
    } else {
      hideOverlay();
    }
  }

  function cancelPopupAnimation() {
    popupExit?.cancel();
    popupExit = undefined;
    if (actionsAnimation) actionsAnimation.oncancel = null;
    actionsAnimation?.cancel();
    actionsAnimation = undefined;
    if (popupAnimation) {
      popupAnimation.onfinish = null;
      popupAnimation.oncancel = null;
      popupAnimation.cancel();
      popupAnimation = undefined;
    }
  }

  function cancelRowAnimations() {
    element.shadowRoot?.querySelectorAll(".tab").forEach((tabElement) => {
      tabElement.getAnimations().forEach((animation) => animation.cancel());
    });
  }

  function cancelRankingMotion() {
    if (rankingAnimationFrame !== undefined) {
      cancelAnimationFrame(rankingAnimationFrame);
      rankingAnimationFrame = undefined;
    }
    for (const animation of rankingAnimations) {
      animation.onfinish = null;
      animation.cancel();
    }
    rankingAnimations.clear();
  }

  function animateTabDisplacements(
    positions: Map<number, number>,
    isRanking = false
  ) {
    element.shadowRoot
      ?.querySelectorAll<HTMLElement>(".card .tab")
      .forEach((tab) => {
        const previous = positions.get(Number(tab.dataset.tabId));
        const deltaY =
          previous !== undefined
            ? previous -
              (isRanking ? tab.offsetTop : tab.getBoundingClientRect().top)
            : isRanking
            ? tab.offsetHeight / 2
            : 0;
        if (isRanking ? Math.abs(deltaY) < 0.5 : deltaY === 0) return;
        if (!isRanking)
          tab.getAnimations().forEach((animation) => animation.cancel());
        const animation = tab.animate(
          [
            { transform: `translateY(${deltaY}px)` },
            { transform: "translateY(0)" },
          ],
          {
            duration: isRanking ? 160 : 180,
            easing: isRanking ? "cubic-bezier(0.2, 0.75, 0.25, 1)" : "ease-out",
          }
        );
        if (isRanking) {
          rankingAnimations.add(animation);
          animation.onfinish = () => rankingAnimations.delete(animation);
        }
      });
  }

  function cancelRankingOpeningFrame() {
    if (rankingOpeningFrame !== undefined) {
      cancelAnimationFrame(rankingOpeningFrame);
      rankingOpeningFrame = undefined;
    }
  }

  function ignoreRankingLayoutScroll(opening: IRankingOpening) {
    cancelRankingOpeningFrame();
    opening.ignoreLayoutScroll = true;
    rankingOpeningFrame = requestAnimationFrame(() => {
      rankingOpeningFrame = undefined;
      if (openingSession.opening === opening)
        opening.ignoreLayoutScroll = false;
    });
  }

  function lockRankingOrder(reason: "keyboard" | "pointer" | "scroll") {
    if (!openingSession.lock()) return;
    cancelRankingMotion();
    cancelRankingOpeningFrame();
    decisionTrace.lock(reason);
  }

  function requestRankingUpdate(opening: IRankingOpening) {
    if (opening.updateRequested) return;
    opening.updateRequested = true;
    void getSmartRankingUpdate(opening.id)
      .then((update) => {
        if (
          !update ||
          !openingSession.canApply(opening, update.popupId) ||
          isDisposed ||
          !store.isOpen
        ) {
          if (update?.rankingTrace) {
            const reason =
              isDisposed || !store.isOpen
                ? "closed"
                : openingSession.opening !== opening ||
                  update.popupId !== opening.id
                ? "superseded"
                : opening.locked
                ? "locked"
                : "superseded";
            decisionTrace.rejectedRanking(
              update.rankingTrace,
              reason,
              opening.id
            );
          }
          return;
        }
        const previousPositions = new Map<number, number>();
        element.shadowRoot
          ?.querySelectorAll<HTMLElement>(".tab")
          .forEach((tab) => {
            const id = Number(tab.dataset.tabId);
            if (Number.isFinite(id)) previousPositions.set(id, tab.offsetTop);
          });
        isRankingHoverSuppressed = true;
        resetManualPreview();
        ignoreRankingLayoutScroll(opening);
        if (!applyRankingUpdate(update)) {
          isRankingHoverSuppressed = false;
          if (update.rankingTrace)
            decisionTrace.rejectedRanking(
              update.rankingTrace,
              "context_changed"
            );
          return;
        }
        opening.updateApplied = true;
        queuePresentation("ranking_applied");
        // Existing preview tokens only cover the original rows.
        setPreviewSessionRevision((value) => value + 1);
        if (isReducedMotion()) return;
        rankingAnimationFrame = requestAnimationFrame(() => {
          rankingAnimationFrame = undefined;
          if (
            openingSession.opening !== opening ||
            opening.locked ||
            !store.isOpen ||
            isDisposed ||
            isReducedMotion()
          )
            return;
          animateTabDisplacements(previousPositions, true);
        });
      })
      .catch((error) => log("[Late smart ranking unavailable]", error));
  }

  function hideOverlay() {
    element.style.display = "none";
    debugPopup("popup_closed", { reason: "closed" });
    try {
      cancelPopupAnimation();
    } finally {
      setIsVisible(false);
    }
  }

  function onMotionPreferenceChange(event: MediaQueryListEvent) {
    setIsReducedMotion(event.matches);
  }

  async function onWindowResize() {
    tabContextMenu.close();
    const generation = openingSession.generation;
    const isCurrent = () =>
      isPopupReady() &&
      generation === openingSession.generation &&
      store.isOpen;
    if (isCurrent()) {
      tabCloseLayout.reset();
      try {
        await syncStoreWithBackground(isCurrent, openingSession.opening?.id);
      } catch (error) {
        log("[Popup resize synchronization unavailable]", error);
        return;
      }
      if (isCurrent()) {
        setStylePropertiesThatDependOnPageZoom();
        updatePopupPosition();
      }
    }
  }

  function closePopup(
    reason: IDecisionOutcome["reason"] = "unknown",
    outcome: "cancelled" | "interrupted" = "cancelled"
  ) {
    debugPopup("close_received", {
      reason:
        reason === "blur" ||
        reason === "hidden" ||
        reason === "outside" ||
        reason === "escape" ||
        reason === "pagehide"
          ? reason
          : "requested",
    });
    tabContextMenu.close();
    busyActionSources.clear();
    isGroupingBusy = false;
    delete pinchWindow.__popupTabSwitcherPinchRequest;
    // Invalidate the whole opening cycle, including requests still waiting to sync.
    const previousOpening = openingSession.opening;
    openingSession.invalidate();
    flushPresentation(previousOpening);
    decisionTrace.end(
      openingRequestFailed && !store.isOpen && outcome === "cancelled"
        ? "open_failed"
        : outcome,
      reason
    );
    openingRequestFailed = false;
    pendingPresentation = undefined;
    cancelRankingMotion();
    cancelRankingOpeningFrame();
    tabCloseLayout.reset();
    isRankingHoverSuppressed = false;
    isSettingsDemo = false;
    settingsPreviewId = undefined;
    isGestureOpening = false;
    hasDeferredBlur = false;
    clearFocusLossTimeout();
    resetManualPreview();
    if (!isDisposed) {
      closeStorePopup();
      notifyLifecycle(closeTabPreview);
    }
  }

  function dismissInactivePopup(
    reason: IDecisionOutcome["reason"] | Event = "blur"
  ) {
    clearMousePosition();
    if (
      isDisposed ||
      (!store.isOpen &&
        !openingSession.opening &&
        !isVisible() &&
        !pinchWindow.__popupTabSwitcherPinchRequest)
    )
      return;
    // Do not restore page focus or wait for an animation in a hidden document.
    selectionAndFocus.resetState();
    closeWithoutAnimation = true;
    closePopup(typeof reason === "string" ? reason : "pagehide", "interrupted");
    hideOverlay();
  }

  function resetManualPreview() {
    setPreviewHoveredTabId(undefined);
    setPreviewFocusedTabId(undefined);
  }

  function queuePresentation(reason: IPresentationRecord["reason"]) {
    const opening = openingSession.opening;
    if (!opening || isSettingsDemo) return;
    const pending = {
      opening,
      reason:
        pendingPresentation?.reason === "initial"
          ? ("initial" as const)
          : reason,
    };
    pendingPresentation = pending;
    queueMicrotask(() => {
      if (pendingPresentation === pending) flushPresentation();
    });
  }

  function flushPresentation(expected = openingSession.opening) {
    try {
      commitPresentation(expected);
    } catch {
      // Telemetry cannot interrupt confirmation, cancellation or grouping.
    }
  }

  function commitPresentation(expected: IRankingOpening | undefined) {
    const pending = pendingPresentation;
    if (!pending || pending.opening !== expected) return;
    pendingPresentation = undefined;
    if (isDisposed || isSettingsDemo || !store.isOpen) return;
    const card = element.shadowRoot?.querySelector(".card");
    if (!card) return;
    const rows = Array.from(card.querySelectorAll<HTMLElement>(".tab"));
    if (
      rows.length !== store.tabs.length ||
      rows
        .slice(0, 200)
        .some(
          (row, index) => Number(row.dataset.tabId) !== store.tabs[index].id
        )
    )
      return;
    const orderedTabIds = store.tabs
      .slice(0, 200)
      .map((tab) => tab.id)
      .filter(
        (id): id is number => id !== undefined && Number.isSafeInteger(id)
      );
    const protectedReasonsByTab: Record<string, ProtectedReason[]> = {};
    const displayProbabilities: Record<string, number> = {};
    orderedTabIds.forEach((id) => {
      const reasons: ProtectedReason[] = [];
      if (isPinned(id)) reasons.push("pinned");
      if (id === store.activeTabId) reasons.push("current");
      if (id === store.previousTabId) reasons.push("previous");
      protectedReasonsByTab[String(id)] = reasons;
      const value = store.tabProbabilities[String(id)];
      if (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= 1
      )
        displayProbabilities[String(id)] = value;
    });
    decisionTrace.presentation({
      reason: pending.reason,
      orderedTabIds,
      selectedTabId:
        interactionMode() === "tabs"
          ? store.tabs[store.selectedTabIndex]?.id ?? null
          : null,
      protectedReasonsByTab,
      displayProbabilities,
      rankingTrace: { ...store.rankingTrace },
      renderedCount: rows.length,
      listTruncated: orderedTabIds.length !== rows.length,
    });
  }

  function onGroupingAction(
    action: "grouping" | "undo_grouping",
    succeeded: boolean
  ) {
    flushPresentation();
    decisionTrace.action(action, succeeded);
  }

  function requestPopup(
    increment?: number,
    gesturePoint?: IPopupPoint,
    gestureRequestId?: string,
    gestureKind: PopupGesture = "pinch",
    traceId?: string,
    previewId?: string
  ) {
    if (isRuntimeDebugEnabled()) debugTraceId = traceId || gestureRequestId;
    const trigger = gesturePoint
      ? gestureKind
      : increment === undefined
      ? "settings"
      : "shortcut";
    if (!isPopupReady() || document.hidden) {
      debugPopup("request_ignored", {
        reason: document.hidden ? "hidden" : "disposed",
        trigger,
      });
      return Promise.resolve();
    }
    tabContextMenu.close();
    const isGesture = gesturePoint !== undefined;
    if (isGesture && store.isOpen) {
      debugPopup("gesture_result", {
        traceId: gestureRequestId,
        trigger,
        reason: "opened",
      });
      return Promise.resolve();
    }
    settingsPreviewId = previewId;
    if (previewId === undefined) isSettingsDemo = false;
    if (increment !== undefined && store.isOpen && isGestureOpening) {
      // A real shortcut immediately resumes its usual modifier-release behavior.
      isGestureOpening = false;
      if (isMouseOverCard) resetMouseIdleTimeout();
    }
    const previousOpening = openingSession.opening;
    const opening = openingSession.begin();
    if (!previousOpening && (increment !== undefined || isGesture)) {
      openingRequestFailed = false;
      decisionTrace.begin(opening.id, isGesture ? gestureKind : "shortcut");
    }
    if (!previousOpening) isRankingHoverSuppressed = true;
    if (previousOpening && increment !== undefined)
      lockRankingOrder("keyboard");
    const generation = openingSession.generation;
    const isCurrent = () =>
      isPopupReady() &&
      !document.hidden &&
      generation === openingSession.generation &&
      openingSession.opening === opening &&
      (previewId === undefined || settingsPreviewId === previewId) &&
      (!isGesture ||
        pinchWindow.__popupTabSwitcherPinchRequest === gestureRequestId);
    // Preserve every repeat in arrival order, rather than replacing earlier requests.
    const request = openingSession.enqueue(async () => {
      if (!isCurrent() || (isGesture && store.isOpen)) {
        debugPopup("request_ignored", {
          traceId: traceId || gestureRequestId,
          popupId: opening.id,
          trigger,
          reason: "stale",
        });
        return;
      }
      const wasOpen = store.isOpen;
      debugPopup("model_requested", {
        traceId: traceId || gestureRequestId,
        popupId: opening.id,
        trigger,
      });
      const model = await syncStoreWithBackground(
        isCurrent,
        opening.id,
        previewId
      );
      if (!model || !isCurrent()) {
        if (
          previewId !== undefined &&
          settingsPreviewId === previewId &&
          !isSettingsDemo
        )
          settingsPreviewId = undefined;
        debugPopup("request_ignored", {
          traceId: traceId || gestureRequestId,
          popupId: opening.id,
          trigger,
          reason: model ? "stale" : "missing",
        });
        return;
      }
      isSettingsDemo = previewId !== undefined;
      settingsPreviewId = previewId;
      debugPopup("model_ready", {
        traceId: traceId || gestureRequestId,
        popupId: opening.id,
        trigger,
      });
      openingRequestFailed = false;
      if (
        isGesture &&
        (!(gestureKind === "hold"
          ? model.settings.isHoldGestureEnabled
          : model.settings.isPinchGestureEnabled) ||
          !document.hasFocus())
      ) {
        debugPopup("gesture_result", {
          traceId: gestureRequestId,
          popupId: opening.id,
          trigger,
          reason: document.hasFocus() ? "disabled" : "blur",
        });
        return;
      }
      const wasGestureOpening = isGestureOpening;
      isGestureOpening = isGesture;
      if (gesturePoint) {
        mousePosition =
          Number.isFinite(gesturePoint.x) && Number.isFinite(gesturePoint.y)
            ? { ...gesturePoint }
            : undefined;
      }
      if (!wasOpen && (!model.rankingPending || isSettingsDemo)) {
        isRankingHoverSuppressed = false;
      }
      if (increment !== undefined || isGesture) {
        tabCloseLayout.clearRelay();
        tabCloseLayout.cancelMotion();
        batch(() => {
          if (store.isOpen && increment !== undefined) {
            decisionTrace.count("keyboardSteps");
            selectNextTab(increment);
          } else if (
            model.settings.isSwitchingToPreviouslyUsedTab &&
            model.previousTabId !== undefined
          ) {
            const previousTabIndex = store.tabs.findIndex(
              (tab) => tab.id === model.previousTabId
            );
            if (previousTabIndex !== -1) {
              selectTabIndex(previousTabIndex);
            }
          }
          selectionInteraction.keyboard();
        });
      }
      if (!wasOpen) ignoreRankingLayoutScroll(opening);
      openPopup();
      debugPopup("popup_opened", {
        traceId: traceId || gestureRequestId,
        popupId: opening.id,
        trigger,
      });
      if (!wasOpen && !isSettingsDemo) queuePresentation("initial");
      if (isGesture) clearMouseIdleTimeout();
      else if (wasGestureOpening && isMouseOverCard) resetMouseIdleTimeout();
      if (!wasOpen && !isSettingsDemo && model.rankingPending)
        requestRankingUpdate(opening);
    });
    void request.catch(() => {
      if (openingSession.opening === opening && !store.isOpen)
        openingRequestFailed = true;
    });
    return request;
  }

  function switchTo(
    selectedTab: ITab,
    method: ISelectionTrace["confirmationMethod"] = "click"
  ) {
    flushPresentation();
    if (method === "click") decisionTrace.count("pointerSelections");
    const selection =
      selectedTab.id === undefined
        ? undefined
        : decisionTrace.selection(
            selectedTab.id,
            method,
            interactionMode() === "tabs"
              ? store.tabs.findIndex((tab) => tab.id === selectedTab.id)
              : null
          );
    switchTab(selectedTab, selection);
    closeWithoutAnimation = true;
    closePopup();
  }

  function openNewTab() {
    flushPresentation();
    decisionTrace.end("action", "create_tab");
    createTab();
    closeWithoutAnimation = true;
    closePopup();
  }

  function setGroupingBusy(
    busy: boolean,
    source: "website" | "context" = "website"
  ) {
    if (busy) busyActionSources.add(source);
    else busyActionSources.delete(source);
    const nextBusy = busyActionSources.size > 0;
    if (isGroupingBusy === nextBusy) return;
    isGroupingBusy = nextBusy;
    debugPopup("grouping_changed", { reason: "grouping" });
    clearMouseIdleTimeout();
    clearFocusLossTimeout();
    if (nextBusy) hasDeferredBlur = false;
    if (!nextBusy && !isDisposed && store.isOpen) {
      suppressAutoClose();
      resetMouseIdleTimeout();
      if (hasDeferredBlur) {
        hasDeferredBlur = false;
        const generation = openingSession.generation;
        // Give the permission dialog one chance to return focus to the page.
        focusLossTimeout = window.setTimeout(() => {
          focusLossTimeout = undefined;
          if (
            !isDisposed &&
            generation === openingSession.generation &&
            store.isOpen &&
            !isGroupingBusy &&
            !isSettingsDemo &&
            !document.hasFocus()
          )
            dismissInactivePopup();
        }, 100);
      }
    }
  }

  function onActionsInteraction() {
    selectionInteraction.actions();
    resetManualPreview();
  }

  function selectFromKeyboard(increment: number) {
    decisionTrace.count("keyboardSteps");
    tabCloseLayout.clearRelay();
    tabCloseLayout.cancelMotion();
    batch(() => {
      selectNextTab(increment);
      selectionInteraction.keyboard();
    });
  }

  function setUpListeners() {
    const disposeContextMenu = subscribeContextMenuDismissal({
      handleInternal: onTabContextMenu,
      shouldDismiss: () =>
        !isDisposed &&
        !isSettingsDemo &&
        (store.isOpen ||
          Boolean(openingSession.opening) ||
          isVisible() ||
          Boolean(pinchWindow.__popupTabSwitcherPinchRequest)),
      dismiss: () => dismissInactivePopup("blur"),
    });
    element.addEventListener("click", onOverlayClick, { capture: true });
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("blur", onWindowBlur, { capture: true });
    window.addEventListener("resize", onWindowResize, { capture: true });
    window.addEventListener("pointermove", onPointerMove, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointerout", onPointerOut, { capture: true });
    window.addEventListener("pointerdown", onRankingInteraction, {
      capture: true,
      passive: true,
    });
    window.addEventListener("click", onRankingInteraction, {
      capture: true,
      passive: true,
    });
    window.addEventListener("wheel", onRankingInteraction, {
      capture: true,
      passive: true,
    });
    window.addEventListener("scroll", onRankingScroll, {
      capture: true,
      passive: true,
    });
    element.shadowRoot?.addEventListener("scroll", onRankingScroll, {
      capture: true,
      passive: true,
    });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", dismissInactivePopup);

    const disposeMessageListener = subscribePopupCommands({
      probe: async (traceId) => {
        const ready = isHostReady();
        debugPopup(ready ? "probe_ready" : "probe_unhealthy", {
          traceId,
          reason: ready ? "opened" : "not_mounted",
        });
        return ready;
      },
      demo: (previewId, traceId) => {
        if (
          typeof previewId !== "string" ||
          !previewId ||
          previewId.length > 128
        )
          return;
        debugPopup("settings_preview_received", {
          traceId,
          trigger: "settings",
        });
        return requestPopup(
          undefined,
          undefined,
          undefined,
          "pinch",
          traceId,
          previewId
        );
      },
      close: (previewId) => {
        if (previewId !== undefined) {
          if (settingsPreviewId !== previewId) return;
          settingsPreviewId = undefined;
          // Cancelling a pending preview must not dismiss an existing normal popup.
          if (store.isOpen && !isSettingsDemo) return;
        }
        closePopup("unknown", "interrupted");
      },
      select: async (increment, traceId) => {
        debugPopup("select_received", { traceId, trigger: "shortcut" });
        const generation = openingSession.generation;
        try {
          await requestPopup(increment, undefined, undefined, "pinch", traceId);
        } catch (error) {
          if (generation !== openingSession.generation) return null;
          throw error;
        }
        if (generation !== openingSession.generation) return null;
        const mounted =
          isPopupReady() &&
          store.isOpen &&
          isPopupMounted(element, isVisible());
        debugPopup(mounted ? "delivery_succeeded" : "delivery_rejected", {
          traceId,
          isMounted: mounted,
          trigger: "shortcut",
        });
        return mounted;
      },
      showGesture: async (point, requestId, gestureKind) => {
        debugPopup("gesture_received", {
          traceId: requestId,
          trigger: gestureKind,
        });
        if (
          !isPopupReady() ||
          typeof requestId !== "string" ||
          pinchWindow.__popupTabSwitcherPinchRequest !== requestId
        ) {
          debugPopup("gesture_result", {
            traceId: requestId,
            trigger: gestureKind,
            reason: "stale",
          });
          return pinchWindow.__popupTabSwitcherPinchRequest !== requestId
            ? null
            : false;
        }
        const generation = openingSession.generation;
        try {
          await requestPopup(undefined, point, requestId, gestureKind);
        } catch (error) {
          if (
            generation !== openingSession.generation ||
            pinchWindow.__popupTabSwitcherPinchRequest !== requestId
          )
            return null;
          throw error;
        }
        if (
          generation !== openingSession.generation ||
          pinchWindow.__popupTabSwitcherPinchRequest !== requestId
        )
          return null;
        const mounted =
          isPopupReady() &&
          store.isOpen &&
          isPopupMounted(element, isVisible());
        debugPopup("gesture_result", {
          traceId: requestId,
          trigger: gestureKind,
          isMounted: mounted,
          reason: mounted ? "opened" : "not_mounted",
        });
        return mounted;
      },
    });
    const disposeDecisionProbe = subscribeDecisionProbe(() => ({
      ...decisionTrace.probe(),
      isOpen: store.isOpen && !isSettingsDemo,
    }));

    const disposeFixUnfocusedDocumentInPdfFiles =
      fixUnfocusedDocumentInPdfFiles();

    return () => {
      disposeContextMenu();
      element.removeEventListener("click", onOverlayClick, { capture: true });
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("blur", onWindowBlur, { capture: true });
      window.removeEventListener("resize", onWindowResize, { capture: true });
      window.removeEventListener("pointermove", onPointerMove, {
        capture: true,
      });
      window.removeEventListener("pointerout", onPointerOut, { capture: true });
      window.removeEventListener("pointerdown", onRankingInteraction, {
        capture: true,
      });
      window.removeEventListener("click", onRankingInteraction, {
        capture: true,
      });
      window.removeEventListener("wheel", onRankingInteraction, {
        capture: true,
      });
      window.removeEventListener("scroll", onRankingScroll, { capture: true });
      element.shadowRoot?.removeEventListener("scroll", onRankingScroll, {
        capture: true,
      });
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", dismissInactivePopup);
      try {
        disposeMessageListener();
        disposeDecisionProbe();
      } catch {
        // Finish local cleanup even after an extension reload invalidates Chrome APIs.
      }
      disposeFixUnfocusedDocumentInPdfFiles();
    };
  }

  function onPointerMove(event: PointerEvent) {
    if (!event.isTrusted) {
      return;
    }
    const hasMoved = lastPointerPosition
      ? event.clientX !== lastPointerPosition.x ||
        event.clientY !== lastPointerPosition.y
      : event.movementX !== 0 || event.movementY !== 0;
    lastPointerPosition = { x: event.clientX, y: event.clientY };
    if (hasMoved) {
      tabCloseLayout.onPointerMove(event);
      onRankingInteraction(event);
      isRankingHoverSuppressed = false;
    }
    mousePosition =
      event.pointerType === "mouse"
        ? { x: event.clientX, y: event.clientY }
        : undefined;
    if (
      store.isOpen &&
      !isHoverSelectionReady &&
      popupAnchor &&
      mousePosition &&
      Math.hypot(
        mousePosition.x - popupAnchor.x,
        mousePosition.y - popupAnchor.y
      ) >=
        2 / store.zoomFactor
    ) {
      isHoverSelectionReady = true;
    }
  }

  function onRankingInteraction(event: Event) {
    if (event.type === "click" && pinchWindow.__popupTabSwitcherHoldRelease?.())
      return;
    if (tabContextMenu.state() && event.type === "wheel") {
      if (isTabContextMenuEvent(event)) return;
      tabContextMenu.close();
    }
    if (event.isTrusted && event.type === "wheel") {
      tabCloseLayout.clearRelay();
      tabCloseLayout.cancelMotion();
    }
    if (
      event.isTrusted &&
      openingSession.opening &&
      event.timeStamp >= openingSession.opening.startedAt
    ) {
      const reason =
        event.type === "keydown"
          ? "keyboard"
          : event.type === "wheel" || event.type === "scroll"
          ? "scroll"
          : "pointer";
      if (reason === "scroll") decisionTrace.count("scrollEvents");
      lockRankingOrder(reason);
    }
  }

  function onRankingScroll(event: Event) {
    if (tabContextMenu.state()) {
      if (isTabContextMenuEvent(event)) return;
      tabContextMenu.close();
    }
    if (tabCloseLayout.isAdjustingScroll()) return;
    tabCloseLayout.clearRelay();
    tabCloseLayout.cancelMotion();
    // Initial focus and row replacement can scroll without a user gesture.
    // Wheel, pointer and key input still lock immediately during this frame.
    if (!openingSession.opening?.ignoreLayoutScroll)
      onRankingInteraction(event);
  }

  function onPointerOut(event: PointerEvent) {
    const nextTarget = event.relatedTarget;
    if (
      !nextTarget ||
      nextTarget instanceof HTMLIFrameElement ||
      nextTarget instanceof HTMLEmbedElement ||
      nextTarget instanceof HTMLObjectElement
    ) {
      clearMousePosition();
      clearPointerSelection();
    }
  }

  function clearMousePosition() {
    mousePosition = undefined;
  }

  function onVisibilityChange() {
    debugPopup("visibility_changed", {
      reason: document.hidden ? "hidden" : "visibility",
    });
    clearMousePosition();
    if (document.hidden) dismissInactivePopup("hidden");
  }

  function isTabContextMenuEvent(event: Event) {
    return event
      .composedPath()
      .some(
        (target) =>
          target instanceof HTMLElement &&
          target.classList.contains("tab-context-menu") &&
          element.shadowRoot?.contains(target)
      );
  }

  function onTabContextMenu(event: Event): boolean {
    if (!store.isOpen || isSettingsDemo || isDisposed) return false;
    if (isTabContextMenuEvent(event)) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    const row = event
      .composedPath()
      .find(
        (target): target is HTMLElement =>
          target instanceof HTMLElement &&
          target.classList.contains("tab") &&
          Boolean(element.shadowRoot?.contains(target))
      );
    const tabId = Number(row?.dataset.tabId);
    if (
      !row ||
      !Number.isSafeInteger(tabId) ||
      !store.tabs.some((tab) => tab.id === tabId)
    )
      return false;
    event.preventDefault();
    event.stopPropagation();
    const pointer = event as MouseEvent;
    const rect = row.getBoundingClientRect();
    const point =
      pointer.clientX || pointer.clientY
        ? { x: pointer.clientX, y: pointer.clientY }
        : {
            x: rect.left + 24 / store.zoomFactor,
            y: rect.top + rect.height / 2,
          };
    tabContextMenu.open(tabId, point);
    return true;
  }

  function onOverlayClick(event: MouseEvent) {
    if (tabContextMenu.state()) {
      if (isTabContextMenuEvent(event)) {
        if (!event.isTrusted) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      tabContextMenu.close();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (tabCloseLayout.blocksClick(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.composedPath().some((target) => actionsToolbar.contains(target)))
      return;
    if (event.target === element) {
      closePopup("outside");
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isDisposed) {
      return;
    }
    if (tabContextMenu.state()) {
      if (event.key === "Escape") {
        tabContextMenu.close();
        event.preventDefault();
        event.stopPropagation();
      } else if (!isTabContextMenuEvent(event)) {
        element.shadowRoot
          ?.querySelector<HTMLElement>(".tab-context-menu")
          ?.focus({ preventScroll: true });
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    onRankingInteraction(event);
    if (!store.isOpen) {
      if (event.key === "Escape") {
        closePopup("escape");
      }
      return;
    }
    const handlers: { [key: string]: () => void } = {
      Escape: () => closePopup("escape"),
      Enter: () => {
        if (interactionMode() !== "tabs") return;
        const selectedTab = store.tabs[store.selectedTabIndex];
        if (selectedTab) {
          switchTo(selectedTab, event.key === " " ? "space" : "enter");
        }
      },
      ArrowUp: () => selectFromKeyboard(-1),
      ArrowDown: () => selectFromKeyboard(1),
      Tab: () => selectFromKeyboard(event.shiftKey ? -1 : 1),
    };
    const isPlainSpace =
      event.key === " " &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey;
    const actionButton = event
      .composedPath()
      .find(
        (target): target is HTMLButtonElement =>
          target instanceof HTMLButtonElement &&
          target.classList.contains("card__actionButton")
      );
    if (actionButton && (event.key === "Enter" || isPlainSpace)) {
      event.preventDefault();
      event.stopPropagation();
      onActionsInteraction();
      if (!event.repeat && !actionButton.disabled) actionButton.click();
      return;
    }
    const previewButton = event
      .composedPath()
      .find(
        (target): target is HTMLButtonElement =>
          target instanceof HTMLButtonElement &&
          target.classList.contains("tab__previewButton")
      );
    if (previewButton && (event.key === "Enter" || isPlainSpace)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !previewButton.disabled) previewButton.click();
      return;
    }
    const handler = handlers[isPlainSpace ? "Enter" : event.key];
    if (handler) {
      handler();
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (!["Alt", "Control", "Meta"].includes(event.key)) return;
    if (!store.isOpen) {
      const opening = openingSession.opening;
      if (opening && settingsPreviewId === undefined) {
        void openingSession.enqueue(async () => {
          if (openingSession.opening === opening && store.isOpen)
            onKeyUp(event);
        });
      }
      return;
    }
    if (
      isGestureOpening ||
      store.settings.isStayingOpen ||
      interactionMode() !== "tabs"
    ) {
      return;
    }
    // Releasing the shortcut must not confirm a tab mid-cancellation.
    if (pinchWindow.__popupTabSwitcherPinchClosing?.(event.timeStamp)) return;
    if (isGroupingBusy || Date.now() < suppressAutoCloseUntil) {
      return;
    }
    const selectedTab = store.tabs[store.selectedTabIndex];
    if (selectedTab) {
      switchTo(selectedTab, "modifier_release");
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function onWindowBlur(event: Event): void {
    if (event.target !== window) {
      return;
    }
    debugPopup("window_blur", { reason: "blur" });
    clearMousePosition();
    const generation = openingSession.generation;
    // Let focus settle before distinguishing page loss from an iframe transfer.
    queueMicrotask(() => {
      if (
        isDisposed ||
        generation !== openingSession.generation ||
        isSettingsDemo ||
        document.hasFocus()
      ) {
        debugPopup("close_ignored", {
          reason: isDisposed
            ? "disposed"
            : generation !== openingSession.generation
            ? "stale"
            : isSettingsDemo
            ? "settings"
            : "focus",
        });
        return;
      }
      if (isGroupingBusy) {
        hasDeferredBlur = true;
        debugPopup("close_deferred", { reason: "grouping" });
        return;
      }
      if (focusLossTimeout === undefined) dismissInactivePopup();
      else debugPopup("close_deferred", { reason: "pending" });
    });
  }

  function clearFocusLossTimeout() {
    if (focusLossTimeout !== undefined) {
      window.clearTimeout(focusLossTimeout);
      focusLossTimeout = undefined;
    }
  }

  function onMouseEnterCard() {
    isMouseOverCard = true;
    resetMouseIdleTimeout();
  }

  function onMouseLeaveCard(event: MouseEvent) {
    if (tabContextMenu.state()) return;
    if (actionsToolbar.contains(event.relatedTarget)) return;
    clearPointerSelection();
    if (isGroupingBusy || Date.now() < suppressAutoCloseUntil) {
      // Keep mouse state active during suppression to prevent premature closing
      isMouseOverCard = true;
      resetMouseIdleTimeout();
      return;
    }
    isMouseOverCard = false;
    clearMouseIdleTimeout();
    if (store.isOpen && !store.settings.isStayingOpen && !isGestureOpening) {
      closePopup("pointer_leave");
    }
  }

  function onMouseMoveOnCard() {
    resetMouseIdleTimeout();
  }

  function clearPointerSelection() {
    if (selectionInteraction.clearPointer()) resetManualPreview();
  }

  function resetMouseIdleTimeout() {
    clearMouseIdleTimeout();
    if (
      isDisposed ||
      !store.isOpen ||
      isGroupingBusy ||
      isGestureOpening ||
      tabContextMenu.state()
    ) {
      return;
    }
    mouseIdleTimeout = window.setTimeout(() => {
      if (isMouseOverCard && store.isOpen && !store.settings.isStayingOpen) {
        closePopup("timeout");
      }
    }, MOUSE_IDLE_DURATION);
  }

  function clearMouseIdleTimeout() {
    if (mouseIdleTimeout !== undefined) {
      window.clearTimeout(mouseIdleTimeout);
      mouseIdleTimeout = undefined;
    }
  }

  function suppressAutoClose(duration = 3000) {
    suppressAutoCloseUntil = Date.now() + duration;
  }

  /**
   * PDF 页面里 document 可能拿不到焦点。
   * 这里主动把焦点还给 embed，避免快捷键切换时行为异常。
   * More on this:
   * https://stackoverflow.com/questions/58702747/window-events-with-pdf-document-via-chrome/75570258#75570258
   */
  function fixUnfocusedDocumentInPdfFiles(): () => void {
    if (document.contentType !== "application/pdf") {
      return () => {};
    }
    const pdfElement = document.querySelector<HTMLEmbedElement>(
      'embed[type="application/pdf"]'
    );
    restoreFocus();
    pdfElement?.addEventListener("blur", restoreFocus);

    return () => {
      pdfElement?.removeEventListener("blur", restoreFocus);
    };

    function restoreFocus() {
      if (!isDisposed) {
        pdfElement?.focus();
      }
    }
  }

  function onPreviewHover(tabId: number | undefined, hovered: boolean) {
    if (hovered && !isRankingHoverSuppressed) {
      setPreviewHoveredTabId(tabId);
    } else if (previewHoveredTabId() === tabId) {
      setPreviewHoveredTabId(undefined);
    }
  }

  function onPreviewFocus(tabId: number | undefined, focused: boolean) {
    if (focused) {
      setPreviewFocusedTabId(tabId);
    } else if (previewFocusedTabId() === tabId) {
      setPreviewFocusedTabId(undefined);
    }
  }

  function onTogglePin(tabId: number) {
    suppressAutoClose();
    tabCloseLayout.clearRelay();
    tabCloseLayout.cancelMotion();
    snapshotTabPositions();
    togglePin(tabId);
    queuePresentation("pin_changed");
  }

  function onHoverTab(index: () => number, event: MouseEvent) {
    if (
      !event.isTrusted ||
      event.type !== "mousemove" ||
      !store.isOpen ||
      Boolean(tabContextMenu.state()) ||
      tabCloseLayout.isHolding()
    )
      return;
    if (!store.settings.isHoverSelectingTab) {
      selectionInteraction.keyboard();
      return;
    }
    if (!isHoverSelectionReady || isRankingHoverSuppressed) return;
    batch(() => {
      if (!selectionInteraction.pointer(event)) return;
      const nextIndex = index();
      if (nextIndex !== store.selectedTabIndex)
        decisionTrace.count("pointerSelections");
      selectTabIndex(nextIndex);
    });
  }

  function onCloseTab(tabId: number | undefined, event: MouseEvent) {
    if (!store.isOpen) return;
    if (tabId !== undefined) {
      suppressAutoClose();
      cancelPopupAnimation();
      cancelRowAnimations();
      tabCloseLayout.close(tabId, event, () => {
        removeTab(tabId);
        queuePresentation("tab_removed");
      });
      queueMicrotask(() => {
        if (!isDisposed && store.isOpen) updatePopupPosition();
      });
    }
  }
}
