/** Keep the toolbar popup viewport matched to its natural content height. */
export function observeSettingsPageHeight(element: HTMLElement): () => void {
  let previousHeight = 0;
  const updateHeight = () => {
    // scrollHeight can retain the previous viewport height after folding.
    const height = Math.max(
      25,
      Math.min(600, Math.ceil(element.getBoundingClientRect().height))
    );
    if (height === previousHeight) return;
    previousHeight = height;
    document.documentElement.style.height = `${height}px`;
    document.body.style.height = `${height}px`;
  };
  const observer = new ResizeObserver(updateHeight);
  observer.observe(element);
  updateHeight();
  return () => observer.disconnect();
}
