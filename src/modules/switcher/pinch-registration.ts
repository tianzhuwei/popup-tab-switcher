import { ServiceFactory } from "../../app/services-legacy";
import { log } from "../../platform/logging/logger";
import { setPinchGestureState } from "../../platform/messaging/messages-legacy";
import { PINCH_GESTURE_ORIGINS } from "./pinch-gesture";

const SCRIPT_ID = "popup-tab-switcher-pinch";
const SCRIPT_FILE = "pinch-gesture.js";
const SESSION_KEY = "pinchGestureInitialized";
const INJECTION_BATCH_SIZE = 4;
const READINESS_TIMEOUT = 5000;

interface IPinchSession {
  version: string;
  retryTabIds: number[];
}

interface IInjectedDocument extends chrome.scripting.InjectionResult<unknown> {
  documentId?: string;
}

interface ITabCheck {
  epoch: number;
  tabRevision: number;
  active: boolean;
  cancel: () => void;
  promise: Promise<void>;
}

let initialized = false;
let requestedEnabled = false;
let registered = false;
let revision = 0;
// Renderer checks cannot block extension registration or disabling.
let queue: Promise<unknown> = Promise.resolve();
let persistence: Promise<void> = Promise.resolve();
let latestRequest: { value: boolean; promise: Promise<void> } | undefined;
let sessionVersion = "";
const retryTabIds = new Set<number>();
const tabRevisions = new Map<number, number>();
const checks = new Map<number, ITabCheck>();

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
  chrome.tabs.onActivated.addListener(({ tabId }) => requestTabCheck(tabId));
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    // History API updates keep the listener's document and pending check alive.
    if (change.status === "loading" || change.discarded === true) {
      invalidateTab(tabId);
    }
    if (
      (change.status === "complete" ||
        (change.discarded === false && tab.status === "complete")) &&
      (tab.active || retryTabIds.has(tabId))
    )
      requestTabCheck(tabId);
  });
  chrome.windows.onFocusChanged.addListener((windowId) => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) return;
    const epoch = revision;
    if (!canCheck(epoch)) return;
    void chrome.tabs
      .query({ active: true, windowId })
      .then(([tab]) => {
        if (canCheck(epoch) && tab?.id !== undefined) requestTabCheck(tab.id);
      })
      .catch(reportError);
  });
  chrome.tabs.onReplaced.addListener((addedId, removedId) => {
    forgetTab(removedId);
    requestTabCheck(addedId);
  });
  chrome.tabs.onRemoved.addListener(forgetTab);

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
  registered = false;
  const epoch = ++revision;
  for (const check of checks.values()) check.cancel();

  const prepared = queue.then(async () => {
    if (!isCurrent(epoch)) return;
    const enabled = value && (await hasPermission());
    if (!isCurrent(epoch)) return;
    const scripts = await chrome.scripting.getRegisteredContentScripts({
      ids: [SCRIPT_ID],
    });
    if (!isCurrent(epoch)) return;
    if (!enabled) {
      await persistence;
      await chrome.storage.session.remove(SESSION_KEY);
      if (!isCurrent(epoch)) return;
      if (scripts.length || wasEnabled) {
        const tabs = await chrome.tabs.query({ url: PINCH_GESTURE_ORIGINS });
        if (!isCurrent(epoch)) return;
        tabs
          .filter(isAllowedTab)
          .forEach((tab) => notifyDisabled(tab.id!, epoch));
      }
      if (scripts.length) {
        await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
      }
      retryTabIds.clear();
      if (value && isCurrent(epoch)) {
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
    if (!isCurrent(epoch)) return;
    const session = await chrome.storage.session.get(SESSION_KEY);
    if (!isCurrent(epoch)) return;
    const saved = session[SESSION_KEY] as Partial<IPinchSession> | undefined;
    sessionVersion = chrome.runtime.getManifest().version;
    const repairAll = !scripts.length || saved?.version !== sessionVersion;
    retryTabIds.clear();
    const savedRetries = saved?.retryTabIds;
    if (Array.isArray(savedRetries)) {
      savedRetries
        .filter(Number.isInteger)
        .forEach((id) => retryTabIds.add(id));
    }
    let targets: chrome.tabs.Tab[] = [];
    if (repairAll || retryTabIds.size) {
      const tabs = (
        await chrome.tabs.query({ url: PINCH_GESTURE_ORIGINS })
      ).filter(isAllowedTab);
      if (!isCurrent(epoch)) return;
      const liveIds = new Set(tabs.map((tab) => tab.id!));
      retryTabIds.forEach((id) => {
        if (!liveIds.has(id)) retryTabIds.delete(id);
      });
      targets = tabs.filter(
        (tab) => !tab.discarded && (repairAll || retryTabIds.has(tab.id!))
      );
      // Record pending work first, so worker suspension cannot hide unfinished tabs.
      targets.forEach((tab) => retryTabIds.add(tab.id!));
      await persistRetries(epoch);
    }
    if (!isCurrent(epoch)) return;
    registered = true;
    return targets;
  });
  queue = prepared.catch(() => undefined);
  const pending = prepared.then(async (targets) => {
    if (!targets || !canCheck(epoch)) return;
    const [activeTab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    if (!canCheck(epoch)) return;
    // One unavailable renderer must not roll back a valid global registration.
    // Its failed handshake remains pending for the next activation/load event.
    if (activeTab?.id !== undefined) {
      await ensureTab(activeTab.id, epoch).catch(() => {});
    }
    if (canCheck(epoch)) {
      void installExistingTabs(
        targets.filter((tab) => tab.id !== activeTab?.id),
        epoch
      );
    }
  });
  const request = { value, promise: pending };
  latestRequest = request;
  const clearRequest = () => {
    if (latestRequest === request) latestRequest = undefined;
  };
  void pending.then(clearRequest, clearRequest);
  return pending;
}

function requestTabCheck(tabId: number): void {
  if (canCheck(revision)) void ensureTab(tabId, revision).catch(() => {});
}

function ensureTab(tabId: number, epoch: number): Promise<void> {
  if (!canCheck(epoch)) return Promise.resolve();
  const previous = checks.get(tabId);
  if (previous?.epoch === epoch && previous.active) return previous.promise;
  const check: ITabCheck = {
    epoch,
    tabRevision: tabRevisions.get(tabId) || 0,
    active: true,
    cancel: () => {},
    promise: Promise.resolve(),
  };
  let cancel: () => void = () => {};
  const cancelled = new Promise<undefined>((resolve) => {
    cancel = () => {
      check.active = false;
      resolve(undefined);
    };
  });
  check.cancel = cancel;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      check.active = false;
      reject(
        new Error(
          "The webpage gesture listener did not become ready within 5 seconds."
        )
      );
    }, READINESS_TIMEOUT);
  });
  const work = checkTab(tabId, check);
  const pending = Promise.race([work, cancelled, deadline])
    .then(async (ready) => {
      if (ready && isCheckCurrent(tabId, check)) {
        if (retryTabIds.delete(tabId)) await persistRetries(epoch);
      }
    })
    .catch(async (error: unknown) => {
      if (
        !canCheck(epoch) ||
        checks.get(tabId) !== check ||
        check.tabRevision !== (tabRevisions.get(tabId) || 0)
      )
        return;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!canCheck(epoch) || checks.get(tabId) !== check) return;
      if (!tab || !isAllowedTab(tab) || isRestrictedError(error)) return;
      if (!retryTabIds.has(tabId)) {
        retryTabIds.add(tabId);
        await persistRetries(epoch);
      }
      if (!canCheck(epoch) || checks.get(tabId) !== check) return;
      if (tab.discarded || tab.status === "loading") return;
      log("[Pinch gesture listener unavailable]", { tabId, error });
      throw error;
    })
    .finally(() => {
      if (timeout !== undefined) clearTimeout(timeout);
      check.active = false;
      if (checks.get(tabId) === check) checks.delete(tabId);
    });
  check.promise = pending;
  checks.set(tabId, check);
  return pending;
}

async function checkTab(
  tabId: number,
  check: ITabCheck
): Promise<boolean | undefined> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (
    !tab ||
    !isAllowedTab(tab) ||
    tab.discarded ||
    !isCheckCurrent(tabId, check)
  )
    return;
  const initial = await probeTab(tabId);
  if (!isCheckCurrent(tabId, check)) return;
  if (initial?.result === true) return true;

  const [injected] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    files: [SCRIPT_FILE],
    injectImmediately: true,
  });
  if (!isCheckCurrent(tabId, check)) {
    if (!requestedEnabled) notifyDisabled(tabId, revision);
    return;
  }
  const final = await probeTab(tabId);
  if (!isCheckCurrent(tabId, check)) return;
  const originalId = (injected as IInjectedDocument | undefined)?.documentId;
  const currentId = (final as IInjectedDocument | undefined)?.documentId;
  if (originalId && currentId && originalId !== currentId) return;
  if (final?.result !== true)
    throw new Error("The webpage gesture listener did not become ready.");
  return true;
}

async function probeTab(tabId: number) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    injectImmediately: true,
    func: async () => {
      const scope = window as Window & {
        __popupTabSwitcherPinchReady?: Promise<boolean>;
      };
      const ready = scope.__popupTabSwitcherPinchReady;
      if (!ready) return false;
      const result = await ready;
      const updated = scope.__popupTabSwitcherPinchReady;
      return updated && updated !== ready ? await updated : result;
    },
  });
  return result;
}

async function installExistingTabs(
  tabs: chrome.tabs.Tab[],
  epoch: number
): Promise<void> {
  for (
    let index = 0;
    index < tabs.length && canCheck(epoch);
    index += INJECTION_BATCH_SIZE
  ) {
    await Promise.all(
      tabs
        .slice(index, index + INJECTION_BATCH_SIZE)
        .map((tab) => ensureTab(tab.id!, epoch).catch(() => {}))
    );
  }
}

function notifyDisabled(tabId: number, epoch: number): void {
  // Renderer acknowledgements cannot hold up disabling. An old notification
  // delivered after re-enable is followed by a fresh check of that tab.
  void chrome.tabs
    .sendMessage(tabId, setPinchGestureState(false), { frameId: 0 })
    .then(
      () => {
        if (canCheck(revision) && epoch !== revision) {
          invalidateTab(tabId);
          requestTabCheck(tabId);
        }
      },
      () => undefined
    );
}

function invalidateTab(tabId: number): void {
  tabRevisions.set(tabId, (tabRevisions.get(tabId) || 0) + 1);
  checks.get(tabId)?.cancel();
}

function forgetTab(tabId: number): void {
  invalidateTab(tabId);
  tabRevisions.delete(tabId);
  if (retryTabIds.delete(tabId) && canCheck(revision))
    void persistRetries(revision).catch(reportError);
}

function isCurrent(epoch: number): boolean {
  return epoch === revision;
}

function canCheck(epoch: number): boolean {
  return isCurrent(epoch) && requestedEnabled && registered;
}

function isCheckCurrent(tabId: number, check: ITabCheck): boolean {
  return (
    check.active &&
    canCheck(check.epoch) &&
    check.tabRevision === (tabRevisions.get(tabId) || 0)
  );
}

function persistRetries(epoch: number): Promise<void> {
  const pending = persistence.then(async () => {
    if (!isCurrent(epoch) || !requestedEnabled) return;
    const state: IPinchSession = {
      version: sessionVersion,
      retryTabIds: [...retryTabIds],
    };
    await chrome.storage.session.set({ [SESSION_KEY]: state });
  });
  persistence = pending.catch(reportError);
  return persistence;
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
