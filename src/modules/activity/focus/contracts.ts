import type { ICollectionToken } from "../contracts";

export const FOCUS_LEDGER_KEY = "focusLedger";
export const FOCUS_LEASE_MS = 120_000;

export interface IFocusTarget {
  tabId: number;
  windowId: number;
  tabKey: string;
  pageKey: string;
  domain: string;
}

export interface IFocusTime {
  at: number;
  monotonic: number;
}

export interface IFocusSession {
  runtimeSessionId: string;
  workerRunId: string;
}

export interface IFocusInterval extends IFocusTarget {
  intervalId: string;
  startedAt: number;
  confirmedThrough: number;
}

/** One authoritative durable interval; checkpoints never append minute events. */
export interface IFocusLedger extends ICollectionToken, IFocusSession {
  key: "focusLedger";
  recordVersion: 1;
  trackingSinceAt: number;
  version: number;
  observedAt: number;
  monotonic: number;
  retiredWorkerRunIds: string[];
  current: IFocusInterval | null;
}
