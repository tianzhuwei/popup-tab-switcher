import { log } from "../../platform/logging/logger";
import { probePopupHost } from "../switcher/popup-host";
import { SettingsService } from "../settings/service";

const CACHE_KEY = "tabPreviewCache";
const SESSIONS_KEY = "tabPreviewSessions";
const USAGE_KEY = "tabPreviewUsage";
const MAX_PREVIEWS = 30;
const MAX_CACHE_BYTES = 10_000_000;
// Leave space for settings and other local state below Chrome's 10 MiB quota.
const LOCAL_STORAGE_BUDGET = 9_000_000;
const CAPTURE_DELAY = 650;
const CAPTURE_INTERVAL = 1100;
const SAME_PAGE_INTERVAL = 10_000;
const SESSION_DURATION = 30 * 60 * 1000;

export interface ITabPreview {
  dataUrl: string;
  width: number;
  height: number;
  capturedAt: number;
}

interface ICachedPreview extends ITabPreview {
  tabId: number;
  url: string;
  lastUsed: number;
}

interface IPreviewSession {
  token: string;
  ownerTabId: number;
  ownerUrl: string;
  ownerDocumentId?: string;
  tabIds: number[];
  expiresAt: number;
}

let initialized = false;
let enabled = false;
let requestedEnabled = false;
let available = false;
let epoch = 0;
let settingsRevision = 0;
let captureRevision = 0;
let lastCapture = 0;
let capturing = false;
let captureTimer: ReturnType<typeof setTimeout> | undefined;
let pendingWindowId: number | undefined;
let clearingOnStartup = false;
let queue: Promise<unknown> = Promise.resolve();
const previews = new Map<number, ICachedPreview>();
const sessions = new Map<string, IPreviewSession>();
const shownOwners = new Set<number>();
const restoredOwners = new Set<number>();
const visibilityRevisions = new Map<number, number>();

/** Register immediately, before any asynchronous background initialization. */
export function initTabPreviews(): void {
  if (initialized) return;
  initialized = true;
  chrome.runtime.onStartup.addListener(() => {
    clearingOnStartup = true;
    epoch += 1;
    captureRevision += 1;
    if (captureTimer !== undefined) clearTimeout(captureTimer);
    void serialize(async () => {
      clearCachedPreviews();
      await clearStoredPreviews();
      clearingOnStartup = false;
      scheduleCapture();
    });
  });
  queue = loadState();

  chrome.tabs.onActivated.addListener(({ windowId }) => {
    captureRevision += 1;
    scheduleCapture(windowId);
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    // Memory Saver discards the document, not the open tab or its last snapshot.
    if (change.url || change.status === "loading") {
      invalidateTab(tabId, false, change.status === "loading");
    }
    if (tab.active && (change.url || change.status === "complete")) {
      scheduleCapture(tab.windowId);
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => invalidateTab(tabId, true));
  chrome.tabs.onReplaced.addListener((addedId, removedId) => {
    invalidateTab(removedId, true);
    void chrome.tabs.get(addedId).then(
      (tab) => {
        if (tab.active) scheduleCapture(tab.windowId);
      },
      () => undefined
    );
  });
  chrome.windows.onFocusChanged.addListener((windowId) => {
    captureRevision += 1;
    if (captureTimer !== undefined) clearTimeout(captureTimer);
    if (windowId !== chrome.windows.WINDOW_ID_NONE) scheduleCapture(windowId);
  });
  chrome.permissions.onRemoved.addListener(() => {
    void hasPermission()
      .then(async (granted) => {
        if (granted) return;
        // Stop immediately, even if saving the disabled setting fails.
        await Promise.all([
          setTabPreviewsEnabled(false),
          SettingsService.getSettings().then((settings) => {
            if (settings.isTabPreviewEnabled)
              return settings.update({ isTabPreviewEnabled: false });
          }),
        ]);
      })
      .catch((error) => log("[Tab preview permission update failed]", error));
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      void setTabPreviewsEnabled(
        changes.settings.newValue?.isTabPreviewEnabled === true
      );
    }
  });
}

export async function setTabPreviewsEnabled(value: boolean): Promise<void> {
  requestedEnabled = value;
  const revision = ++settingsRevision;
  if (!value) {
    enabled = false;
    epoch += 1;
    captureRevision += 1;
    if (captureTimer !== undefined) clearTimeout(captureTimer);
    await serialize(async () => {
      clearCachedPreviews();
      await clearStoredPreviews();
    });
    return;
  }
  const granted = await hasPermission();
  if (revision !== settingsRevision) return;
  enabled = granted;
  if (!enabled) {
    await setTabPreviewsEnabled(false);
    return;
  }
  scheduleCapture();
}

/** Must precede mounting the content popup, so it cannot enter a screenshot. */
export function notifyPreviewPopupShown(ownerTabId: number): void {
  visibilityRevisions.set(
    ownerTabId,
    (visibilityRevisions.get(ownerTabId) || 0) + 1
  );
  restoredOwners.delete(ownerTabId);
  shownOwners.add(ownerTabId);
  captureRevision += 1;
  void serialize(async () => {
    removeExpiredSessions();
  });
}

export function notifyPreviewPopupHidden(ownerTabId: number): void {
  const revision = (visibilityRevisions.get(ownerTabId) || 0) + 1;
  visibilityRevisions.set(ownerTabId, revision);
  restoredOwners.delete(ownerTabId);
  shownOwners.delete(ownerTabId);
  captureRevision += 1;
  void serialize(async () => {
    // Loading a persisted session may have completed after the synchronous close.
    // Do not erase a newer Show when the popup was reopened before this task ran.
    if (visibilityRevisions.get(ownerTabId) === revision) {
      restoredOwners.delete(ownerTabId);
      shownOwners.delete(ownerTabId);
    }
    if (removeOwnerSessions(ownerTabId)) await saveSessions();
  });
  void chrome.tabs.get(ownerTabId).then(
    (tab) => {
      if (tab.active) scheduleCapture(tab.windowId);
    },
    () => undefined
  );
}

/** Only the trusted extension preview frame receives this secret via messaging. */
export function openTabPreviewSession(
  ownerTabId: number,
  allowedTabIds: number[],
  ownerDocumentId?: string
): Promise<string | undefined> {
  return serialize(async () => {
    if (
      !enabled ||
      !available ||
      !shownOwners.has(ownerTabId) ||
      !(await hasPermission())
    )
      return;
    const currentEpoch = epoch;
    const revision = captureRevision;
    // Document-bound sessions follow their popup lifetime, not screenshot freshness.
    const ownerRevision = visibilityRevisions.get(ownerTabId);
    const owner = await getTab(ownerTabId);
    const ownerIsCurrent = ownerDocumentId
      ? await probePopupHost(ownerTabId, {
          frameId: 0,
          documentId: ownerDocumentId,
        })
      : true;
    if (
      !isLivePreviewable(owner) ||
      ownerIsCurrent !== true ||
      !shownOwners.has(ownerTabId) ||
      !enabled ||
      currentEpoch !== epoch ||
      ownerRevision !== visibilityRevisions.get(ownerTabId) ||
      (!ownerDocumentId && revision !== captureRevision)
    )
      return;
    removeExpiredSessions();
    removeOwnerSessions(ownerTabId);
    const token = crypto.randomUUID();
    sessions.set(token, {
      token,
      ownerTabId,
      ownerUrl: owner.url!,
      ownerDocumentId,
      tabIds: [
        ...new Set(
          allowedTabIds.filter((id) => Number.isInteger(id) && id >= 0)
        ),
      ],
      expiresAt: Date.now() + SESSION_DURATION,
    });
    await saveSessions();
    return token;
  });
}

export function readTabPreview(
  token: string,
  tabId: number,
  ownerTabId: number
): Promise<ITabPreview | undefined> {
  return serialize(async () => {
    const session = sessions.get(token);
    if (
      !enabled ||
      !session ||
      session.ownerTabId !== ownerTabId ||
      session.expiresAt < Date.now() ||
      !session.tabIds.includes(tabId) ||
      !(await hasPermission())
    )
      return;
    const currentEpoch = epoch;
    const revision = captureRevision;
    const [owner, tab, stored] = await Promise.all([
      getTab(session.ownerTabId),
      getTab(tabId),
      chrome.storage.local.get("settings"),
    ]);
    const preview = previews.get(tabId);
    const ownerIsCurrent = await getOwnerDocumentState(session, owner);
    if (ownerIsCurrent === false) {
      if (removeOwnerSessions(ownerTabId)) await saveSessions();
      return;
    }
    if (
      !isCurrentCapture(revision, currentEpoch) ||
      !isLivePreviewable(owner) ||
      ownerIsCurrent !== true ||
      !isPreviewable(tab) ||
      !preview ||
      preview.url !== tab.url ||
      (stored.settings?.isShowingTabsFromAllWindows === false &&
        owner.windowId !== tab.windowId)
    )
      return;
    preview.lastUsed = Date.now();
    session.expiresAt = Date.now() + SESSION_DURATION;
    // Persist access metadata and token renewal without rewriting screenshots.
    try {
      await saveAccessState();
    } catch (error) {
      log("[Tab preview access persistence unavailable]", String(error));
    }
    if (!isCurrentCapture(revision, currentEpoch)) return;
    // Never expose the cache's URL, owner, or other tabs to the embedding page.
    return {
      dataUrl: preview.dataUrl,
      width: preview.width,
      height: preview.height,
      capturedAt: preview.capturedAt,
    };
  });
}

/** Only availability IDs enter the popup model; image data stays in the trusted frame. */
export function getAvailableTabPreviewIds(
  tabs: chrome.tabs.Tab[]
): Promise<number[]> {
  return serialize(async () => {
    const currentEpoch = epoch;
    if (
      !enabled ||
      !available ||
      !(await hasPermission()) ||
      currentEpoch !== epoch
    )
      return [];
    return tabs
      .filter((tab) => {
        if (!isPreviewable(tab)) return false;
        const preview = previews.get(tab.id!);
        return preview?.url === tab.url;
      })
      .map((tab) => tab.id!);
  });
}

function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = queue.then(action);
  queue = result.catch((error) => {
    log("[Tab preview storage unavailable]", String(error));
  });
  return result;
}

async function loadState(): Promise<void> {
  try {
    const revision = settingsRevision;
    // Local screenshots must never become readable to injected page scripts.
    await chrome.storage.local.setAccessLevel({
      accessLevel: "TRUSTED_CONTEXTS",
    });
    const settings = await chrome.storage.local.get("settings");
    let loadRevision = revision;
    let loadDesired = settings.settings?.isTabPreviewEnabled === true;
    // A pending enable must not be mistaken for an explicit disable at startup.
    // Recheck permissions too: the initial snapshot may predate a new grant.
    do {
      if (loadRevision !== settingsRevision) {
        loadRevision = settingsRevision;
        loadDesired = requestedEnabled;
      }
      enabled = loadDesired && (await hasPermission());
    } while (loadRevision !== settingsRevision);
    available = true;
    if (!enabled) {
      await clearStoredPreviews();
      return;
    }
    // onStartup has queued a reset behind initialization; do not restore old images.
    if (clearingOnStartup) return;
    const loadEpoch = epoch;
    const [storedSession, live, local] = await Promise.all([
      chrome.storage.session.get([CACHE_KEY, SESSIONS_KEY, USAGE_KEY]),
      chrome.tabs.query({}),
      chrome.storage.local.get([CACHE_KEY, USAGE_KEY]),
    ]);
    while (loadRevision !== settingsRevision) {
      loadRevision = settingsRevision;
      loadDesired = requestedEnabled;
      enabled = loadDesired && (await hasPermission());
    }
    // A disable or browser startup queued a clear while these reads were pending.
    if (!enabled || loadEpoch !== epoch || clearingOnStartup) return;
    // Migrate any surviving legacy session cache without replacing a local cache.
    const storedPreviews = local[CACHE_KEY] ?? storedSession[CACHE_KEY] ?? [];
    const storedUsage = local[USAGE_KEY] ?? storedSession[USAGE_KEY];
    const openTabs = new Map(live.map((tab) => [tab.id, tab]));
    for (const entry of (Array.isArray(storedPreviews)
      ? storedPreviews
      : []) as ICachedPreview[]) {
      if (!entry) continue;
      const tab = openTabs.get(entry.tabId);
      if (
        isPreviewable(tab) &&
        tab.url === entry.url &&
        typeof entry.dataUrl === "string" &&
        entry.dataUrl.startsWith("data:image/jpeg;base64,") &&
        Number.isFinite(entry.capturedAt) &&
        Number.isFinite(entry.lastUsed) &&
        entry.width > 0 &&
        entry.height > 0
      ) {
        const lastUsed = storedUsage?.[entry.tabId];
        if (Number.isFinite(lastUsed))
          entry.lastUsed = Math.max(entry.lastUsed, lastUsed);
        previews.set(entry.tabId, entry);
      }
    }
    const savedSessions: IPreviewSession[] = Array.isArray(
      storedSession[SESSIONS_KEY]
    )
      ? storedSession[SESSIONS_KEY]
      : [];
    // Probe owners together so a busy renderer cannot delay every other session.
    const restoredSessions = await Promise.all(
      savedSessions.map(async (session) => {
        if (
          !session ||
          typeof session.token !== "string" ||
          !Array.isArray(session.tabIds) ||
          !(session.expiresAt > Date.now()) ||
          (session.ownerDocumentId !== undefined &&
            (typeof session.ownerDocumentId !== "string" ||
              !session.ownerDocumentId))
        )
          return;
        const ownerIsCurrent = await getOwnerDocumentState(
          session,
          openTabs.get(session.ownerTabId)
        );
        // An unknown result retains the token for retry, but never authorizes a read.
        if (ownerIsCurrent !== false) return session;
      })
    );
    if (!enabled || loadEpoch !== epoch || clearingOnStartup) {
      clearCachedPreviews();
      return;
    }
    for (const session of restoredSessions) {
      if (session) {
        sessions.set(session.token, session);
        if (!visibilityRevisions.has(session.ownerTabId)) {
          shownOwners.add(session.ownerTabId);
          restoredOwners.add(session.ownerTabId);
        }
      }
    }
    await saveCache();
    await saveSessions();
    await chrome.storage.session.remove([CACHE_KEY, USAGE_KEY]);
    scheduleCapture();
  } catch (error) {
    available = false;
    previews.clear();
    sessions.clear();
    log("[Tab preview storage unavailable]", String(error));
  }
}

function clearCachedPreviews(): void {
  for (const ownerTabId of restoredOwners) shownOwners.delete(ownerTabId);
  restoredOwners.clear();
  previews.clear();
  sessions.clear();
}

async function clearStoredPreviews(): Promise<void> {
  await Promise.all([
    chrome.storage.local.remove([CACHE_KEY, USAGE_KEY]),
    // Session entries include legacy screenshots and temporary access tokens.
    chrome.storage.session.remove([CACHE_KEY, SESSIONS_KEY, USAGE_KEY]),
  ]);
}

function invalidateTab(
  tabId: number,
  closing = false,
  invalidateOwner = true
): void {
  // Invalidate captures before the asynchronous cache deletion is processed.
  captureRevision += 1;
  // An in-document navigation can leave the popup mounted until its close event.
  if (closing) {
    visibilityRevisions.set(tabId, (visibilityRevisions.get(tabId) || 0) + 1);
    restoredOwners.delete(tabId);
    shownOwners.delete(tabId);
  }
  if (!enabled && available && previews.size === 0 && sessions.size === 0)
    return;
  void serialize(async () => {
    const removed = previews.delete(tabId);
    // URL-only changes invalidate image content, but can preserve document-bound owners.
    let changed = removeOwnerSessions(tabId, !invalidateOwner);
    if (closing) {
      for (const session of sessions.values()) {
        if (session.tabIds.includes(tabId)) changed = true;
        session.tabIds = session.tabIds.filter((id) => id !== tabId);
      }
    }
    if (removed) await saveCache();
    if (changed) await saveSessions();
  });
}

function removeOwnerSessions(
  ownerTabId: number,
  keepDocumentSessions = false
): boolean {
  let changed = false;
  let retained = false;
  for (const [token, session] of sessions) {
    if (session.ownerTabId === ownerTabId) {
      if (keepDocumentSessions && session.ownerDocumentId) {
        retained = true;
        continue;
      }
      sessions.delete(token);
      changed = true;
    }
  }
  if (!retained && restoredOwners.delete(ownerTabId))
    shownOwners.delete(ownerTabId);
  return changed;
}

function removeExpiredSessions(): void {
  for (const [token, session] of sessions) {
    if (session.expiresAt < Date.now()) {
      sessions.delete(token);
      if (restoredOwners.delete(session.ownerTabId)) {
        shownOwners.delete(session.ownerTabId);
      }
    }
  }
}

async function saveSessions(): Promise<void> {
  if (available) {
    await chrome.storage.session.set({
      [SESSIONS_KEY]: [...sessions.values()],
    });
  }
}

async function saveCache(): Promise<void> {
  if (!available) return;
  const [allBytes, ownBytes] = await Promise.all([
    chrome.storage.local.getBytesInUse(null),
    chrome.storage.local.getBytesInUse(CACHE_KEY),
  ]);
  const budget = Math.max(
    0,
    Math.min(MAX_CACHE_BYTES, LOCAL_STORAGE_BUDGET - allBytes + ownBytes)
  );
  const entries = [...previews.values()].sort(
    (a, b) => b.lastUsed - a.lastUsed
  );
  previews.clear();
  let bytes = 0;
  for (const entry of entries) {
    // Account conservatively for both the stored and in-memory encoded string.
    const entryBytes = entry.dataUrl.length * 2 + entry.url.length * 2 + 1024;
    if (previews.size < MAX_PREVIEWS && bytes + entryBytes <= budget) {
      previews.set(entry.tabId, entry);
      bytes += entryBytes;
    }
  }
  await chrome.storage.local.set({
    [CACHE_KEY]: [...previews.values()],
    [USAGE_KEY]: getUsage(),
  });
}

function getUsage(): Record<string, number> {
  return Object.fromEntries(
    [...previews.values()].map((entry) => [entry.tabId, entry.lastUsed])
  );
}

async function saveAccessState(): Promise<void> {
  if (available) {
    await Promise.all([
      chrome.storage.local.set({ [USAGE_KEY]: getUsage() }),
      saveSessions(),
    ]);
  }
}

function scheduleCapture(windowId?: number): void {
  if (!enabled || clearingOnStartup) return;
  pendingWindowId = windowId;
  if (captureTimer !== undefined) clearTimeout(captureTimer);
  captureTimer = setTimeout(() => {
    captureTimer = undefined;
    void captureCurrentTab(pendingWindowId);
  }, Math.max(CAPTURE_DELAY, lastCapture + CAPTURE_INTERVAL - Date.now()));
}

async function captureCurrentTab(windowId?: number): Promise<void> {
  await queue;
  if (!enabled || !available || clearingOnStartup) return;
  if (capturing) {
    scheduleCapture(windowId);
    return;
  }
  capturing = true;
  const revision = captureRevision;
  const currentEpoch = epoch;
  try {
    if (!(await hasPermission())) return;
    const window =
      windowId === undefined
        ? await chrome.windows.getLastFocused()
        : await chrome.windows.get(windowId);
    if (!window.focused || window.id === undefined) return;
    const [tab] = await chrome.tabs.query({
      active: true,
      windowId: window.id,
    });
    if (!isLivePreviewable(tab) || tab.status !== "complete") return;
    if (shownOwners.has(tab.id!)) return;
    const existing = previews.get(tab.id!);
    if (
      existing &&
      existing.url === tab.url &&
      Date.now() - existing.capturedAt < SAME_PAGE_INTERVAL
    )
      return;
    if (Date.now() - lastCapture < CAPTURE_INTERVAL) {
      scheduleCapture(window.id);
      return;
    }
    if (!isCurrentCapture(revision, currentEpoch)) return;
    lastCapture = Date.now();
    const screenshot = await chrome.tabs.captureVisibleTab(window.id, {
      // Capture near-lossless; the single lossy encode happens after resizing.
      format: "jpeg",
      quality: 92,
    });
    if (!isCurrentCapture(revision, currentEpoch)) return;
    const preview = await resizeScreenshot(screenshot);
    const [latestTab, latestWindow] = await Promise.all([
      getTab(tab.id!),
      chrome.windows.get(window.id),
    ]);
    if (
      !isCurrentCapture(revision, currentEpoch) ||
      !isLivePreviewable(latestTab) ||
      !latestTab.active ||
      latestTab.url !== tab.url ||
      latestTab.windowId !== tab.windowId ||
      !latestWindow.focused ||
      shownOwners.has(tab.id!)
    )
      return;
    await serialize(async () => {
      if (!isCurrentCapture(revision, currentEpoch)) return;
      previews.set(tab.id!, {
        ...preview,
        tabId: tab.id!,
        url: tab.url!,
        capturedAt: Date.now(),
        lastUsed: Date.now(),
      });
      await saveCache();
    });
  } catch (error) {
    // Closing/navigation and browser UI restrictions can invalidate a capture.
    log("[Tab preview capture skipped]", String(error));
  } finally {
    capturing = false;
  }
}

function isCurrentCapture(revision: number, currentEpoch: number): boolean {
  return enabled && revision === captureRevision && currentEpoch === epoch;
}

/** Cached snapshots remain readable while their unchanged tab is discarded. */
function isPreviewable(tab?: chrome.tabs.Tab): tab is chrome.tabs.Tab {
  return (
    !!tab &&
    Number.isInteger(tab.id) &&
    !tab.incognito &&
    typeof tab.url === "string" &&
    /^https?:\/\//.test(tab.url)
  );
}

function isLivePreviewable(tab?: chrome.tabs.Tab): tab is chrome.tabs.Tab {
  return isPreviewable(tab) && !tab.discarded;
}

function getOwnerDocumentState(
  session: IPreviewSession,
  owner?: chrome.tabs.Tab
): Promise<boolean | undefined> {
  if (!isLivePreviewable(owner)) return Promise.resolve(false);
  if (!session.ownerDocumentId)
    return Promise.resolve(owner.url === session.ownerUrl);
  return probePopupHost(session.ownerTabId, {
    frameId: 0,
    documentId: session.ownerDocumentId,
  });
}

async function getTab(tabId: number): Promise<chrome.tabs.Tab | undefined> {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return undefined;
  }
}

function hasPermission(): Promise<boolean> {
  return chrome.permissions
    .contains({ origins: ["<all_urls>"] })
    .catch(() => false);
}

async function resizeScreenshot(
  dataUrl: string
): Promise<Omit<ITabPreview, "capturedAt">> {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const ratio = Math.min(1, 1040 / bitmap.width, 780 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));
    // The project's DOM typings predate OffscreenCanvas.convertToBlob.
    const canvas = new OffscreenCanvas(width, height) as OffscreenCanvas & {
      convertToBlob(options: { type: string; quality: number }): Promise<Blob>;
    };
    const context = canvas.getContext(
      "2d"
    ) as OffscreenCanvasRenderingContext2D | null;
    if (!context) throw new Error("Screenshot resizing is unavailable");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const resized = await canvas.convertToBlob({
      type: "image/jpeg",
      quality: 0.8,
    });
    const bytes = new Uint8Array(await resized.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return { dataUrl: `data:image/jpeg;base64,${btoa(binary)}`, width, height };
  } finally {
    bitmap.close();
  }
}
