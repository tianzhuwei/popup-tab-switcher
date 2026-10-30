/** Self-contained: runs in the extension's isolated world, independently of the popup. */
export function showPageNotice(input: {
  order: number;
  text: string;
  dark: boolean | null;
  action: string;
  expiresAt: number;
}): void {
  const scope = globalThis as typeof globalThis & {
    __tabpopNotice?: {
      order: number;
      element?: HTMLElement;
      timer?: ReturnType<typeof setTimeout>;
    };
  };
  const old = scope.__tabpopNotice;
  if (old && old.order > input.order) return;
  if (old?.timer !== undefined) clearTimeout(old.timer);
  old?.element?.remove();
  const state = { order: input.order } as NonNullable<
    typeof scope.__tabpopNotice
  >;
  scope.__tabpopNotice = state;
  if (
    !input.text ||
    Date.now() > input.expiresAt ||
    !document.documentElement ||
    document.hidden
  )
    return;
  const dark =
    input.dark ?? window.matchMedia("(prefers-color-scheme: dark)").matches;
  const host = document.createElement("div");
  host.style.cssText =
    "all:initial!important;position:fixed!important;top:20px!important;right:20px!important;z-index:2147483647!important;max-width:calc(100vw - 40px)!important";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `:host{color-scheme:${
    dark ? "dark" : "light"
  }}div{display:flex;align-items:center;gap:12px;padding:12px 16px;border:1px solid ${
    dark ? "#4b6174" : "#dfe8ef"
  };border-radius:12px;background:${dark ? "#304354" : "#f6fafd"};color:${
    dark ? "#eef7ff" : "#233a4e"
  };box-shadow:0 6px 24px #0002;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;max-width:420px}button{flex-shrink:0;border:0;border-radius:6px;padding:5px 7px;background:transparent;color:${
    dark ? "#add7fa" : "#287cb9"
  };font:inherit;cursor:pointer}button:focus-visible{outline:2px solid currentColor}`;
  const box = document.createElement("div");
  box.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = input.text;
  const button = document.createElement("button");
  button.textContent = "Details";
  button.onclick = () => {
    try {
      void chrome.runtime.sendMessage({ type: input.action }).catch(() => {});
    } catch {
      // The extension may have reloaded while this notice was visible.
    }
  };
  box.append(text, button);
  root.append(style, box);
  document.documentElement.append(host);
  state.element = host;
  state.timer = setTimeout(() => {
    host.remove();
    state.element = undefined;
  }, 5000);
}
