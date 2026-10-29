import type { ITab } from "../tabs/contracts";
import { log } from "../../platform/logging/logger";
import { probePopup } from "./contracts";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";
import {
  recordRuntimeDebug,
  recordRuntimeError,
} from "../../platform/logging/runtime-debug";

export interface IPopupMessageTarget extends chrome.tabs.MessageSendOptions {
  documentId?: string;
}

const POPUP_PROBE_TIMEOUT = 1000;

/** Missing and busy documents must stay distinct when recovering popup state. */
export async function probePopupHost(
  tabId: number,
  target: IPopupMessageTarget = { frameId: 0 },
  traceId?: string
): Promise<boolean | undefined> {
  const startedAt = Date.now();
  try {
    const response = await sendTabMessageAndGetResponse<boolean | undefined>(
      tabId,
      probePopup(traceId),
      target,
      POPUP_PROBE_TIMEOUT
    );
    if (response === true) {
      recordRuntimeDebug("probe_ready", {
        tabId,
        traceId,
        durationMs: Date.now() - startedAt,
      });
      return true;
    }
    recordRuntimeDebug(
      response === false ? "probe_unhealthy" : "probe_uncertain",
      { tabId, traceId, durationMs: Date.now() - startedAt }
    );
    return response === false ? false : undefined;
  } catch (error) {
    if (
      error instanceof Error &&
      /Receiving end does not exist|message port closed before a response|message channel closed before a response/i.test(
        error.message
      )
    ) {
      recordRuntimeError("probe_missing", error, {
        tabId,
        traceId,
        durationMs: Date.now() - startedAt,
      });
      return false;
    }
    recordRuntimeError("probe_uncertain", error, {
      tabId,
      traceId,
      durationMs: Date.now() - startedAt,
    });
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

  startInitialization(tab: ITab, traceId?: string): ITabInitialization {
    recordRuntimeDebug("injection_started", { tabId: tab.id, traceId });
    const startedAt = Date.now();
    let promiseResolve: (status: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      promiseResolve = resolve;
    });
    const tabSwitchingTimeoutMs = 400;
    const timeout = self.setTimeout(() => {
      log(`[tab initialization failed due to timeout]`, tab);
      recordRuntimeDebug("injection_failed", {
        tabId: tab.id,
        traceId,
        durationMs: Date.now() - startedAt,
      });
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
      recordRuntimeError("injection_failed", e, {
        tabId: tab.id,
        traceId,
        durationMs: Date.now() - startedAt,
      });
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
