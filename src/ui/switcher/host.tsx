import { render } from "solid-js/web";
import { Popup } from "./popup";
import uuid from "../../platform/uuid";
import { log } from "../../platform/logging/logger";
import {
  initializeRuntimeDebug,
  recordRuntimeDebug,
  recordRuntimeError,
} from "../../platform/logging/runtime-debug";

class PopupTabSwitcherElement extends HTMLElement {
  shadowRoot: ShadowRoot;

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
    log("[disconnectedCallback]");
    recordRuntimeDebug("host_disconnected", {
      isConnected: this.isConnected,
      reason: "disconnect",
    });
    const disposeDisconnectionListener = this.disposeDisconnectionListener;
    const disposeRoot = this.disposeRoot;
    this.disposeDisconnectionListener = undefined;
    this.disposeRoot = undefined;
    disposeDisconnectionListener?.();
    disposeRoot?.();
    this.disposeDebug?.();
    this.disposeDebug = undefined;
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
        () => <Popup element={this} />,
        this.shadowRoot
      );
    } catch (error) {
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

export function initPopupTabSwitcher(): void {
  const root = document.documentElement;
  if (!root) throw new Error("Popup document root is not ready");
  const id = "popup-tab-switcher";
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
  customElements.define(name, PopupTabSwitcherElement);
  const tabSwitcherElement = document.createElement(name);
  tabSwitcherElement.id = id;
  // Body transforms, containment and replacement must not hide the overlay.
  root.append(tabSwitcherElement);
}
