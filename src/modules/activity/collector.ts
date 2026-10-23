import uuid from "../../platform/uuid";
import { getPublicTabMetadata } from "../ranking/policy";
import {
  interruptDecisionOwner,
  observeDecisionActivation,
} from "./decision-recorder";
import { onActivityBoundary, queueActivity } from "./collection";
import type { IActivityContext } from "./collection";
import type { IBehaviorEvent, IPageRecord } from "./contracts";

interface IObservationTime {
  at: number;
  monotonic: number;
}
interface IEventSource {
  eventId: string;
  producerSeq: number;
}
interface IObservedTab {
  id: number;
  windowId: number;
  tabKey: string;
  pageKey: string;
}
interface IFocusedInterval extends IObservedTab, IObservationTime {}
type Association = { decisionId: string; actionId: string } | null;

/** Original Chrome events, independently of MRU's intentional event suppression. */
export class ActivityCollector {
  private observed = new Map<number, IObservedTab>();
  private focused: IFocusedInterval | undefined;
  private focusedWindowId: number | null = null;
  private boundary = 0;
  private producerId = uuid();
  private producerSeq = 0;

  constructor(
    private queue = queueActivity,
    private activate = observeDecisionActivation,
    private readTab = (id: number) => chrome.tabs.get(id),
    private activeTab = async (windowId: number) =>
      (await chrome.tabs.query({ windowId, active: true }))[0]
  ) {}

  reset(): void {
    this.boundary++;
    this.producerId = uuid();
    this.producerSeq = 0;
    this.observed.clear();
    this.focused = undefined;
  }

  setFocusedWindow(windowId: number | null): void {
    this.focusedWindowId = windowId;
  }

  created(tab: chrome.tabs.Tab, time: IObservationTime): void {
    const snapshot = { ...tab };
    this.enqueue(async (context, boundary, source) => {
      const observed = await this.identify(snapshot, context, time);
      if (!observed || boundary !== this.boundary) return;
      await this.write(context, observed, "tab_created", time, source);
    });
  }

  activated(info: chrome.tabs.TabActiveInfo, time: IObservationTime): void {
    const association = this.activate(info.tabId, time.at);
    const focused = this.focusedWindowId === info.windowId;
    this.enqueue(async (context, boundary, source) => {
      const tab = await this.readTab(info.tabId).catch(() => undefined);
      if (boundary !== this.boundary) return;
      const observed = tab && (await this.identify(tab, context, time));
      if (!observed) {
        this.focused = undefined;
        return;
      }
      const previous = focused ? this.focused : undefined;
      const changesPage =
        previous?.tabKey !== observed.tabKey ||
        previous?.pageKey !== observed.pageKey;
      await this.write(
        context,
        observed,
        "activated",
        time,
        source,
        changesPage ? previous : undefined,
        association
      );
      if (boundary === this.boundary && focused && changesPage)
        this.focused = { ...observed, ...time };
    });
  }

  updated(
    tabId: number,
    change: chrome.tabs.TabChangeInfo,
    tab: chrome.tabs.Tab,
    time: IObservationTime
  ): void {
    if (
      change.url === undefined &&
      change.status !== "loading" &&
      change.title === undefined
    )
      return;
    const snapshot = { ...tab };
    const navigated = change.url !== undefined || change.status === "loading";
    this.enqueue(async (context, boundary, source) => {
      const observed = await this.identify(snapshot, context, time);
      if (boundary !== this.boundary) return;
      if (!observed) {
        this.observed.delete(tabId);
        if (this.focused?.id === tabId) this.focused = undefined;
        return;
      }
      if (!navigated) return;
      const previous = this.focused?.id === tabId ? this.focused : undefined;
      await this.write(context, observed, "navigated", time, source, previous);
      if (
        boundary === this.boundary &&
        (previous ||
          (!this.focused &&
            snapshot.active &&
            snapshot.windowId === this.focusedWindowId))
      )
        this.focused = { ...observed, ...time };
    });
  }

  removed(tabId: number, time: IObservationTime): void {
    interruptDecisionOwner(tabId);
    this.enqueue(async (context, _boundary, source) => {
      const observed = this.observed.get(tabId);
      const interval = this.focused?.id === tabId ? this.focused : undefined;
      if (observed)
        await this.write(context, observed, "closed", time, source, interval);
      if (interval) this.focused = undefined;
      this.observed.delete(tabId);
      await context.services.runtime.removeTab(tabId, context.control);
    });
  }

  replaced(addedId: number, removedId: number, time: IObservationTime): void {
    this.enqueue(async (context, boundary, source) => {
      const previous = this.observed.get(removedId);
      await context.services.runtime.replaceTab(
        addedId,
        removedId,
        context.control
      );
      const tab = await this.readTab(addedId).catch(() => undefined);
      if (boundary !== this.boundary) return;
      this.observed.delete(removedId);
      const observed = tab && (await this.identify(tab, context, time));
      if (observed)
        await this.write(context, observed, "replaced", time, source);
      if (previous && this.focused?.id === removedId)
        this.focused = observed ? { ...observed, ...time } : undefined;
    });
  }

  windowFocused(windowId: number, time: IObservationTime): void {
    const isFocused = windowId !== chrome.windows.WINDOW_ID_NONE;
    this.focusedWindowId = isFocused ? windowId : null;
    this.enqueue(async (context, boundary, source) => {
      const previous = this.focused;
      this.focused = undefined;
      if (!isFocused) {
        if (previous)
          await this.write(
            context,
            previous,
            "window_blur",
            time,
            source,
            previous
          );
        return;
      }
      if (boundary !== this.boundary) return;
      const tab = await this.activeTab(windowId).catch(() => undefined);
      const observed = tab && (await this.identify(tab, context, time));
      if (!observed || boundary !== this.boundary) return;
      await this.write(
        context,
        observed,
        "window_focus",
        time,
        source,
        previous
      );
      if (boundary === this.boundary) this.focused = { ...observed, ...time };
    });
  }

  private enqueue(
    task: (
      context: IActivityContext,
      boundary: number,
      source: IEventSource
    ) => Promise<void>
  ): void {
    const boundary = this.boundary;
    const source = { eventId: uuid(), producerSeq: this.producerSeq++ };
    this.queue(async (context) => {
      if (boundary === this.boundary) await task(context, boundary, source);
    });
  }

  private async identify(
    tab: chrome.tabs.Tab,
    context: IActivityContext,
    time: IObservationTime
  ): Promise<IObservedTab | null> {
    const boundary = this.boundary;
    if (
      tab.id === undefined ||
      tab.windowId === undefined ||
      !getPublicTabMetadata(tab)
    )
      return null;
    const page = await context.services.identity.identify(tab, context.control);
    const tabKey =
      page &&
      (await context.services.runtime.getTabKey(tab.id, context.control));
    if (!page || !tabKey || boundary !== this.boundary) return null;
    const record: IPageRecord = {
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
    };
    const written = await context.services.repository.write(context.control, {
      pages: [record],
    });
    if (written.status !== "written" || boundary !== this.boundary) return null;
    const observed = {
      id: tab.id,
      windowId: tab.windowId,
      tabKey,
      pageKey: page.pageKey,
    };
    if (this.observed.size < 2_000 || this.observed.has(tab.id))
      this.observed.set(tab.id, observed);
    return observed;
  }

  private async write(
    context: IActivityContext,
    tab: IObservedTab,
    kind: IBehaviorEvent["kind"],
    time: IObservationTime,
    source: IEventSource,
    previous?: IFocusedInterval,
    association: Association = null
  ): Promise<void> {
    const monotonic = previous ? time.monotonic - previous.monotonic : NaN;
    const elapsed = previous ? time.at - previous.at : NaN;
    const duration =
      Number.isFinite(monotonic) &&
      monotonic >= 0 &&
      elapsed >= 0 &&
      Math.abs(elapsed - monotonic) < 5_000
        ? Math.round(monotonic)
        : null;
    const event: IBehaviorEvent = {
      recordVersion: 1,
      dataEpoch: context.control.dataEpoch,
      collectionRevision: context.control.collectionRevision,
      createdAt: time.at,
      eventId: source.eventId,
      kind,
      runtimeSessionId: context.session.runtimeSessionId,
      workerRunId: context.session.workerRunId,
      producerId: this.producerId,
      producerSeq: source.producerSeq,
      occurredAt: time.at,
      receivedAt: Date.now(),
      timeQuality: "estimated",
      tabKey: tab.tabKey,
      pageKey: tab.pageKey,
      windowId: tab.windowId,
      previousTabKey: previous?.tabKey || null,
      previousPageKey: previous?.pageKey || null,
      activationCause: association
        ? "popup_confirm"
        : kind === "activated"
        ? "browser_unknown"
        : "unknown",
      relatedDecisionId: association?.decisionId || null,
      actionId: association?.actionId || null,
      // On a transition this closes the explicitly linked preceding interval.
      // On close/blur the linked interval belongs to the event's own tab.
      focusedDurationMs: duration,
      durationQuality: duration === null ? "unknown" : "estimated",
      navigationKind: kind === "navigated" ? "unknown" : null,
      eligibilityVersion: "1",
    };
    await context.services.repository.write(context.control, {
      events: [event],
    });
  }
}

let initialized = false;
export function initActivityCollector(): void {
  if (initialized) return;
  initialized = true;
  const collector = new ActivityCollector();
  onActivityBoundary(() => collector.reset());
  const time = (): IObservationTime => ({
    at: Date.now(),
    monotonic: performance.now(),
  });
  chrome.tabs.onCreated.addListener((tab) => collector.created(tab, time()));
  chrome.tabs.onActivated.addListener((info) =>
    collector.activated({ ...info }, time())
  );
  chrome.tabs.onUpdated.addListener((id, change, tab) =>
    collector.updated(id, { ...change }, { ...tab }, time())
  );
  chrome.tabs.onRemoved.addListener((id) => collector.removed(id, time()));
  chrome.tabs.onReplaced.addListener((added, removed) =>
    collector.replaced(added, removed, time())
  );
  let focusRevision = 0;
  chrome.windows.onFocusChanged.addListener((id) => {
    focusRevision++;
    collector.windowFocused(id, time());
  });
  void chrome.windows
    .getLastFocused()
    .then((window) => {
      if (!focusRevision)
        collector.setFocusedWindow(
          window.focused && window.id !== undefined ? window.id : null
        );
    })
    .catch(() => {});
}
