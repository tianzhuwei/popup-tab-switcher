import type { IHandlers } from "../../../platform/messaging/dispatcher";
import { ActivityStorageError } from "../database";
import { getActivityService, getActivityStorageStatus } from "../service";
import { getActivityCollectionStatus } from "../collection";
import type { IActivityControl } from "../contracts";
import {
  DiagnosticsMessage,
  DiagnosticResponse,
  IDiagnosticsMessages,
  IDiagnosticsResponses,
  IDiagnosticExportRequest,
} from "./contracts";
import { redactDiagnosticDetail } from "./export";

interface IOptions {
  clearLearningData: (dataEpoch: string) => Promise<IActivityControl>;
  load?: typeof getActivityService;
}

/** Diagnostics capability belongs only to the dedicated, top-level extension page. */
export function isDiagnosticsSender(
  sender: chrome.runtime.MessageSender
): boolean {
  return (
    sender.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL("diagnostics/index.html") &&
    (sender.frameId === undefined || sender.frameId === 0)
  );
}

export function createDiagnosticsHandlers(
  options: IOptions
): Partial<IHandlers<IDiagnosticsMessages, IDiagnosticsResponses>> {
  const load = options.load || getActivityService;
  async function run<T>(
    sender: chrome.runtime.MessageSender,
    task: () => Promise<T>
  ): Promise<DiagnosticResponse<T>> {
    if (!isDiagnosticsSender(sender)) return { ok: false, code: "denied" };
    try {
      return { ok: true, value: await task() };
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
  }
  async function repository() {
    const services = await load();
    if (!services) throw new ActivityStorageError("unavailable");
    return services.repository;
  }
  return {
    [DiagnosticsMessage.GetDiagnosticsStatus]: (_message, sender) =>
      run(sender, async () => {
        const services = await load();
        const storage = getActivityStorageStatus();
        const collection = getActivityCollectionStatus();
        if (!services)
          return {
            storage,
            collection,
            control: null,
            usage: null,
            limits: null,
            earliestDecisionAt: null,
            averageDecisionBytes: null,
            p95DecisionBytes: null,
            maintenanceError: null,
          };
        return {
          storage,
          collection,
          ...(await services.repository.getDiagnosticStatus()),
        };
      }),
    [DiagnosticsMessage.QueryDiagnostics]: ({ request }, sender) =>
      run(sender, async () => (await repository()).queryDiagnostics(request)),
    [DiagnosticsMessage.GetDiagnosticDetail]: (
      { decisionId, dataEpoch },
      sender
    ) =>
      run(sender, async () => {
        validateIdentity(decisionId);
        validateIdentity(dataEpoch);
        return (await repository()).getDiagnosticDetail(decisionId, dataEpoch);
      }),
    [DiagnosticsMessage.ExportDiagnosticsPage]: ({ request }, sender) =>
      run(sender, async () => {
        validateExport(request);
        const repo = await repository();
        const control = await repo.getControl();
        if (control.dataEpoch !== request.dataEpoch)
          throw new ActivityStorageError("conflict");
        const page = await repo.queryDiagnostics({
          query: request.query,
          cursor: request.cursor,
          limit: 3,
        });
        if (page.dataEpoch !== request.dataEpoch)
          throw new ActivityStorageError("conflict");
        const records = [];
        for (const item of page.items) {
          const detail = await repo.getDiagnosticDetail(
            item.decisionId,
            request.dataEpoch
          );
          if (!detail) throw new ActivityStorageError("conflict");
          records.push(
            request.mode === "sharing"
              ? await redactDiagnosticDetail(detail, request.exportId)
              : detail
          );
        }
        // A clear racing redaction invalidates the whole page, including local exports.
        if ((await repo.getControl()).dataEpoch !== request.dataEpoch)
          throw new ActivityStorageError("conflict");
        return {
          dataEpoch: page.dataEpoch,
          records,
          nextCursor: page.nextCursor,
          scanned: page.scanned,
        };
      }),
    [DiagnosticsMessage.ClearLearningData]: (
      { dataEpoch, confirmed },
      sender
    ) =>
      run(sender, async () => {
        validateIdentity(dataEpoch);
        if (confirmed !== true)
          throw new ActivityStorageError("invalid_record");
        const control = await options.clearLearningData(dataEpoch);
        return { dataEpoch: control.dataEpoch };
      }),
  };
}

function validateIdentity(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_.:-]{1,180}$/.test(value))
    throw new ActivityStorageError("invalid_record");
}

function validateExport(request: IDiagnosticExportRequest): void {
  if (
    !request ||
    typeof request !== "object" ||
    (request.mode !== "sharing" && request.mode !== "local")
  )
    throw new ActivityStorageError("invalid_record");
  validateIdentity(request.dataEpoch);
  validateIdentity(request.exportId);
}
