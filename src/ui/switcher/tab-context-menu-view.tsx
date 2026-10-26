import { createEffect, createSignal, onCleanup } from "solid-js";
import { For, Show } from "solid-js/web";
import { getThemeClasses } from "../theme/apply-theme";
import {
  createTabContextMenu,
  getTabContextMenuPosition,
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
  let frame: number | undefined;
  const [position, setPosition] = createSignal<{ left: number; top: number }>();
  const state = () => props.menu.state()!;

  createEffect(() => {
    state();
    props.zoomFactor;
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const rect = element.getBoundingClientRect();
      setPosition(
        getTabContextMenuPosition(
          state().point,
          rect,
          { width: window.innerWidth, height: window.innerHeight },
          8 / props.zoomFactor
        )
      );
      const active = (element.getRootNode() as ShadowRoot).activeElement;
      if (document.hasFocus() && !element.contains(active))
        element.focus({ preventScroll: true });
    });
  });
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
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
      aria-label={state().view === "main" ? "Tab actions" : "Add tab to group"}
      aria-busy={state().pending}
      tabindex="-1"
      style={{
        left: `${position()?.left ?? state().point.x}px`,
        top: `${position()?.top ?? state().point.y}px`,
        visibility: position() ? "visible" : "hidden",
      }}
      onKeyDown={onKeyDown}
    >
      <Show
        when={state().view === "main"}
        fallback={
          <>
            <button
              type="button"
              role="menuitem"
              class="tab-context-menu__item"
              disabled={state().pending}
              onClick={props.menu.back}
            >
              <MenuIcon kind="back" />
              <span>Back</span>
            </button>
            <div class="tab-context-menu__separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="tab-context-menu__item"
              disabled={state().pending || !state().context?.hasGroupPermission}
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
            <Show
              when={
                !state().pending &&
                !state().error &&
                !state().context?.groups.length
              }
            >
              <div class="tab-context-menu__status">
                No existing groups in this window.
              </div>
            </Show>
          </>
        }
      >
        <button
          type="button"
          role="menuitem"
          class="tab-context-menu__item"
          disabled={state().pending}
          onClick={() => props.menu.perform("duplicate")}
        >
          <MenuIcon kind="duplicate" />
          <span>Duplicate</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="tab-context-menu__item"
          disabled={state().pending || state().context?.isPinned}
          title={
            state().context?.isPinned
              ? "Chrome pinned tabs cannot join a group"
              : undefined
          }
          onClick={props.menu.groups}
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
            onClick={() => props.menu.perform("remove-from-group")}
          >
            <MenuIcon kind="ungroup" />
            <span>Remove from group</span>
          </button>
        </Show>
        <div class="tab-context-menu__separator" role="separator" />
        <button
          type="button"
          role="menuitem"
          class="tab-context-menu__item"
          disabled={state().pending}
          onClick={() => props.menu.perform("move-to-window")}
        >
          <MenuIcon kind="window" />
          <span>Move to new window</span>
        </button>
      </Show>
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
          onClick={
            state().view === "groups" ? props.menu.groups : props.menu.retry
          }
        >
          <span>Try again</span>
        </button>
      </Show>
    </div>
  );

  function onKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      return;
    }
    const buttons = [
      ...element.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    ];
    if (!buttons.length) {
      if (["Tab", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
        event.preventDefault();
      return;
    }
    const index = buttons.indexOf(
      element.getRootNode() instanceof ShadowRoot
        ? ((element.getRootNode() as ShadowRoot)
            .activeElement as HTMLButtonElement)
        : (document.activeElement as HTMLButtonElement)
    );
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
      case "ArrowLeft":
        if (state().view !== "groups") return;
        event.preventDefault();
        props.menu.back();
        element.focus({ preventScroll: true });
        return;
      default:
        return;
    }
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
  }
}

function MenuIcon(props: {
  kind: "duplicate" | "group" | "ungroup" | "window" | "back";
}) {
  const paths = {
    duplicate: "M6 5H12V12H6ZM3 9V2H10",
    group: "M2 4H6L7.5 5.5H14V12H2ZM8 7V10M6.5 8.5H9.5",
    ungroup: "M2 4H6L7.5 5.5H14V12H2ZM6.5 8.5H9.5",
    window: "M2 3H14V13H2ZM2 6H14",
    back: "M9.5 3.5L5 8L9.5 12.5",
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
