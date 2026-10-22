import type { IActivityRecord, ICollectionToken } from "../contracts";

export const HISTORY_SOURCE = "chrome_history";
export const HISTORY_FEATURE_VERSION = "history-prior-v1";
export const HISTORY_DAY = 86_400_000;
export const HISTORY_MAX_PAGE_VISITS = 2_000;
export const HISTORY_MAX_IMPORT_PAGES = 500;

export interface IHistoryVisitInput {
  visitId: string;
  visitTime: number;
  transition: string;
  isLocal: true;
}

/** Complete local navigation evidence for one bounded, day-aligned window. */
export interface IHistoryPageImport {
  pageKey: string;
  identityVersion: string;
  title: string;
  domain: string;
  from: number;
  to: number;
  importedAt: number;
  visits: IHistoryVisitInput[];
}

export interface IHistoryVisit extends IActivityRecord {
  visitKey: string;
  source: "chrome_history";
  sourceVisitId: string;
  pageKey: string;
  visitTime: number;
  availableAt: number;
  transition: string;
  isLocal: true;
}

export interface IHistoryPageSummary extends IActivityRecord {
  pageKey: string;
  source: "chrome_history";
  featureVersion: "history-prior-v1";
  identityVersion: string;
  title: string;
  domain: string;
  dailyVisits: { day: number; count: number; lastVisitTime: number }[];
  firstVisitDay: number | null;
  coverageFrom: number;
  coverageTo: number;
  availableAt: number;
  updatedAt: number;
}

/** UTC calendar-day windows; not rolling 168/720-hour counts. */
export interface IHistorySummary extends IHistoryPageSummary {
  asOf: number;
  visits7d: number;
  visits30d: number;
  decayedVisits: number;
  lastVisitTime: number | null;
}

export interface IHistoryImportState extends ICollectionToken {
  key: "historyImport";
  source: "chrome_history";
  status: "idle" | "running" | "complete" | "paused" | "partial" | "error";
  from: number;
  to: number;
  cursor: number;
  processedPageIds: string[];
  pagesProcessed: number;
  visitsImported: number;
  pagesSkipped: number;
  truncated: boolean;
  updatedAt: number;
  lastError: string | null;
}

export interface IHistoryStorageStatus {
  visits: number;
  summaries: number;
  state: Omit<IHistoryImportState, "processedPageIds"> | null;
  featureVersion: "history-prior-v1";
  rawRetentionDays: number;
  summaryRetentionDays: number;
}
