import type { IBehaviorEvent, ICollectionToken } from "../contracts";
import { ActivityStorageError } from "../database";
import {
  FOCUS_LEASE_MS,
  IFocusLedger,
  IFocusSession,
  IFocusTarget,
  IFocusTime,
} from "./contracts";

export interface IFocusUpdate {
  ledger: IFocusLedger;
  event: IBehaviorEvent | null;
}

/** Captured observation order and a short confirmation lease bound unknown gaps. */
export function advanceFocus(
  previous: IFocusLedger | null,
  token: ICollectionToken,
  session: IFocusSession,
  target: IFocusTarget | null,
  time: IFocusTime,
  intervalId: string,
  receivedAt: number
): IFocusUpdate | null {
  validateObservation(token, session, target, time);
  if (previous?.dataEpoch !== token.dataEpoch) previous = null;
  const sameWorker = previous?.workerRunId === session.workerRunId;
  if (
    previous &&
    (previous.retiredWorkerRunIds.includes(session.workerRunId) ||
      (sameWorker && time.monotonic < previous.monotonic))
  )
    return null;
  if (
    previous &&
    sameWorker &&
    time.at === previous.observedAt &&
    time.monotonic === previous.monotonic &&
    sameTarget(previous.current, target) &&
    previous.collectionRevision === token.collectionRevision &&
    previous.runtimeSessionId === session.runtimeSessionId
  )
    return { ledger: previous, event: null };
  const gap = previous ? time.at - previous.observedAt : 0;
  const clockMatches =
    !sameWorker ||
    !previous ||
    Math.abs(gap - (time.monotonic - previous.monotonic)) < 5_000;
  const continuous =
    !!previous &&
    previous.runtimeSessionId === session.runtimeSessionId &&
    previous.collectionRevision === token.collectionRevision &&
    gap >= 0 &&
    gap <= FOCUS_LEASE_MS &&
    clockMatches;
  const current = previous?.current;
  const keepInterval = continuous && sameTarget(current || null, target);
  const ledger: IFocusLedger = {
    key: "focusLedger",
    recordVersion: 1,
    dataEpoch: token.dataEpoch,
    collectionRevision: token.collectionRevision,
    runtimeSessionId: session.runtimeSessionId,
    workerRunId: session.workerRunId,
    trackingSinceAt: previous?.trackingSinceAt ?? time.at,
    version: (previous?.version || 0) + 1,
    // A backwards wall clock cannot establish a new interval until it catches up.
    observedAt: Math.max(previous?.observedAt ?? time.at, time.at),
    monotonic: time.monotonic,
    retiredWorkerRunIds: previous
      ? [
          ...new Set([
            ...previous.retiredWorkerRunIds,
            ...(sameWorker ? [] : [previous.workerRunId]),
          ]),
        ].slice(-16)
      : [],
    current:
      keepInterval && current
        ? { ...current, confirmedThrough: time.at }
        : target && gap >= 0
        ? {
            tabId: target.tabId,
            windowId: target.windowId,
            tabKey: target.tabKey,
            pageKey: target.pageKey,
            domain: target.domain,
            intervalId,
            startedAt: time.at,
            confirmedThrough: time.at,
          }
        : null,
  };
  return {
    ledger,
    event:
      current && !keepInterval
        ? completedFocus(
            previous!,
            continuous ? time.at : current.confirmedThrough,
            receivedAt
          )
        : null,
  };
}

/** Pause seals only already-confirmed evidence, never assumes the tail stayed active. */
export function pauseFocus(
  previous: IFocusLedger,
  receivedAt: number
): IFocusUpdate {
  return {
    ledger: { ...previous, version: previous.version + 1, current: null },
    event: previous.current
      ? completedFocus(previous, previous.current.confirmedThrough, receivedAt)
      : null,
  };
}

function completedFocus(
  state: IFocusLedger,
  end: number,
  receivedAt: number
): IBehaviorEvent {
  const current = state.current!;
  return {
    recordVersion: 1,
    dataEpoch: state.dataEpoch,
    collectionRevision: state.collectionRevision,
    createdAt: receivedAt,
    eventId: `focus:${current.intervalId}`,
    kind: "focus_interval",
    runtimeSessionId: state.runtimeSessionId,
    workerRunId: state.workerRunId,
    producerId: `focus:${current.intervalId}`,
    producerSeq: 0,
    occurredAt: end,
    receivedAt,
    timeQuality: "estimated",
    tabKey: current.tabKey,
    pageKey: current.pageKey,
    windowId: current.windowId,
    previousTabKey: current.tabKey,
    previousPageKey: current.pageKey,
    activationCause: "unknown",
    relatedDecisionId: null,
    actionId: null,
    focusedDurationMs: Math.max(0, end - current.startedAt),
    durationQuality: "estimated",
    navigationKind: null,
    eligibilityVersion: "focus-v2",
  };
}

function sameTarget(a: IFocusTarget | null, b: IFocusTarget | null): boolean {
  return !a || !b
    ? a === b
    : a.tabId === b.tabId &&
        a.windowId === b.windowId &&
        a.tabKey === b.tabKey &&
        a.pageKey === b.pageKey;
}

function validateObservation(
  token: ICollectionToken,
  session: IFocusSession,
  target: IFocusTarget | null,
  time: IFocusTime
): void {
  const identifier = (value: unknown) =>
    typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,180}$/.test(value);
  if (
    !identifier(token.dataEpoch) ||
    !Number.isSafeInteger(token.collectionRevision) ||
    token.collectionRevision < 0 ||
    !identifier(session.runtimeSessionId) ||
    !identifier(session.workerRunId) ||
    !Number.isFinite(time.at) ||
    time.at < 0 ||
    !Number.isFinite(time.monotonic) ||
    time.monotonic < 0 ||
    (target &&
      (!Number.isSafeInteger(target.tabId) ||
        target.tabId < 0 ||
        !Number.isSafeInteger(target.windowId) ||
        target.windowId < 0 ||
        !identifier(target.tabKey) ||
        !identifier(target.pageKey) ||
        typeof target.domain !== "string" ||
        target.domain.length > 253 ||
        !/^[a-z0-9.-]+$/.test(target.domain) ||
        !target.domain.includes(".")))
  )
    throw new ActivityStorageError("invalid_record");
}
