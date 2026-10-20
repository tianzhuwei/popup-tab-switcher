import { ServiceFactory } from "../service-factory";
import { log } from "../utils/logger";
import { PINCH_GESTURE_ORIGINS } from "../utils/pinch-gesture";

const SCRIPT_ID = "popup-tab-switcher-pinch";
const SCRIPT_FILE = "pinch-gesture.js";
const SESSION_KEY = "pinchGestureInitialized";
const INJECTION_BATCH_SIZE = 4;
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
      if (scripts.length) {
        await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
      }
      await chrome.storage.session.remove(SESSION_KEY);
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
    // Registered scripts already cover navigation. Do not reinject every time
    // the service worker wakes; extension reloads clear this session marker.
    if (scripts.length && session[SESSION_KEY] === true) return;
    const tabs = await chrome.tabs.query({ url: PINCH_GESTURE_ORIGINS });
    const eligible = tabs.filter(
      (tab) =>
        tab.id !== undefined && !tab.discarded && /^https?:/.test(tab.url || "")
    );
    for (
      let index = 0;
      index < eligible.length;
      index += INJECTION_BATCH_SIZE
    ) {
      if (currentRevision !== revision) return;
      await Promise.all(
        eligible.slice(index, index + INJECTION_BATCH_SIZE).map(async (tab) => {
          try {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id!, frameIds: [0] },
              files: [SCRIPT_FILE],
            });
          } catch {
            // Closed tabs and browser-protected HTTP pages cannot be injected.
          }
        })
      );
    }
    if (currentRevision === revision) {
      await chrome.storage.session.set({ [SESSION_KEY]: true });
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
