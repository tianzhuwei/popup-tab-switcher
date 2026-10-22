import type { ITab } from "../tabs/contracts";
import { log } from "../../platform/logging/logger";
import { probePopup } from "./contracts";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";

export interface IPopupMessageTarget extends chrome.tabs.MessageSendOptions {
  documentId?: string;
}

const POPUP_PROBE_TIMEOUT = 1000;

/** Missing and busy documents must stay distinct when recovering popup state. */
export async function probePopupHost(
  tabId: number,
  target: IPopupMessageTarget = { frameId: 0 }
): Promise<boolean | undefined> {
  try {
    return (
      (await sendTabMessageAndGetResponse<boolean>(
        tabId,
        probePopup(),
        target,
        POPUP_PROBE_TIMEOUT
      )) === true
    );
  } catch (error) {
    if (
      error instanceof Error &&
      /Receiving end does not exist|message port closed before a response|message channel closed before a response/i.test(
        error.message
      )
    )
      return false;
    return undefined;
  }
}

interface ITabInitialization {
  resolver: (status: boolean) => void;
  promise: Promise<boolean>;
  timeout: number;
}

export class PopupHost {
  tabInitializations: Map<number, ITabInitialization>;

  constructor() {
    this.tabInitializations = new Map();
  }

  addToInitialized(tab: ITab) {
    const initialization = this.tabInitializations.get(tab.id);
    if (initialization) {
      log("[tab initialized]", tab);
      initialization.resolver(true);
    }
  }

  startInitialization(tab: ITab): ITabInitialization {
    let promiseResolve: (status: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      promiseResolve = resolve;
    });
    const tabSwitchingTimeoutMs = 400;
    const timeout = self.setTimeout(() => {
      log(`[tab initialization failed due to timeout]`, tab);
      result.resolver(false);
    }, tabSwitchingTimeoutMs);
    const result: ITabInitialization = {
      resolver: (status) => {
        if (this.tabInitializations.get(tab.id) !== result) {
          return;
        }
        this.tabInitializations.delete(tab.id);
        clearTimeout(timeout);
        promiseResolve(status);
      },
      promise,
      timeout,
    };
    this.tabInitializations.set(tab.id, result);
    const onInjectionError = (e: unknown) => {
      log(`[tab initialization failed due to executeScript()]`, tab, e);
      result.resolver(false);
    };
    try {
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id, allFrames: false },
          files: ["content.js"],
          injectImmediately: true,
        })
        .catch(onInjectionError);
    } catch (e) {
      onInjectionError(e);
    }
    return result;
  }
}

export const popupHost = new PopupHost();
