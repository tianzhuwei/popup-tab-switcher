import { batch, createSignal } from "solid-js";

export type SelectionInteractionMode = "tabs" | "actions" | "closing" | "none";

/** Pointer selection is temporary; leaving does not erase keyboard ownership. */
export function createSelectionInteraction() {
  const [mode, setMode] = createSignal<SelectionInteractionMode>("tabs");
  const [source, setSource] = createSignal<"keyboard" | "pointer">("keyboard");
  return {
    mode,
    isPointerSelection: () => source() === "pointer",
    keyboard() {
      batch(() => {
        setSource("keyboard");
        setMode("tabs");
      });
    },
    pointer(event: Pick<MouseEvent, "isTrusted" | "type">): boolean {
      if (!event.isTrusted || event.type !== "mousemove") return false;
      batch(() => {
        setSource("pointer");
        setMode("tabs");
      });
      return true;
    },
    actions: () => setMode("actions"),
    closing: () => setMode("closing"),
    clearPointer(): boolean {
      if (source() !== "pointer" || mode() !== "tabs") return false;
      setMode("none");
      return true;
    },
  };
}
