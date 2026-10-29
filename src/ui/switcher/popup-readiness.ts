/** Check only on a message handshake, never during pointer or wheel handling. */
export function isPopupMounted(
  element: HTMLElement,
  visible: boolean
): boolean {
  if (!visible || !element.isConnected || element.style.display === "none")
    return false;
  const card = element.shadowRoot?.querySelector<HTMLElement>(".card");
  if (!card?.isConnected) return false;
  const visibility =
    card.ownerDocument.defaultView?.getComputedStyle(card).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  const rect = card.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}
