import { getPublicTabMetadata } from "../../ranking/policy";
import {
  isActivityCollectionEnabled,
  onActivityBoundary,
  queueActivity,
  requestActivity,
} from "../collection";
import type { IActivityContext } from "../collection";
import type { IStatisticsFocusContext } from "../statistics/contracts";
import type { IFocusTarget, IFocusTime } from "./contracts";

export const FOCUS_ALARM_NAME = "activity-focus-checkpoint";

interface IObserverDependencies {
  request: <T>(
    task: (context: IActivityContext) => Promise<T>
  ) => Promise<T | null>;
  readWindow: () => Promise<chrome.windows.Window>;
  readIdle: () => Promise<chrome.idle.IdleState>;
  now: () => IFocusTime;
  onFocus: (active: boolean) => void;
}

/** Serialized scheduling avoids a late clear removing a newly created alarm. */
export class FocusAlarmScheduler {
  private tail = Promise.resolve();

  constructor(
    private dependencies: {
      enabled: () => boolean;
      get: () => Promise<unknown>;
      start: () => Promise<void> | void;
      stop: () => Promise<unknown>;
    }
  ) {}

  update(): Promise<void> {
    const deps = this.dependencies;
    this.tail = this.tail
      .then(async () => {
        if (!deps.enabled()) {
          await deps.stop();
          return;
        }
        const alarm = await deps.get();
        if (deps.enabled() && !alarm) await deps.start();
      })
      .catch(() => {
        // Event-driven persistence remains available after an alarm API failure.
      });
    return this.tail;
  }
}

/** Serial collection owns observations; Chrome snapshots may not overtake them. */
export class FocusObserver {
  private revision = 0;

  constructor(private dependencies: IObserverDependencies) {}

  changed(): void {
    this.revision++;
  }

  async record(
    context: IActivityContext,
    target: IFocusTarget | null,
    time: IFocusTime,
    onlyTabId?: number
  ): Promise<boolean> {
    try {
      const repository = context.services.repository;
      if (onlyTabId !== undefined) {
        const state = await repository.getFocusState();
        if (state?.current?.tabId !== onlyTabId) return false;
      }
      let confirmedOnly = false;
      if (target) {
        let idle: chrome.idle.IdleState;
        try {
          idle = await this.dependencies.readIdle();
        } catch {
          // Never extend an interval when the system's activity is unknown.
          await repository.observeFocus(
            context.control,
            context.session,
            null,
            time,
            true
          );
          return false;
        }
        if (idle !== "active") {
          target = null;
          confirmedOnly = true;
        }
      }
      const ledger = await repository.observeFocus(
        context.control,
        context.session,
        target,
        time,
        confirmedOnly
      );
      if (!ledger) return false;
      this.dependencies.onFocus(ledger.current !== null);
      return true;
    } catch {
      // A failed statistics checkpoint must not suppress original browser events.
      return false;
    }
  }

  prepare(): Promise<IStatisticsFocusContext | null> {
    return this.dependencies
      .request(async (context) => {
        const revision = this.revision;
        const time = this.dependencies.now();
        const window = await this.dependencies.readWindow();
        if (revision !== this.revision) return null;
        const tab = window.tabs?.find((entry) => entry.active);
        let target: IFocusTarget | null = null;
        if (
          window.focused &&
          window.id !== undefined &&
          tab?.id !== undefined &&
          tab.windowId === window.id &&
          getPublicTabMetadata(tab)
        ) {
          const page = await context.services.identity.identify(
            tab,
            context.control
          );
          const tabKey =
            page &&
            (await context.services.runtime.getTabKey(tab.id, context.control));
          if (!page || !tabKey || revision !== this.revision) return null;
          const written = await context.services.repository.write(
            context.control,
            {
              pages: [
                {
                  recordVersion: 1,
                  dataEpoch: context.control.dataEpoch,
                  collectionRevision: context.control.collectionRevision,
                  createdAt: time.at,
                  pageKey: page.pageKey,
                  identityVersion: page.identityVersion,
                  title: page.title,
                  domain: page.domain,
                  firstSeenAt: time.at,
                  lastSeenAt: time.at,
                },
              ],
            }
          );
          if (written.status !== "written" || revision !== this.revision)
            return null;
          target = {
            tabId: tab.id,
            windowId: window.id,
            tabKey,
            pageKey: page.pageKey,
            domain: page.domain,
          };
        }
        if (
          revision !== this.revision ||
          !(await this.record(context, target, time))
        )
          return null;
        return {
          dataEpoch: context.control.dataEpoch,
          collectionRevision: context.control.collectionRevision,
          runtimeSessionId: context.session.runtimeSessionId,
        };
      })
      .catch(() => null);
  }
}

let focusActive: boolean | undefined;
let initialized = false;
let checkpointWake = false;
const alarmScheduler = new FocusAlarmScheduler({
  enabled: () => isActivityCollectionEnabled() && focusActive !== false,
  get: () => chrome.alarms.get(FOCUS_ALARM_NAME),
  start: () =>
    chrome.alarms.create(FOCUS_ALARM_NAME, {
      delayInMinutes: 1,
      periodInMinutes: 1,
    }),
  stop: () => chrome.alarms.clear(FOCUS_ALARM_NAME),
});
const observer = new FocusObserver({
  request: requestActivity,
  readWindow: () => chrome.windows.getLastFocused({ populate: true }),
  readIdle: () =>
    new Promise((resolve, reject) => {
      chrome.idle.queryState(60, (state) => {
        const error = chrome.runtime.lastError;
        if (error) reject(error);
        else resolve(state);
      });
    }),
  now: () => ({ at: Date.now(), monotonic: performance.now() }),
  onFocus(active) {
    focusActive = active;
    updateAlarm();
  },
});

export function noteActivityFocusObservation(): void {
  checkpointWake = false;
  observer.changed();
}

export function isActivityFocusCheckpointWake(): boolean {
  return checkpointWake;
}

export function recordActivityFocus(
  context: IActivityContext,
  target: IFocusTarget | null,
  time: IFocusTime,
  onlyTabId?: number
): Promise<boolean> {
  return observer.record(context, target, time, onlyTabId);
}

/** Called only by an alarm, startup reconciliation, or the trusted statistics path. */
export function prepareStatisticsFocus(): Promise<IStatisticsFocusContext | null> {
  return observer.prepare();
}

export function initActivityFocus(): void {
  if (initialized) return;
  initialized = true;
  chrome.idle?.onStateChanged?.addListener((state) => {
    noteActivityFocusObservation();
    const time = { at: Date.now(), monotonic: performance.now() };
    if (state === "active") {
      void prepareStatisticsFocus();
    } else {
      queueActivity((context) =>
        observer.record(context, null, time).then(() => {})
      );
    }
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === FOCUS_ALARM_NAME) {
      checkpointWake = true;
      void prepareStatisticsFocus();
    }
  });
  onActivityBoundary(() => {
    observer.changed();
    focusActive = undefined;
    updateAlarm();
  });
}

function updateAlarm(): void {
  if (!initialized) return;
  void alarmScheduler.update();
}
