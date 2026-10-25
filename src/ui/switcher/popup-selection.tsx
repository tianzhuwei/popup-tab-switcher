import { createEffect, onCleanup, onMount } from "solid-js";
import { createSelectionMotion } from "./selection-motion";
import type { ISelectionMotionState } from "./selection-motion";

interface IProps extends ISelectionMotionState {}

export function PopupSelection(props: IProps) {
  let highlight: HTMLDivElement;
  let observer: ResizeObserver | undefined;
  const motion = createSelectionMotion({
    state: () => ({
      isActive: props.isActive,
      isMotionEnabled: props.isMotionEnabled,
      isPointerSelection: props.isPointerSelection,
      selectedTabId: props.selectedTabId,
      selectedTabIndex: props.selectedTabIndex,
      protectedTabCount: props.protectedTabCount,
      tabOrder: props.tabOrder,
      zoomFactor: props.zoomFactor,
    }),
    highlight: () => highlight,
  });

  createEffect(motion.schedule);

  onMount(() => {
    const list = highlight.parentElement;
    if (list) {
      observer = new ResizeObserver(motion.schedule);
      observer.observe(list);
    }
  });

  onCleanup(() => {
    observer?.disconnect();
    motion.dispose();
  });

  return <div ref={highlight!} class="card__selection" aria-hidden="true" />;
}
