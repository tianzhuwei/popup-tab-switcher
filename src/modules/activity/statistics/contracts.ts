/** Read-only observations, never a claim of complete browsing history. */
export interface IBrowsingStatisticsRequest {
  days: 1 | 7 | 30;
  timeZone?: string;
}

export interface IStatisticsHistoryAccess {
  enabled: boolean;
  permission: boolean;
}

/** Backend observation context; never supplied by a UI request. */
export interface IStatisticsFocusContext {
  dataEpoch: string;
  collectionRevision: number;
  runtimeSessionId: string;
}

export interface IBrowsingMetrics {
  activations: number;
  historyVisits: number | null;
  focusedMs: number | null;
  knownIntervals: number;
}

export interface IBrowsingSite extends IBrowsingMetrics {
  domain: string;
}

export interface IBrowsingDay extends IBrowsingMetrics {
  date: string;
  from: number;
  to: number;
}

export interface IBrowsingStatistics {
  dataEpoch: string;
  asOf: number;
  from: number;
  to: number;
  days: 1 | 7 | 30;
  timeZone: string;
  sites: IBrowsingSite[];
  daily: IBrowsingDay[];
  totals: IBrowsingMetrics & { siteCount: number };
  coverage: {
    partial: true;
    reasons: string[];
    collectionEnabled: boolean;
    historyEnabled: boolean;
    historyPermission: boolean;
    historyStatus: string | null;
    oldestEventAt: number | null;
    oldestHistoryAt: number | null;
    scanned: { events: number; historyVisits: number };
    truncated: {
      events: boolean;
      historyVisits: boolean;
      metadata: boolean;
      sites: boolean;
    };
    evicted: Record<string, number>;
    unattributed: IBrowsingMetrics;
  };
}

export enum StatisticsMessage {
  GetBrowsingStatistics = "GetBrowsingStatistics",
}

export type StatisticsResponse<T> =
  | { ok: true; value: T }
  | { ok: false; code: "denied" | "invalid_request" | "unavailable" | "stale" };

export interface IStatisticsMessages {
  [StatisticsMessage.GetBrowsingStatistics]: {
    type: StatisticsMessage.GetBrowsingStatistics;
    request: IBrowsingStatisticsRequest;
  };
}

export interface IStatisticsResponses {
  [StatisticsMessage.GetBrowsingStatistics]: StatisticsResponse<IBrowsingStatistics>;
}
