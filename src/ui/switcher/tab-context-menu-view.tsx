import { createEffect, createSignal, onCleanup } from "solid-js";
import { For, Show } from "solid-js/web";
import { getThemeClasses } from "../theme/apply-theme";
import {
  createTabContextMenu,
  getTabContextMenuPosition,
  getTabContextSubmenuPosition,
} from "./tab-context-menu";

interface IProps {
  menu: ReturnType<typeof createTabContextMenu>;
  isDark: boolean;
  isEnhanced: boolean;
  isAnimated: boolean;
  zoomFactor: number;
}

export function TabContextMenu(props: IProps) {
  let element: HTMLDivElement;
  let main: HTMLDivElement;
  let submenu: HTMLDivElement | undefined;
  let groupsButton: HTMLButtonElement;
  let windowsButton: HTMLButtonElement;
  let frame: number | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let focusSubmenu = false;
  let restoringParentFocus = false;
  let previousView = "main";
  const [position, setPosition] = createSignal<{ left: number; top: number }>();
  const [subPosition, setSubPosition] =
    createSignal<ReturnType<typeof getTabContextSubmenuPosition>>();
  const state = () => props.menu.state()!;

  createEffect(() => {
    const view = state().view;
    state().context;
    state().pending;
    state().error;
    props.zoomFactor;
    if (view !== previousView) {
      previousView = view;
      setSubPosition(undefined);
    }
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const margin = 8 / props.zoomFactor;
      setPosition(
        getTabContextMenuPosition(
          state().point,
          main.getBoundingClientRect(),
          viewport,
          margin
        )
      );
      if (state().view !== "main" && submenu) {
        const trigger =
          state().view === "groups" ? groupsButton : windowsButton;
        setSubPosition(
          getTabContextSubmenuPosition(
            main.getBoundingClientRect(),
            trigger.getBoundingClientRect(),
            submenu.getBoundingClientRect(),
            viewport,
            margin,
            4 / props.zoomFactor
          )
        );
        if (focusSubmenu && !state().pending && document.hasFocus()) {
          focusSubmenu = false;
          (
            submenu.querySelector<HTMLButtonElement>("button:not(:disabled)") ||
            submenu
          ).focus({ preventScroll: true });
        }
      }
      const active = (element.getRootNode() as ShadowRoot).activeElement;
      if (document.hasFocus() && !element.contains(active))
        element.focus({ preventScroll: true });
    });
  });
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(leaveTimer);
  });

  return (
    <div
      ref={element!}
      class="tab-context-menu"
      classList={{
        ...getThemeClasses(
          props.isDark,
          {
            dark: "tab-context-menu_dark",
            enhanced: "tab-context-menu_enhanced",
          },
          props.isEnhanced
        ),
        "tab-context-menu_animated": props.isAnimated,
      }}
      role="menu"
      aria-label="Tab actions"
      aria-busy={state().pending}
      tabindex="-1"
      style={{
        left: `${position()?.left ?? state().point.x}px`,
        top: `${position()?.top ?? state().point.y}px`,
        visibility: position() ? "visible" : "hidden",
      }}
      onKeyDown={onKeyDown}
      onMouseEnter={() => clearTimeout(leaveTimer)}
      onMouseLeave={() => {
        leaveTimer = setTimeout(() => {
          const active = (element.getRootNode() as ShadowRoot).activeElement;
          if (!submenu?.contains(active)) props.menu.back();
        }, 120);
      }}
    >
      <div ref={main!} class="tab-context-menu__panel">
        <button
          type="button"
          role="menuitem"
          class="tab-context-menu__item"
          disabled={state().pending}
          onMouseEnter={props.menu.back}
          onFocus={props.menu.back}
          onClick={() => props.menu.perform("duplicate")}
        >
          <MenuIcon kind="duplicate" />
          <span>Duplicate</span>
        </button>
        <button
          ref={groupsButton!}
          type="button"
          role="menuitem"
          class="tab-context-menu__item"
          classList={{
            "tab-context-menu__item_expanded": state().view === "groups",
          }}
          aria-haspopup="menu"
          aria-expanded={state().view === "groups"}
          disabled={state().pending || state().context?.isPinned}
          title={
            state().context?.isPinned
              ? "Chrome pinned tabs cannot join a group"
              : undefined
          }
          onMouseEnter={() => previewSubmenu("groups")}
          onMouseMove={() => previewSubmenu("groups")}
          onFocus={() => previewSubmenu("groups")}
          onClick={() => openSubmenu("groups", true)}
        >
          <MenuIcon kind="group" />
          <span>Add to group</span>
          <span class="tab-context-menu__arrow" aria-hidden="true">
            ›
          </span>
        </button>
        <Show
          when={
            state().context?.groupId !== undefined &&
            state().context?.groupId !== -1
          }
        >
          <button
            type="button"
            role="menuitem"
            class="tab-context-menu__item"
            disabled={state().pending}
            onMouseEnter={props.menu.back}
            onFocus={props.menu.back}
            onClick={() => props.menu.perform("remove-from-group")}
          >
            <MenuIcon kind="ungroup" />
            <span>Remove from group</span>
          </button>
        </Show>
        <div class="tab-context-menu__separator" role="separator" />
        <button
          ref={windowsButton!}
          type="button"
          role="menuitem"
          class="tab-context-menu__item"
          classList={{
            "tab-context-menu__item_expanded": state().view === "windows",
          }}
          aria-haspopup="menu"
          aria-expanded={state().view === "windows"}
          disabled={state().pending}
          onMouseEnter={() => previewSubmenu("windows")}
          onMouseMove={() => previewSubmenu("windows")}
          onFocus={() => previewSubmenu("windows")}
          onClick={() => openSubmenu("windows")}
        >
          <MenuIcon kind="window" />
          <span>Move to window</span>
          <span class="tab-context-menu__arrow" aria-hidden="true">
            ›
          </span>
        </button>
        <Show when={state().view === "main"}>
          <MenuStatus />
        </Show>
      </div>
      <Show when={state().view !== "main"}>
        <div
          class="tab-context-menu__bridge"
          aria-hidden="true"
          style={{
            left: `${subPosition()?.bridge.left ?? 0}px`,
            top: `${subPosition()?.bridge.top ?? 0}px`,
            width: `${subPosition()?.bridge.width ?? 0}px`,
            height: `${subPosition()?.bridge.height ?? 0}px`,
          }}
        />
        <div
          ref={submenu}
          class="tab-context-menu__panel tab-context-menu__panel_submenu"
          role="menu"
          aria-label={
            state().view === "groups"
              ? "Add tab to group"
              : "Move tab to window"
          }
          tabindex="-1"
          style={{
            left: `${subPosition()?.left ?? 0}px`,
            top: `${subPosition()?.top ?? 0}px`,
            visibility: subPosition() ? "visible" : "hidden",
          }}
        >
          <Show
            when={state().view === "groups"}
            fallback={
              <>
                <button
                  type="button"
                  role="menuitem"
                  class="tab-context-menu__item"
                  disabled={state().pending}
                  onClick={() => props.menu.perform("move-to-window")}
                >
                  <MenuIcon kind="window" />
                  <span>New window</span>
                </button>
                <For each={state().context?.windows || []}>
                  {(destination) => (
                    <button
                      type="button"
                      role="menuitem"
                      class="tab-context-menu__item"
                      disabled={state().pending}
                      title={destination.title}
                      onClick={() =>
                        props.menu.perform(
                          "move-to-existing-window",
                          undefined,
                          destination.id
                        )
                      }
                    >
                      <MenuIcon kind="window" />
                      <span class="tab-context-menu__window">
                        <span>
                          {destination.title || `Window ${destination.id}`}
                        </span>
                        <small>{destination.tabCount} tabs</small>
                      </span>
                    </button>
                  )}
                </For>
                <Show
                  when={
                    !state().pending &&
                    !state().error &&
                    !state().context?.windows?.length
                  }
                >
                  <div class="tab-context-menu__status">
                    No other compatible windows.
                  </div>
                </Show>
              </>
            }
          >
            <Show
              when={state().context?.hasGroupPermission}
              fallback={
                <button
                  type="button"
                  role="menuitem"
                  class="tab-context-menu__item"
                  disabled={state().pending}
                  onClick={() => openSubmenu("groups", true)}
                >
                  <MenuIcon kind="group" />
                  <span>Allow grouping…</span>
                </button>
              }
            >
              <button
                type="button"
                role="menuitem"
                class="tab-context-menu__item"
                disabled={state().pending}
                onClick={() => props.menu.perform("new-group")}
              >
                <MenuIcon kind="group" />
                <span>New group</span>
              </button>
              <For each={state().context?.groups || []}>
                {(group) => (
                  <button
                    type="button"
                    role="menuitem"
                    class="tab-context-menu__item"
                    disabled={
                      state().pending || group.id === state().context?.groupId
                    }
                    onClick={() => props.menu.perform("add-to-group", group.id)}
                  >
                    <span
                      class="tab-context-menu__groupColor"
                      data-color={group.color}
                    />
                    <span>{group.title || "Unnamed group"}</span>
                  </button>
                )}
              </For>
            </Show>
          </Show>
          <MenuStatus />
        </div>
      </Show>
    </div>
  );

  function MenuStatus() {
    return (
      <>
        <Show when={state().pending}>
          <div class="tab-context-menu__status" role="status">
            Please wait…
          </div>
        </Show>
        <Show when={state().error}>
          <div class="tab-context-menu__status" role="alert">
            {state().error}
          </div>
          <button
            type="button"
            role="menuitem"
            class="tab-context-menu__item"
            onClick={() =>
              state().view === "groups" && !state().context?.hasGroupPermission
                ? openSubmenu("groups", true)
                : props.menu.retry()
            }
          >
            <span>Try again</span>
          </button>
        </Show>
      </>
    );
  }

  function previewSubmenu(view: "groups" | "windows") {
    if (restoringParentFocus) return;
    focusSubmenu = false;
    if (view === "groups") props.menu.groups(false);
    else props.menu.windows();
  }

  function openSubmenu(view: "groups" | "windows", requestPermission = false) {
    focusSubmenu = true;
    if (view === "groups") props.menu.groups(requestPermission);
    else props.menu.windows();
    // Hover can open the same panel already, without another reactive update.
    queueMicrotask(() => {
      if (
        !element.isConnected ||
        state().view !== view ||
        state().pending ||
        !document.hasFocus()
      )
        return;
      const button = submenu?.querySelector<HTMLButtonElement>(
        "button:not(:disabled)"
      );
      if (button && subPosition()) {
        focusSubmenu = false;
        button.focus({ preventScroll: true });
      }
    });
  }

  function onKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      return;
    }
    const active = (element.getRootNode() as ShadowRoot).activeElement;
    const inSubmenu = Boolean(submenu?.contains(active));
    if (event.key === "ArrowLeft" && state().view !== "main") {
      event.preventDefault();
      const trigger = state().view === "groups" ? groupsButton : windowsButton;
      restoringParentFocus = true;
      props.menu.back();
      trigger.focus({ preventScroll: true });
      restoringParentFocus = false;
      return;
    }
    if (event.key === "ArrowRight" && !inSubmenu) {
      if (active === groupsButton || active === windowsButton) {
        event.preventDefault();
        openSubmenu(active === groupsButton ? "groups" : "windows");
      }
      return;
    }
    const panel = inSubmenu ? submenu! : main;
    const buttons = [
      ...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    ];
    if (!buttons.length) {
      if (["Tab", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
        event.preventDefault();
      return;
    }
    const index = buttons.indexOf(active as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = (index + 1) % buttons.length;
        break;
      case "ArrowUp":
        next =
          index < 0
            ? buttons.length - 1
            : (index + buttons.length - 1) % buttons.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = buttons.length - 1;
        break;
      case "Tab":
        next =
          index < 0
            ? event.shiftKey
              ? buttons.length - 1
              : 0
            : (index + (event.shiftKey ? buttons.length - 1 : 1)) %
              buttons.length;
        break;
      default:
        return;
    }
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
  }
}

function MenuIcon(props: {
  kind: "duplicate" | "group" | "ungroup" | "window";
}) {
  const paths = {
    duplicate: "M6 5H12V12H6ZM3 9V2H10",
    group: "M2 4H6L7.5 5.5H14V12H2ZM8 7V10M6.5 8.5H9.5",
    ungroup: "M2 4H6L7.5 5.5H14V12H2ZM6.5 8.5H9.5",
    window: "M2 3H14V13H2ZM2 6H14",
  };
  return (
    <svg
      class="tab-context-menu__icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={paths[props.kind]} />
    </svg>
  );
}
