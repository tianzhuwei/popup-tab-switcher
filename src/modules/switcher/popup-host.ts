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

/** Other extension listeners can close a probe channel before the lazy host exists. */
async function isPopupHostMissing(
  tabId: number,
  target: IPopupMessageTarget,
  traceId?: string
): Promise<boolean | undefined> {
  const startedAt = Date.now();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const injectionTarget: chrome.scripting.InjectionTarget & {
    documentIds?: string[];
  } = {
    tabId,
    ...(target.documentId
      ? { documentIds: [target.documentId] }
      : { frameIds: [target.frameId ?? 0] }),
  };
  try {
    const outcome = await Promise.race([
      chrome.scripting
        .executeScript({
          target: injectionTarget,
          world: "ISOLATED",
          injectImmediately: true,
          func: () => document.getElementById("popup-tab-switcher") === null,
        })
        .then((results) => {
          const result: typeof results[number] & { documentId?: string } =
            results[0];
          if (
            results.length === 1 &&
            result.frameId === (target.frameId ?? 0) &&
            (!target.documentId || result.documentId === target.documentId) &&
            typeof result.result === "boolean"
          )
            return result.result ? ("missing" as const) : ("present" as const);
          return "mismatch" as const;
        }),
      new Promise<"timeout">((resolve) => {
        timeout = setTimeout(() => resolve("timeout"), POPUP_PROBE_TIMEOUT);
      }),
    ]);
    recordRuntimeDebug("host_presence_checked", {
      tabId,
      traceId,
      reason: outcome,
      durationMs: Date.now() - startedAt,
    });
    return outcome === "missing"
      ? true
      : outcome === "present"
      ? false
      : undefined;
  } catch (error) {
    recordRuntimeError("host_presence_checked", error, {
      tabId,
      traceId,
      reason: "failed",
      durationMs: Date.now() - startedAt,
    });
    return undefined;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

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
    const closedBeforeResponse =
      error instanceof Error &&
      /message (?:port|channel) closed before a response/i.test(error.message);
    if (
      error instanceof Error &&
      /(?:message )?(?:port|channel) closed/i.test(error.message) &&
      !closedBeforeResponse
    ) {
      recordRuntimeDebug("host_presence_checked", {
        tabId,
        traceId,
        reason: "not_checked",
        durationMs: Date.now() - startedAt,
      });
    }
    const missing =
      error instanceof Error &&
      (/Receiving end does not exist/i.test(error.message) ||
        (closedBeforeResponse &&
          (await isPopupHostMissing(tabId, target, traceId)) === true));
    if (missing) {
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
