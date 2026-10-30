import { showPageNotice } from "../../platform/chrome/page-notice";
import { SettingsService } from "../settings/service";
import { popupOpeningFailureText, SwitcherMessage } from "./contracts";
import type {
  IPopupOpeningFailure,
  PopupOpeningFailureCode,
} from "./contracts";
import type { IPopupMessageTarget } from "./popup-host";

const KEY = "popupOpeningFailures";
const attempts = new Map<number, { indicated: boolean }>();
let tail = Promise.resolve();
let order = 0;

function validFailures(saved: unknown): IPopupOpeningFailure[] {
  if (!Array.isArray(saved)) return [];
  return saved
    .slice(-20)
    .filter(
      (item) =>
        item &&
        Number.isSafeInteger(item.tabId) &&
        Number.isFinite(item.time) &&
        item.time <= Date.now() &&
        Date.now() - item.time < 600000 &&
        ["connection", "permission", "restricted"].includes(item.code)
    )
    .map(({ tabId, time, code }) => ({ tabId, time, code }));
}

function enqueue(task: () => Promise<void>) {
  tail = tail.then(task).catch(() => {});
}

export async function getPopupOpeningFailure(
  tabId: number
): Promise<IPopupOpeningFailure | null> {
  const saved = (await chrome.storage.session.get(KEY))[KEY];
  return validFailures(saved).find((item) => item.tabId === tabId) || null;
}

/** Feedback never blocks an opening and never executes the requested tab action. */
export function beginPopupOpening(
  tabId: number,
  target: IPopupMessageTarget = { frameId: 0 }
) {
  const attempt = { indicated: attempts.get(tabId)?.indicated || false };
  attempts.set(tabId, attempt);
  let finished = false;
  const timer = setTimeout(
    () =>
      enqueue(async () => {
        if (finished || attempts.get(tabId) !== attempt) return;
        attempt.indicated = true;
        await Promise.allSettled([
          chrome.action?.setBadgeText({ tabId, text: "…" }),
          chrome.action?.setTitle({ tabId, title: "Opening TabPop…" }),
        ]);
      }),
    700
  );
  return (
    success: boolean,
    cancelled = false,
    code: PopupOpeningFailureCode = "connection"
  ) => {
    finished = true;
    clearTimeout(timer);
    const stamp = (order = Math.max(Date.now(), order + 1));
    enqueue(async () => {
      if (attempts.get(tabId) !== attempt) return;
      try {
        const saved = await chrome.storage.session
          .get(KEY)
          .catch(() => ({} as Record<string, unknown>));
        const previous = validFailures(saved[KEY]);
        const failed = !success && !cancelled;
        if (
          !failed &&
          !attempt.indicated &&
          !previous.some((entry) => entry.tabId === tabId)
        )
          return;
        const repeated = previous.some(
          (entry) =>
            entry.tabId === tabId &&
            entry.code === code &&
            stamp - entry.time < 10000
        );
        const failures = previous.filter(
          (entry) => entry.tabId !== tabId && stamp - entry.time < 600000
        );
        if (!success && !cancelled)
          failures.push({ tabId, time: Date.now(), code });
        await chrome.storage.session
          .set({ [KEY]: failures.slice(-20) })
          .catch(() => {});
        if (attempts.get(tabId) !== attempt) return;
        await Promise.allSettled([
          chrome.action?.setBadgeBackgroundColor({ tabId, color: "#bb7b13" }),
          chrome.action?.setBadgeText({ tabId, text: failed ? "!" : "" }),
          chrome.action?.setTitle({
            tabId,
            title: failed
              ? popupOpeningFailureText(code)
              : "Popup tab switcher: Settings",
          }),
        ]);
        const settings = await SettingsService.getSettings().catch(() => ({
          themeMode: "auto" as const,
        }));
        if (attempts.get(tabId) !== attempt || (repeated && failed)) return;
        void chrome.scripting
          .executeScript({
            target: {
              tabId,
              ...(target.documentId
                ? { documentIds: [target.documentId] }
                : { frameIds: [0] }),
            },
            world: "ISOLATED",
            func: showPageNotice,
            args: [
              {
                order: stamp,
                text: failed ? popupOpeningFailureText(code) : "",
                dark:
                  settings.themeMode === "auto"
                    ? null
                    : settings.themeMode === "dark",
                action: SwitcherMessage.OpenPopupDiagnostics,
                expiresAt: stamp + 5000,
              },
            ],
          })
          .catch(() => {});
      } finally {
        if (attempts.get(tabId) === attempt) attempts.delete(tabId);
      }
    });
  };
}
