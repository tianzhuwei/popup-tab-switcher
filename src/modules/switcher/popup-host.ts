import type { ITab } from "../tabs/contracts";
import { log } from "../../platform/logging/logger";
import { probePopup } from "./contracts";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";
import { getPopupRuntimeEpoch } from "./runtime";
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
  traceId?: string,
  allowLegacyRecovery = false
): Promise<boolean | undefined> {
  const startedAt = Date.now();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let checkedDocumentId: string | undefined;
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
      getPopupRuntimeEpoch()
        .then((epoch) =>
          chrome.scripting.executeScript({
            target: injectionTarget,
            world: "ISOLATED",
            injectImmediately: true,
            args: [epoch, allowLegacyRecovery],
            func: (epoch: string, allowLegacy: boolean) => {
              const element = document.getElementById("popup-tab-switcher");
              if (!element) return "missing";
              const instance = (
                globalThis as typeof globalThis & {
                  __tabpopPopupHost?: {
                    epoch: string;
                    element: HTMLElement;
                    state: string;
                  };
                }
              ).__tabpopPopupHost;
              if (!instance) return allowLegacy ? "stale" : "present";
              return instance.epoch === epoch &&
                instance.element === element &&
                instance.state !== "disposed"
                ? "present"
                : "stale";
            },
          })
        )
        .then((results) => {
          const result: typeof results[number] & { documentId?: string } =
            results[0];
          if (
            results.length === 1 &&
            result.frameId === (target.frameId ?? 0) &&
            (!target.documentId || result.documentId === target.documentId) &&
            ["present", "missing", "stale"].includes(result.result as string)
          ) {
            checkedDocumentId = result.documentId;
            return result.result as "present" | "missing" | "stale";
          }
          return "mismatch" as const;
        }),
      new Promise<"timeout">((resolve) => {
        timeout = setTimeout(() => resolve("timeout"), POPUP_PROBE_TIMEOUT);
      }),
    ]);
    if (!target.documentId && checkedDocumentId && outcome !== "timeout")
      target.documentId = checkedDocumentId;
    recordRuntimeDebug("host_presence_checked", {
      tabId,
      traceId,
      reason: outcome,
      durationMs: Date.now() - startedAt,
    });
    return outcome === "missing" || outcome === "stale"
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
  traceId?: string,
  allowLegacyRecovery = false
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
          (await isPopupHostMissing(
            tabId,
            target,
            traceId,
            allowLegacyRecovery
          )) === true));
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

  startInitialization(
    tab: ITab,
    traceId?: string,
    target: IPopupMessageTarget = { frameId: 0 }
  ): ITabInitialization {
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
          target: {
            tabId: tab.id,
            ...(target.documentId
              ? { documentIds: [target.documentId] }
              : { frameIds: [target.frameId ?? 0] }),
          },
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
