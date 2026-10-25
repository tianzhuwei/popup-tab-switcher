interface IOptions {
  shouldDismiss: () => boolean;
  dismiss: () => void;
}

/** Native menus can leave document.hasFocus() true and never fire window blur. */
export function subscribeContextMenuDismissal(
  options: IOptions,
  target: Pick<EventTarget, "addEventListener" | "removeEventListener"> = window
): () => void {
  const onContextMenu = (event: Event) => {
    if (event.isTrusted && options.shouldDismiss()) options.dismiss();
    // Keep the browser/page menu and the original event propagation intact.
  };
  target.addEventListener("contextmenu", onContextMenu, true);
  return () => target.removeEventListener("contextmenu", onContextMenu, true);
}
