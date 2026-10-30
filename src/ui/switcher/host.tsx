import { render } from "solid-js/web";
import { Popup } from "./popup";
import uuid from "../../platform/uuid";
import { getPopupRuntimeEpoch } from "../api/switcher";
import { log } from "../../platform/logging/logger";
import {
  initializeRuntimeDebug,
  recordRuntimeDebug,
  recordRuntimeError,
} from "../../platform/logging/runtime-debug";

interface IHostInstance {
  epoch: string;
  element: PopupTabSwitcherElement;
  state: "initializing" | "ready" | "disposed";
}
type HostGlobal = typeof globalThis & { __tabpopPopupHost?: IHostInstance };

class PopupTabSwitcherElement extends HTMLElement {
  shadowRoot: ShadowRoot;
  checkReady?: () => boolean;

  /**
   * Removes the SolidJS element from the DOM.
   */
  private disposeRoot: (() => void) | undefined;
  private disposeDebug: (() => void) | undefined;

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
    const instance = (globalThis as HostGlobal).__tabpopPopupHost;
    if (instance?.element === this) instance.state = "disposed";
    this.checkReady = undefined;
    log("[disconnectedCallback]");
    recordRuntimeDebug("host_disconnected", {
      isConnected: this.isConnected,
      reason: "disconnect",
    });
    const disposeDisconnectionListener = this.disposeDisconnectionListener;
    const disposeRoot = this.disposeRoot;
    this.disposeDisconnectionListener = undefined;
    this.disposeRoot = undefined;
    try {
      disposeDisconnectionListener?.();
    } finally {
      try {
        disposeRoot?.();
      } finally {
        this.disposeDebug?.();
        this.disposeDebug = undefined;
      }
    }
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
    this.disposeDebug = initializeRuntimeDebug("content");
    recordRuntimeDebug("host_connected", { isConnected: this.isConnected });
    this.disposeDisconnectionListener = this.initDisconnectionListener();
    // We can't render instantly in the constructor because the custom element
    // should not have properties before it is created.
    try {
      this.disposeRoot = render(
        () => (
          <Popup
            element={this}
            onReady={(check) => (this.checkReady = check)}
          />
        ),
        this.shadowRoot
      );
      const instance = (globalThis as HostGlobal).__tabpopPopupHost;
      if (instance?.element === this) instance.state = "ready";
    } catch (error) {
      const instance = (globalThis as HostGlobal).__tabpopPopupHost;
      if (instance?.element === this) instance.state = "disposed";
      this.disconnectedCallback();
      recordRuntimeError("handler_failed", error, { reason: "failed" });
      throw error;
    }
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

    return () => {
      observer.disconnect();
    };
  }
}

export async function initPopupTabSwitcher(): Promise<void> {
  const epoch = await getPopupRuntimeEpoch();
  if (typeof epoch !== "string" || !epoch)
    throw new Error("Popup runtime is unavailable");
  const root = document.documentElement;
  if (!root) throw new Error("Popup document root is not ready");
  const id = "popup-tab-switcher";
  const scope = globalThis as HostGlobal;
  const current = scope.__tabpopPopupHost;
  if (
    current?.epoch === epoch &&
    current.element.isConnected &&
    (current.state === "initializing" ||
      (current.state === "ready" && current.element.checkReady?.()))
  ) {
    return;
  }
  if (current) {
    current.state = "disposed";
    try {
      current.element.remove();
      current.element.disconnectedCallback();
    } catch (error) {
      recordRuntimeError("handler_failed", error, { reason: "disposed" });
    }
  }
  const existingEl = document.getElementById(id);
  if (existingEl) {
    recordRuntimeDebug("host_replaced", { reason: "replacement" });
    existingEl.remove();
  }
  // NOTE:
  // Registered custom element can't use the same name in a subsequent registration
  // using define() method. That is why we need to generate a new name by mixing
  // a random number to it.
  const name = `${id}-${uuid()}`;
  customElements.define(name, class extends PopupTabSwitcherElement {});
  const tabSwitcherElement = document.createElement(
    name
  ) as PopupTabSwitcherElement;
  tabSwitcherElement.id = id;
  scope.__tabpopPopupHost = {
    epoch,
    element: tabSwitcherElement,
    state: "initializing",
  };
  // Body transforms, containment and replacement must not hide the overlay.
  try {
    root.append(tabSwitcherElement);
    if (scope.__tabpopPopupHost?.state === "disposed")
      throw new Error("Popup controller did not mount");
  } catch (error) {
    tabSwitcherElement.disconnectedCallback();
    throw error;
  }
}
