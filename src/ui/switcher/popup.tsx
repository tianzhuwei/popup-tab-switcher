import { For, render, Show } from "solid-js/web";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
} from "solid-js";
import styles from "./popup.scss";
import {
  contentScriptStarted,
  contentScriptStopped,
  closeTabPreview,
  createTab,
  getSmartRankingUpdate,
  handleMessage,
  IPopupPoint,
  Message,
  sendMessageAndGetResponse,
  switchTab,
} from "../../platform/messaging/messages-legacy";
import { log } from "../../platform/logging/logger";
import { createPopupStore } from "./popup-store";
import { PopupTab } from "./popup-tab";
import { PopupSelection } from "./popup-selection";
import { WebsiteGrouping } from "./website-grouping";
import { TabPreview } from "../preview/tab-preview";
import { createTabCloseLayout } from "./tab-close-layout";
import uuid from "../../platform/uuid";
import { SelectionAndFocus } from "./selection-and-focus";
import { createThemeMode } from "../theme/use-theme-mode";
import { getMinimumTabHeight } from "../../modules/settings/settings";
import { IPinchWindow } from "../../modules/switcher/pinch-gesture";

type ITab = chrome.tabs.Tab;

interface IProps {
  element: HTMLElement;
}

interface IRankingOpening {
  id: string;
  startedAt: number;
  locked: boolean;
  updateRequested: boolean;
  updateApplied: boolean;
  ignoreLayoutScroll: boolean;
}

function Popup({ element }: IProps) {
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
  let isGestureOpening = false;
  const pinchWindow = window as IPinchWindow;
  const pinchPopup = {
    isOpen: (): boolean => isPopupReady() && store.isOpen && !isSettingsDemo,
    cancel: (): void => {
      if (pinchPopup.isOpen()) closePopup();
    },
  };
  // Resolves the effective theme (auto follows the OS, or a manual choice).
  const isDark = createThemeMode(() => store.settings.themeMode);
  const [isVisible, setIsVisible] = createSignal(false);
  const [interactionMode, setInteractionMode] = createSignal<
    "tabs" | "footer" | "closing"
  >("tabs");
  const [previewHoveredTabId, setPreviewHoveredTabId] = createSignal<number>();
  const [previewFocusedTabId, setPreviewFocusedTabId] = createSignal<number>();
  const [previewSessionRevision, setPreviewSessionRevision] = createSignal(0);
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
  let popupTransition = 0;
  let closeWithoutAnimation = false;
  let isDisposed = false;
  let popupRequestGeneration = 0;
  let pendingPopupRequests = Promise.resolve();
  let rankingOpening: IRankingOpening | undefined;
  let rankingAnimationFrame: number | undefined;
  let rankingOpeningFrame: number | undefined;
  const rankingAnimations = new Set<Animation>();
  let isRankingHoverSuppressed = false;
  let lastPointerPosition: { x: number; y: number } | undefined;
  // Stores the last active element before the popup was opened.
  const selectionAndFocus = new SelectionAndFocus();
  let cleanUpListeners = () => {};

  // Mouse hover state tracking
  let isMouseOverCard = false;
  let mouseIdleTimeout: number | undefined;
  const MOUSE_IDLE_DURATION = 3000;
  let suppressAutoCloseUntil = 0;
  let isGroupingBusy = false;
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
    isProtected,
    onCloseStart: () => {
      setInteractionMode("closing");
      resetManualPreview();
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
    pinchWindow.__popupTabSwitcherPinchPopup = pinchPopup;
    reducedMotion.addEventListener("change", onMotionPreferenceChange);
    notifyLifecycle(contentScriptStarted());
  });

  onCleanup(() => {
    log(`[stop switcher]`);
    isDisposed = true;
    if (pinchWindow.__popupTabSwitcherPinchPopup === pinchPopup)
      delete pinchWindow.__popupTabSwitcherPinchPopup;
    popupRequestGeneration += 1;
    pendingPopupRequests = Promise.resolve();
    rankingOpening = undefined;
    cancelRankingMotion();
    cancelRankingOpeningFrame();
    popupTransition += 1;
    cancelPopupAnimation();
    cancelRowAnimations();
    tabCloseLayout.reset();
    reducedMotion.removeEventListener("change", onMotionPreferenceChange);
    cleanUpListeners();
    clearMouseIdleTimeout();
    clearFocusLossTimeout();
    restorePageSelection();
    notifyLifecycle(contentScriptStopped());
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

  return (
    <>
      <style>{styles}</style>
      <Show when={isVisible()}>
        <div
          class="overlay"
          style={{ "pointer-events": store.isOpen ? "auto" : "none" }}
        >
          <div
            class="card"
            classList={{
              card_dark: isDark(),
              card_enhanced: store.settings.isVisualEffectsEnabled,
            }}
            onMouseEnter={onMouseEnterCard}
            onMouseLeave={onMouseLeaveCard}
            onMouseMove={onMouseMoveOnCard}
          >
            <div class="card__tabs" ref={observeTabViewport}>
              <div
                class="card__tabList"
                style={{
                  "--protected-count": String(protectedTabCount()),
                  "--candidate-count": String(
                    store.tabs.length - protectedTabCount()
                  ),
                }}
              >
                <Show when={protectedTabCount() > 0}>
                  <div
                    class="card__sectionSurface card__sectionSurface_fixed"
                    aria-hidden="true"
                  />
                </Show>
                <Show when={store.tabs.length > protectedTabCount()}>
                  <div
                    class="card__sectionSurface card__sectionSurface_candidates"
                    classList={{
                      card__sectionSurface_afterFixed: protectedTabCount() > 0,
                    }}
                    aria-hidden="true"
                  />
                </Show>
                <Show when={store.tabs.length > 0}>
                  <PopupSelection
                    isActive={store.isOpen && interactionMode() === "tabs"}
                    isMotionEnabled={isMotionEnabled()}
                    selectedTabId={store.tabs[store.selectedTabIndex]?.id}
                    selectedTabIndex={store.selectedTabIndex}
                    protectedTabCount={protectedTabCount()}
                    tabOrder={tabOrder()}
                    zoomFactor={store.zoomFactor}
                  />
                </Show>
                <For each={store.tabs}>
                  {(tab, index) => (
                    <PopupTab
                      tab={tab}
                      isSelected={
                        interactionMode() === "tabs" &&
                        index() === store.selectedTabIndex
                      }
                      isActive={store.isOpen}
                      isReducedMotion={isReducedMotion()}
                      isPinned={isPinned(tab.id!)}
                      isGroupStart={
                        protectedTabCount() > 0 &&
                        index() === protectedTabCount()
                      }
                      probability={store.tabProbabilities[String(tab.id)]}
                      hasPreview={
                        isManualPreviewEnabled() &&
                        tab.id !== undefined &&
                        store.tabPreviewIds.includes(tab.id)
                      }
                      onPreviewHover={(hovered) => {
                        if (hovered && !isRankingHoverSuppressed) {
                          setPreviewHoveredTabId(tab.id);
                        } else if (previewHoveredTabId() === tab.id) {
                          setPreviewHoveredTabId(undefined);
                        }
                      }}
                      onPreviewFocus={(focused) => {
                        if (focused) {
                          setPreviewFocusedTabId(tab.id);
                        } else if (previewFocusedTabId() === tab.id) {
                          setPreviewFocusedTabId(undefined);
                        }
                      }}
                      onTogglePin={() => {
                        suppressAutoClose();
                        tabCloseLayout.clearRelay();
                        tabCloseLayout.cancelMotion();
                        snapshotTabPositions();
                        togglePin(tab.id!);
                      }}
                      onHover={() => {
                        if (tabCloseLayout.isHolding()) return;
                        batch(() => {
                          if (
                            store.settings.isHoverSelectingTab &&
                            isHoverSelectionReady &&
                            !isRankingHoverSuppressed
                          ) {
                            selectTabIndex(index());
                          }
                          setInteractionMode("tabs");
                        });
                      }}
                      onClose={(event) => {
                        const tabId = tab.id;
                        if (tabId !== undefined) {
                          suppressAutoClose();
                          cancelPopupAnimation();
                          cancelRowAnimations();
                          tabCloseLayout.close(tabId, event, () =>
                            removeTab(tabId)
                          );
                        }
                      }}
                      onClick={() => {
                        switchTo(tab);
                      }}
                      textScrollSpeed={store.settings.textScrollSpeed}
                      textScrollDelay={store.settings.textScrollDelay}
                    />
                  )}
                </For>
              </div>
            </div>
            <div
              class="card__footer"
              classList={{
                card__footer_empty: store.tabs.length === 0,
              }}
              onMouseEnter={onFooterInteraction}
              onMouseMove={onFooterInteraction}
              onFocusIn={onFooterInteraction}
            >
              <div class="card__footerActions">
                <button
                  type="button"
                  class="card__actionButton"
                  title="New tab"
                  aria-label="New tab"
                  onClick={openNewTab}
                >
                  <svg
                    class="card__actionIcon"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M8 3V13M3 8H13"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
                <WebsiteGrouping
                  isOpen={store.isOpen && !isSettingsDemo}
                  onBusyChange={setGroupingBusy}
                />
              </div>
            </div>
          </div>
          <Show when={store.isOpen && store.settings.isTabPreviewEnabled}>
            <TabPreview
              element={element}
              tab={previewTab()}
              zoomFactor={store.zoomFactor}
              isDark={isDark()}
              isEnhanced={store.settings.isVisualEffectsEnabled}
              isAnimated={isMotionEnabled()}
              sessionRevision={previewSessionRevision()}
            />
          </Show>
        </div>
      </Show>
    </>
  );

  // NOTE:
  //  Placing functions after the return statement divides the code in two distinct parts:
  //  - Synchronous part that creates the component.
  //  - Asynchronous part that handles changes during the component lifecycle.
  //  By placing the structure and sync logic of at the start and all
  //  minor details like event handlers at the end we achieve better clarity.

  function observeTabViewport(viewport: HTMLDivElement) {
    const observer = new ResizeObserver(([entry]) => {
      // A non-overlay scrollbar reserves space that the footer must also leave.
      viewport.parentElement?.style.setProperty(
        "--popup-list-width",
        `${entry.contentRect.width}px`
      );
    });
    observer.observe(viewport);
    onCleanup(() => observer.disconnect());
  }

  function notifyLifecycle(
    message:
      | ReturnType<typeof contentScriptStarted>
      | ReturnType<typeof contentScriptStopped>
      | ReturnType<typeof closeTabPreview>
  ): void {
    try {
      void chrome.runtime.sendMessage(message).catch((error) => {
        log("[Popup lifecycle notification unavailable]", error);
      });
    } catch (error) {
      // A replaced extension's isolated world can outlive its runtime context.
      log("[Popup lifecycle notification unavailable]", error);
    }
  }

  function isPopupReady(): boolean {
    return element.isConnected && !isDisposed;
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
    const footerHeight = store.tabs.length ? 32 : 28;
    // Each list surface has 4px padding above and below; the toolbar has a 6px gap.
    const groupSpacing = store.tabs.length
      ? 14 +
        (protectedTabCount() > 0 && protectedTabCount() < store.tabs.length
          ? 16
          : 0)
      : 0;
    // Card padding is 8px above and 4px below, with two 1px borders.
    const maxPopupHeight =
      visibleTabCount * rowHeight + footerHeight + 14 + groupSpacing;
    const popupBorderRadius = 16;
    const tabHorizontalPadding = 12;
    element.style.setProperty("--popup-unit", `${1 / zoomFactor}px`);
    element.style.setProperty(
      "--popup-footer-height",
      `${footerHeight / zoomFactor}px`
    );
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
    if (!card) {
      return;
    }
    // Closing keeps the actual hit boxes anchored for the rest of this opening.
    if (tabCloseLayout.applyPosition()) return;
    if (store.settings.popupPosition !== "mouse" || !popupAnchor) {
      card.style.removeProperty("position");
      card.style.removeProperty("left");
      card.style.removeProperty("top");
      cardPosition = undefined;
      return;
    }
    const margin = 20 / store.zoomFactor;
    const gap = 12 / store.zoomFactor;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    if (!cardPosition) {
      const selectedTab = card.querySelector<HTMLElement>(".tab_selected");
      const cardRect = card.getBoundingClientRect();
      const selectedRect = selectedTab?.getBoundingClientRect();
      const rowOffset = selectedRect
        ? selectedRect.top - cardRect.top + selectedRect.height / 2
        : height / 2;
      cardPosition = {
        left:
          popupAnchor.x + gap + width <= window.innerWidth - margin
            ? popupAnchor.x + gap
            : popupAnchor.x - gap - width,
        top: popupAnchor.y - rowOffset,
      };
    }
    // Keep this opening's position stable as the selection and pointer move.
    cardPosition.left = Math.max(
      margin,
      Math.min(cardPosition.left, window.innerWidth - width - margin)
    );
    cardPosition.top = Math.max(
      margin,
      Math.min(cardPosition.top, window.innerHeight - height - margin)
    );
    card.style.position = "absolute";
    card.style.left = `${cardPosition.left}px`;
    card.style.top = `${cardPosition.top}px`;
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
      setInteractionMode("tabs");
      closeWithoutAnimation = false;
      popupAnchor =
        store.settings.popupPosition === "mouse" &&
        mousePosition &&
        document.hasFocus() &&
        !document.pointerLockElement &&
        mousePosition.x >= 0 &&
        mousePosition.x < window.innerWidth &&
        mousePosition.y >= 0 &&
        mousePosition.y < window.innerHeight
          ? { ...mousePosition }
          : undefined;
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
        const animation = cardElement.animate(
          [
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
          ],
          { duration: 320, easing: "linear" }
        );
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
      animation.onfinish = () => {
        if (!isDisposed && transition === popupTransition) {
          hideOverlay();
        }
      };
    } else {
      hideOverlay();
    }
  }

  function cancelPopupAnimation() {
    if (popupAnimation) {
      popupAnimation.onfinish = null;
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
      if (rankingOpening === opening) opening.ignoreLayoutScroll = false;
    });
  }

  function lockRankingOrder() {
    if (!rankingOpening || rankingOpening.locked) return;
    rankingOpening.locked = true;
    rankingOpening.ignoreLayoutScroll = false;
    cancelRankingMotion();
    cancelRankingOpeningFrame();
  }

  function requestRankingUpdate(opening: IRankingOpening) {
    if (opening.updateRequested) return;
    opening.updateRequested = true;
    void sendMessageAndGetResponse(getSmartRankingUpdate(opening.id))
      .then((update) => {
        if (
          !update ||
          update.popupId !== opening.id ||
          rankingOpening !== opening ||
          opening.locked ||
          opening.updateApplied ||
          isDisposed ||
          !store.isOpen
        )
          return;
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
          return;
        }
        opening.updateApplied = true;
        // Existing preview tokens only cover the original rows.
        setPreviewSessionRevision((value) => value + 1);
        if (isReducedMotion()) return;
        rankingAnimationFrame = requestAnimationFrame(() => {
          rankingAnimationFrame = undefined;
          if (
            rankingOpening !== opening ||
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
    cancelPopupAnimation();
    setIsVisible(false);
    element.style.display = "none";
  }

  function onMotionPreferenceChange(event: MediaQueryListEvent) {
    setIsReducedMotion(event.matches);
  }

  async function onWindowResize() {
    const generation = popupRequestGeneration;
    const isCurrent = () =>
      isPopupReady() && generation === popupRequestGeneration && store.isOpen;
    if (isCurrent()) {
      tabCloseLayout.reset();
      try {
        await syncStoreWithBackground(isCurrent, rankingOpening?.id);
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

  function closePopup() {
    delete pinchWindow.__popupTabSwitcherPinchRequest;
    // Invalidate the whole opening cycle, including requests still waiting to sync.
    popupRequestGeneration += 1;
    pendingPopupRequests = Promise.resolve();
    rankingOpening = undefined;
    cancelRankingMotion();
    cancelRankingOpeningFrame();
    tabCloseLayout.reset();
    isRankingHoverSuppressed = false;
    isSettingsDemo = false;
    isGestureOpening = false;
    hasDeferredBlur = false;
    clearFocusLossTimeout();
    resetManualPreview();
    if (!isDisposed) {
      closeStorePopup();
      notifyLifecycle(closeTabPreview());
    }
  }

  function dismissInactivePopup() {
    clearMousePosition();
    if (isDisposed || (!store.isOpen && !rankingOpening && !isVisible()))
      return;
    // Do not restore page focus or wait for an animation in a hidden document.
    selectionAndFocus.resetState();
    closeWithoutAnimation = true;
    closePopup();
    hideOverlay();
  }

  function resetManualPreview() {
    setPreviewHoveredTabId(undefined);
    setPreviewFocusedTabId(undefined);
  }

  function requestPopup(
    increment?: number,
    gesturePoint?: IPopupPoint,
    gestureRequestId?: string
  ) {
    if (!isPopupReady() || document.hidden) return Promise.resolve();
    const isGesture = gesturePoint !== undefined;
    if (isGesture && store.isOpen) return Promise.resolve();
    if (increment !== undefined && store.isOpen && isGestureOpening) {
      // A real shortcut immediately resumes its usual modifier-release behavior.
      isGestureOpening = false;
      if (isMouseOverCard) resetMouseIdleTimeout();
    }
    const previousOpening = rankingOpening;
    const opening = previousOpening || {
      id: uuid(),
      startedAt: performance.now(),
      locked: false,
      updateRequested: false,
      updateApplied: false,
      ignoreLayoutScroll: false,
    };
    rankingOpening = opening;
    if (!previousOpening) isRankingHoverSuppressed = true;
    if (previousOpening && increment !== undefined) lockRankingOrder();
    const generation = popupRequestGeneration;
    const isCurrent = () =>
      isPopupReady() &&
      !document.hidden &&
      generation === popupRequestGeneration &&
      rankingOpening === opening &&
      (!isGesture ||
        pinchWindow.__popupTabSwitcherPinchRequest === gestureRequestId);
    // Preserve every repeat in arrival order, rather than replacing earlier requests.
    const request = pendingPopupRequests.then(async () => {
      if (!isCurrent() || (isGesture && store.isOpen)) {
        return;
      }
      isSettingsDemo = increment === undefined && !isGesture;
      const wasOpen = store.isOpen;
      const model = await syncStoreWithBackground(isCurrent, opening.id);
      if (!model || !isCurrent()) {
        return;
      }
      if (
        isGesture &&
        (!model.settings.isPinchGestureEnabled || !document.hasFocus())
      )
        return;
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
          setInteractionMode("tabs");
        });
      }
      if (!wasOpen) ignoreRankingLayoutScroll(opening);
      openPopup();
      if (isGesture) clearMouseIdleTimeout();
      else if (wasGestureOpening && isMouseOverCard) resetMouseIdleTimeout();
      if (!wasOpen && !isSettingsDemo && model.rankingPending)
        requestRankingUpdate(opening);
    });
    // A failed request must not prevent later shortcuts from being processed.
    pendingPopupRequests = request.catch(() => {});
    return request;
  }

  function switchTo(selectedTab: ITab) {
    chrome.runtime.sendMessage(switchTab(selectedTab));
    closeWithoutAnimation = true;
    closePopup();
  }

  function openNewTab() {
    chrome.runtime.sendMessage(createTab());
    closeWithoutAnimation = true;
    closePopup();
  }

  function setGroupingBusy(busy: boolean) {
    isGroupingBusy = busy;
    clearMouseIdleTimeout();
    clearFocusLossTimeout();
    if (busy) hasDeferredBlur = false;
    if (!busy && !isDisposed && store.isOpen) {
      suppressAutoClose();
      resetMouseIdleTimeout();
      if (hasDeferredBlur) {
        hasDeferredBlur = false;
        const generation = popupRequestGeneration;
        // Give the permission dialog one chance to return focus to the page.
        focusLossTimeout = window.setTimeout(() => {
          focusLossTimeout = undefined;
          if (
            !isDisposed &&
            generation === popupRequestGeneration &&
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

  function onFooterInteraction() {
    setInteractionMode("footer");
    resetManualPreview();
  }

  function selectFromKeyboard(increment: number) {
    tabCloseLayout.clearRelay();
    tabCloseLayout.cancelMotion();
    batch(() => {
      selectNextTab(increment);
      setInteractionMode("tabs");
    });
  }

  function setUpListeners() {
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

    const messageListener = handleMessage({
      [Message.ProbePopup]: async () => isPopupReady(),
      [Message.DEMO_SETTINGS]: () => requestPopup(),
      [Message.CLOSE_POPUP]: closePopup,
      // The lightweight gesture script handles this notification.
      [Message.SetPinchGestureState]: () => {},
      [Message.SELECT_TAB]: ({ increment }) => requestPopup(increment),
      [Message.ShowPopupFromGesture]: async ({ point, requestId }) => {
        if (
          !isPopupReady() ||
          typeof requestId !== "string" ||
          pinchWindow.__popupTabSwitcherPinchRequest !== requestId
        )
          return false;
        await requestPopup(undefined, point, requestId);
        return isPopupReady() && store.isOpen;
      },
    });
    chrome.runtime.onMessage.addListener(messageListener);

    const disposeFixUnfocusedDocumentInPdfFiles =
      fixUnfocusedDocumentInPdfFiles();

    return () => {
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
        chrome.runtime.onMessage.removeListener(messageListener);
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
    if (event.isTrusted && event.type === "wheel") {
      tabCloseLayout.clearRelay();
      tabCloseLayout.cancelMotion();
    }
    if (
      event.isTrusted &&
      rankingOpening &&
      event.timeStamp >= rankingOpening.startedAt
    ) {
      lockRankingOrder();
    }
  }

  function onRankingScroll(event: Event) {
    if (tabCloseLayout.isAdjustingScroll()) return;
    tabCloseLayout.clearRelay();
    tabCloseLayout.cancelMotion();
    // Initial focus and row replacement can scroll without a user gesture.
    // Wheel, pointer and key input still lock immediately during this frame.
    if (!rankingOpening?.ignoreLayoutScroll) onRankingInteraction(event);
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
    }
  }

  function clearMousePosition() {
    mousePosition = undefined;
  }

  function onVisibilityChange() {
    clearMousePosition();
    if (document.hidden) dismissInactivePopup();
  }

  function onOverlayClick(event: MouseEvent) {
    if (tabCloseLayout.blocksClick(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const cardElement = element.shadowRoot?.querySelector(".card");
    if (cardElement && event.composedPath().includes(cardElement)) {
      return;
    }
    if (event.target === element) {
      closePopup();
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isDisposed) {
      return;
    }
    onRankingInteraction(event);
    if (!store.isOpen) {
      if (event.key === "Escape") {
        closePopup();
      }
      return;
    }
    const handlers: { [key: string]: () => void } = {
      Escape: () => closePopup(),
      Enter: () => {
        if (interactionMode() !== "tabs") return;
        const selectedTab = store.tabs[store.selectedTabIndex];
        if (selectedTab) {
          switchTo(selectedTab);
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
      onFooterInteraction();
      if (!event.repeat && !actionButton.disabled) actionButton.click();
      return;
    }
    const isPreviewButton = event
      .composedPath()
      .some(
        (target) =>
          target instanceof HTMLElement &&
          target.classList.contains("tab__previewButton")
      );
    if (isPreviewButton && (event.key === "Enter" || isPlainSpace)) {
      event.preventDefault();
      event.stopPropagation();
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
    if (
      !store.isOpen ||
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
    if (["Alt", "Control", "Meta"].includes(event.key)) {
      const selectedTab = store.tabs[store.selectedTabIndex];
      if (selectedTab) {
        switchTo(selectedTab);
      }
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onWindowBlur(event: Event): void {
    if (event.target !== window) {
      return;
    }
    clearMousePosition();
    const generation = popupRequestGeneration;
    // Let focus settle before distinguishing page loss from an iframe transfer.
    queueMicrotask(() => {
      if (
        isDisposed ||
        generation !== popupRequestGeneration ||
        isSettingsDemo ||
        document.hasFocus()
      )
        return;
      if (isGroupingBusy) {
        hasDeferredBlur = true;
        return;
      }
      if (focusLossTimeout === undefined) dismissInactivePopup();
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

  function onMouseLeaveCard() {
    if (isGroupingBusy || Date.now() < suppressAutoCloseUntil) {
      // Keep mouse state active during suppression to prevent premature closing
      isMouseOverCard = true;
      resetMouseIdleTimeout();
      return;
    }
    isMouseOverCard = false;
    clearMouseIdleTimeout();
    if (store.isOpen && !store.settings.isStayingOpen && !isGestureOpening) {
      closePopup();
    }
  }

  function onMouseMoveOnCard() {
    resetMouseIdleTimeout();
  }

  function resetMouseIdleTimeout() {
    clearMouseIdleTimeout();
    if (isDisposed || !store.isOpen || isGroupingBusy || isGestureOpening) {
      return;
    }
    mouseIdleTimeout = window.setTimeout(() => {
      if (isMouseOverCard && store.isOpen && !store.settings.isStayingOpen) {
        closePopup();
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
}

class PopupTabSwitcherElement extends HTMLElement {
  shadowRoot: ShadowRoot;

  /**
   * Removes the SolidJS element from the DOM.
   */
  private disposeRoot: (() => void) | undefined;

  /**
   * Stops listening to the disconnection of the element from the DOM.
   */
  private disposeDisconnectionListener: (() => void) | undefined;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  /**
   * Fires when the custom element is disconnected from the DOM.
   */
  disconnectedCallback() {
    log("[disconnectedCallback]");
    const disposeDisconnectionListener = this.disposeDisconnectionListener;
    const disposeRoot = this.disposeRoot;
    this.disposeDisconnectionListener = undefined;
    this.disposeRoot = undefined;
    disposeDisconnectionListener?.();
    disposeRoot?.();
  }

  /**
   * Fires when the custom element is connected to the DOM.
   */
  connectedCallback() {
    if (this.disposeRoot || !this.isConnected) return;
    try {
      if (!chrome.runtime?.id) return;
    } catch {
      return;
    }
    this.disposeDisconnectionListener = this.initDisconnectionListener();
    // We can't render instantly in the constructor because the custom element
    // should not have properties before it is created.
    this.disposeRoot = render(() => <Popup element={this} />, this.shadowRoot);
  }

  /**
   * Safety measure that tracks the disconnection of the element from the DOM, even in cases when
   * the `disconnectedCallback` is not called. It happens when the element is removed from the DOM
   * by the external script. The external script is a script that was not injected by the extension.
   * It may be:
   * - a page script that already exists on the page.
   * - another extension. Including the different version of the Popup Tab Switcher extension.
   */
  initDisconnectionListener(): () => void {
    const observer = new MutationObserver(() => {
      if (!this.isConnected) {
        this.disconnectedCallback();
      }
    });

    // Watch attachment boundaries, without scanning a page's changing subtree.
    observer.observe(document, { childList: true });
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true });
    }
    if (document.body) observer.observe(document.body, { childList: true });

    return () => {
      observer.disconnect();
    };
  }
}

export function initPopupTabSwitcher(): void {
  if (!document.body) throw new Error("Popup document body is not ready");
  const id = "popup-tab-switcher";
  const existingEl = document.getElementById(id);
  if (existingEl) {
    existingEl.remove();
  }
  // NOTE:
  // Registered custom element can't use the same name in a subsequent registration
  // using define() method. That is why we need to generate a new name by mixing
  // a random number to it.
  const name = `${id}-${uuid()}`;
  customElements.define(name, PopupTabSwitcherElement);
  const tabSwitcherElement = document.createElement(name);
  tabSwitcherElement.id = id;
  document.body.append(tabSwitcherElement);
}
