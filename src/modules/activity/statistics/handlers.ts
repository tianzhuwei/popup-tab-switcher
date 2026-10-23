import type { IHandlers } from "../../../platform/messaging/dispatcher";
import { ActivityStorageError } from "../database";
import { getActivityService } from "../service";
import { getLearningCoordinator } from "../learning-service";
import type { ILearningStatus } from "../learning-contracts";
import {
  StatisticsMessage,
  IBrowsingStatisticsRequest,
  IBrowsingStatistics,
  IStatisticsHistoryAccess,
  IStatisticsFocusContext,
  IStatisticsMessages,
  IStatisticsResponses,
} from "./contracts";

interface IStatisticsRepository {
  getBrowsingStatistics(
    request: IBrowsingStatisticsRequest,
    history: IStatisticsHistoryAccess,
    focus?: IStatisticsFocusContext | null
  ): Promise<IBrowsingStatistics>;
  getControl(): Promise<{ dataEpoch: string }>;
}
interface IOptions {
  prepareFocus?: () => Promise<IStatisticsFocusContext | null>;
  load?: () => Promise<{ repository: IStatisticsRepository } | null>;
  learningStatus?: () => Promise<
    Pick<ILearningStatus, "dataEpoch" | "options" | "historyPermission">
  >;
}

/** Read-only browsing insights belong to the dedicated, top-level options page. */
export function isStatisticsSender(
  sender: chrome.runtime.MessageSender
): boolean {
  if (
    sender.id !== chrome.runtime.id ||
    (sender.frameId !== undefined && sender.frameId !== 0)
  )
    return false;
  const options = chrome.runtime.getURL("options/index.html");
  return ["", "#preferences", "#smart-ranking", "#data", "#overview"].some(
    (hash) => sender.url === `${options}${hash}`
  );
}

export function createStatisticsHandlers(
  options: IOptions = {}
): Partial<IHandlers<IStatisticsMessages, IStatisticsResponses>> {
  const load = options.load || getActivityService;
  const learningStatus =
    options.learningStatus || (() => getLearningCoordinator().status());
  return {
    [StatisticsMessage.GetBrowsingStatistics]: async ({ request }, sender) => {
      if (!isStatisticsSender(sender)) return { ok: false, code: "denied" };
      try {
        const normalized = validateRequest(request);
        const status = await learningStatus();
        // Reconcile actual foreground ownership before the readonly snapshot.
        // Missing context suppresses live tails, but completed evidence remains readable.
        const focus = await Promise.resolve()
          .then(() => options.prepareFocus?.() ?? null)
          .catch(() => null);
        const services = await load();
        if (!services) throw new ActivityStorageError("unavailable");
        const value = await services.repository.getBrowsingStatistics(
          normalized,
          {
            enabled: status.options.historyImport,
            permission: status.historyPermission,
          },
          focus
        );
        const after = await learningStatus();
        const control = await services.repository.getControl();
        if (
          value.dataEpoch !== status.dataEpoch ||
          value.dataEpoch !== after.dataEpoch ||
          value.dataEpoch !== control.dataEpoch ||
          after.options.historyImport !== status.options.historyImport ||
          after.historyPermission !== status.historyPermission
        ) {
          throw new ActivityStorageError("conflict");
        }
        return { ok: true, value };
      } catch (error) {
        const code = error instanceof ActivityStorageError ? error.code : null;
        return {
          ok: false,
          code:
            code === "conflict"
              ? "stale"
              : code === "invalid_record"
              ? "invalid_request"
              : "unavailable",
        };
      }
    },
  };
}

function validateRequest(value: unknown): IBrowsingStatisticsRequest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ActivityStorageError("invalid_record");
  const request = value as Record<string, unknown>;
  if (
    Object.keys(request).some((key) => key !== "days" && key !== "timeZone") ||
    typeof request.days !== "number" ||
    ![1, 7, 30].includes(request.days)
  )
    throw new ActivityStorageError("invalid_record");
  let timeZone: string | undefined;
  if (request.timeZone !== undefined) {
    if (
      typeof request.timeZone !== "string" ||
      !request.timeZone.length ||
      request.timeZone.length > 100
    )
      throw new ActivityStorageError("invalid_record");
    try {
      timeZone = new Intl.DateTimeFormat("en-US", {
        timeZone: request.timeZone,
      }).resolvedOptions().timeZone;
    } catch {
      throw new ActivityStorageError("invalid_record");
    }
  }
  return {
    days: request.days as 1 | 7 | 30,
    ...(timeZone ? { timeZone } : {}),
  };
}
