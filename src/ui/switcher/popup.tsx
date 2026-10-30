import { For, Show } from "solid-js/web";
import styles from "./popup.scss";
import { PopupTab } from "./popup-tab";
import { PopupSelection } from "./popup-selection";
import { WebsiteGrouping } from "./website-grouping";
import { TabContextMenu } from "./tab-context-menu-view";
import { TabPreview } from "../preview/tab-preview";
import { getThemeClasses } from "../theme/apply-theme";
import { createPopupController } from "./controller";

interface IProps {
  element: HTMLElement;
  onReady?: (check: () => boolean) => void;
}

export function Popup({ element, onReady }: IProps) {
  const {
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
    isSettingsDemo,
  } = createPopupController(element, onReady);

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
            classList={getThemeClasses(
              isDark(),
              { dark: "card_dark", enhanced: "card_enhanced" },
              store.settings.isVisualEffectsEnabled
            )}
            onMouseEnter={onMouseEnterCard}
            onMouseLeave={onMouseLeaveCard}
            onMouseMove={onMouseMoveOnCard}
          >
            <div class="card__tabs">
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
                    isPointerSelection={isPointerSelection()}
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
                      isContextTarget={tabContextMenu.state()?.tabId === tab.id}
                      isPointerSelection={isPointerSelection()}
                      isReducedMotion={isReducedMotion()}
                      isPinned={isPinned(tab.id!)}
                      isGroupStart={
                        protectedTabCount() > 0 &&
                        index() === protectedTabCount()
                      }
                      probability={
                        index() < protectedTabCount()
                          ? undefined
                          : store.tabProbabilities[String(tab.id)]
                      }
                      hasPreview={
                        isManualPreviewEnabled() &&
                        tab.id !== undefined &&
                        store.tabPreviewIds.includes(tab.id)
                      }
                      onPreviewHover={(hovered) =>
                        onPreviewHover(tab.id, hovered)
                      }
                      onPreviewFocus={(focused) =>
                        onPreviewFocus(tab.id, focused)
                      }
                      onTogglePin={() => onTogglePin(tab.id!)}
                      onHover={(event) => onHoverTab(index, event)}
                      onClose={(event) => onCloseTab(tab.id, event)}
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
          </div>
          <div
            class="popup-actions__bridge"
            aria-hidden="true"
            onMouseEnter={() => {
              onMouseEnterCard();
              onActionsInteraction();
            }}
            onMouseLeave={onMouseLeaveCard}
            onMouseMove={() => {
              onMouseMoveOnCard();
              onActionsInteraction();
            }}
          />
          <div
            ref={observeActionsToolbar}
            class="popup-actions"
            classList={getThemeClasses(
              isDark(),
              {
                dark: "popup-actions_dark",
                enhanced: "popup-actions_enhanced",
              },
              store.settings.isVisualEffectsEnabled
            )}
            role="toolbar"
            aria-label="Tab actions"
            aria-orientation="vertical"
            onMouseEnter={() => {
              onMouseEnterCard();
              onActionsInteraction();
            }}
            onMouseLeave={onMouseLeaveCard}
            onMouseMove={() => {
              onMouseMoveOnCard();
              onActionsInteraction();
            }}
            onFocusIn={onActionsInteraction}
          >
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
              isOpen={store.isOpen && !isSettingsDemo()}
              onBusyChange={setGroupingBusy}
              onAction={onGroupingAction}
            />
          </div>
          <Show when={Boolean(tabContextMenu.state())}>
            <TabContextMenu
              menu={tabContextMenu}
              isDark={isDark()}
              isEnhanced={store.settings.isVisualEffectsEnabled}
              isAnimated={isMotionEnabled()}
              zoomFactor={store.zoomFactor}
            />
          </Show>
          <Show when={store.isOpen && store.settings.isTabPreviewEnabled}>
            <TabPreview
              element={element}
              tab={previewTab()}
              zoomFactor={store.zoomFactor}
              isDark={isDark()}
              isEnhanced={store.settings.isVisualEffectsEnabled}
              isAnimated={isMotionEnabled()}
              sessionRevision={previewSessionRevision()}
              layoutRevision={popupLayoutRevision()}
            />
          </Show>
        </div>
      </Show>
    </>
  );
}
