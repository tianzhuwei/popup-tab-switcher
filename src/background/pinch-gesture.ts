import { ServiceFactory } from "../service-factory";
import { log } from "../utils/logger";
import { setPinchGestureState } from "../utils/messages";
import { PINCH_GESTURE_ORIGINS } from "../utils/pinch-gesture";

const SCRIPT_ID = "popup-tab-switcher-pinch";
const SCRIPT_FILE = "pinch-gesture.js";
const SESSION_KEY = "pinchGestureInitialized";
const INJECTION_BATCH_SIZE = 4;

interface IPinchSession {
  version: string;
  retryTabIds: number[];
}

interface IInjectedDocument extends chrome.scripting.InjectionResult<unknown> {
  documentId?: string;
}

let initialized = false;
let requestedEnabled = false;
let revision = 0;
let queue: Promise<void> = Promise.resolve();
let latestRequest: { value: boolean; promise: Promise<void> } | undefined;

export function initPinchGestures(): void {
  if (initialized) return;
  initialized = true;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "local" &&
      changes.settings &&
      (changes.settings.oldValue?.isPinchGestureEnabled === true) !==
        (changes.settings.newValue?.isPinchGestureEnabled === true)
    ) {
      void setPinchGesturesEnabled(
        changes.settings.newValue?.isPinchGestureEnabled === true
      ).catch(reportError);
    }
  });
  chrome.permissions.onRemoved.addListener(() => {
    void reconcilePermissions().catch(reportError);
  });
  const startingRevision = revision;
  void ServiceFactory.getSettings()
    .then(async (settings) => {
      if (startingRevision !== revision) return;
      if (settings.isPinchGestureEnabled) await reconcilePermissions();
      if (startingRevision === revision) {
        return setPinchGesturesEnabled(settings.isPinchGestureEnabled);
      }
    })
    .catch(reportError);
}

export function setPinchGesturesEnabled(value: boolean): Promise<void> {
  if (latestRequest?.value === value) return latestRequest.promise;
  const wasEnabled = requestedEnabled;
  requestedEnabled = value;
  const currentRevision = ++revision;
  const pending = queue.then(async () => {
    if (currentRevision !== revision) return;
    const enabled = requestedEnabled && (await hasPermission());
    if (currentRevision !== revision) return;
    const scripts = await chrome.scripting.getRegisteredContentScripts({
      ids: [SCRIPT_ID],
    });
    if (currentRevision !== revision) return;
    if (!enabled) {
      // A superseding enable must reinject any listeners disabled below.
      await chrome.storage.session.remove(SESSION_KEY);
      if (currentRevision !== revision) return;
      // Storage changes are not exposed to content scripts. Notify existing
      // listeners even when website access has just been revoked.
      if (scripts.length || wasEnabled) {
        const tabs = await chrome.tabs.query({ url: PINCH_GESTURE_ORIGINS });
        if (currentRevision !== revision) return;
        await Promise.all(
          tabs.filter(isAllowedTab).map((tab) =>
            chrome.tabs
              .sendMessage(tab.id!, setPinchGestureState(false), {
                frameId: 0,
              })
              .catch(() => undefined)
          )
        );
        if (currentRevision !== revision) return;
      }
      if (scripts.length) {
        await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
      }
      if (requestedEnabled && currentRevision === revision) {
        throw new Error("Webpage access is required for the pinch gesture.");
      }
      return;
    }
    if (!scripts.length) {
      await chrome.scripting.registerContentScripts([
        {
          id: SCRIPT_ID,
          js: [SCRIPT_FILE],
          matches: PINCH_GESTURE_ORIGINS,
          allFrames: false,
          runAt: "document_start",
          persistAcrossSessions: true,
        },
      ]);
    }
    if (currentRevision !== revision) return;
    const session = await chrome.storage.session.get(SESSION_KEY);
    if (currentRevision !== revision) return;
    const saved = session[SESSION_KEY] as Partial<IPinchSession> | undefined;
    const version = chrome.runtime.getManifest().version;
    const repairAll = !scripts.length || saved?.version !== version;
    const savedRetries = saved?.retryTabIds;
    const retryTabIds = new Set<number>(
      !repairAll && Array.isArray(savedRetries)
        ? savedRetries.filter(Number.isInteger)
        : []
    );
    if (!repairAll && retryTabIds.size === 0) return;
    const [tabs, [activeTab]] = await Promise.all([
      chrome.tabs.query({ url: PINCH_GESTURE_ORIGINS }),
      chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    ]);
    const existingIds = new Set(
      tabs.filter(isAllowedTab).map((tab) => tab.id!)
    );
    retryTabIds.forEach((id) => {
      if (!existingIds.has(id)) retryTabIds.delete(id);
    });
    const eligible = tabs.filter(
      (tab) =>
        isAllowedTab(tab) &&
        !tab.discarded &&
        (repairAll || retryTabIds.has(tab.id!))
    );
    let activeError: unknown;
    for (
      let index = 0;
      index < eligible.length;
      index += INJECTION_BATCH_SIZE
    ) {
      if (currentRevision !== revision) return;
      await Promise.all(
        eligible.slice(index, index + INJECTION_BATCH_SIZE).map(async (tab) => {
          try {
            const [injection] = await chrome.scripting.executeScript({
              target: { tabId: tab.id!, frameIds: [0] },
              files: [SCRIPT_FILE],
            });
            if (currentRevision !== revision) return;
            if (tab.id === activeTab?.id) {
              const [result] = await chrome.scripting.executeScript({
                target: { tabId: tab.id!, frameIds: [0] },
                func: async () => {
                  const ready = (
                    window as Window & {
                      __popupTabSwitcherPinchReady?: Promise<boolean>;
                    }
                  ).__popupTabSwitcherPinchReady;
                  return ready ? await ready : false;
                },
              });
              const originalId = (injection as IInjectedDocument | undefined)
                ?.documentId;
              const currentId = (result as IInjectedDocument | undefined)
                ?.documentId;
              if (originalId && currentId && originalId !== currentId) return;
              if (result?.result !== true) {
                throw new Error(
                  "The webpage gesture listener did not become ready."
                );
              }
            }
            retryTabIds.delete(tab.id!);
          } catch (error) {
            if (currentRevision !== revision) return;
            const current = await chrome.tabs
              .get(tab.id!)
              .catch(() => undefined);
            if (
              !current ||
              current.url !== tab.url ||
              current.discarded ||
              !isAllowedTab(current) ||
              isRestrictedError(error)
            )
              return;
            retryTabIds.add(tab.id!);
            log("[Pinch gesture injection failed]", { tabId: tab.id, error });
            if (tab.id === activeTab?.id) {
              const [focused] = await chrome.tabs.query({
                active: true,
                lastFocusedWindow: true,
              });
              if (focused?.id === tab.id) activeError = error;
            }
          }
        })
      );
    }
    if (currentRevision === revision) {
      const state: IPinchSession = { version, retryTabIds: [...retryTabIds] };
      await chrome.storage.session.set({ [SESSION_KEY]: state });
      if (activeError !== undefined) {
        throw new Error(
          `Pinch to open is not ready on this page: ${String(activeError)}`
        );
      }
    }
  });
  queue = pending.catch(() => undefined);
  const request = { value, promise: pending };
  latestRequest = request;
  void pending.catch(() => {
    if (latestRequest === request) latestRequest = undefined;
  });
  return pending;
}

async function hasPermission(): Promise<boolean> {
  return chrome.permissions.contains({ origins: PINCH_GESTURE_ORIGINS });
}

function isAllowedTab(tab: chrome.tabs.Tab): boolean {
  if (tab.id === undefined || !/^https?:/.test(tab.url || "")) return false;
  const url = new URL(tab.url!);
  return (
    url.hostname !== "chromewebstore.google.com" &&
    !(
      url.hostname === "chrome.google.com" &&
      /^\/webstore(?:\/|$)/.test(url.pathname)
    )
  );
}

function isRestrictedError(error: unknown): boolean {
  return /extensions gallery cannot be scripted|cannot access a chrome(?:-extension)?:\/\/|frame with id \d+ was removed|no frame with id|the tab was closed/i.test(
    String(error)
  );
}

async function reconcilePermissions(): Promise<void> {
  const checkingRevision = revision;
  if ((await hasPermission()) || checkingRevision !== revision) return;
  await setPinchGesturesEnabled(false);
  const disabledRevision = revision;
  const settings = await ServiceFactory.getSettings();
  if (
    disabledRevision === revision &&
    !requestedEnabled &&
    !(await hasPermission()) &&
    settings.isPinchGestureEnabled
  ) {
    await settings.update({ isPinchGestureEnabled: false });
  }
}

function reportError(error: unknown): void {
  log("[Pinch gesture unavailable]", error);
}
