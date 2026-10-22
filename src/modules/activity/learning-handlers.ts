import type { IHandlers } from "../../platform/messaging/dispatcher";
import { ActivityStorageError } from "./database";
import { isDiagnosticsSender } from "./diagnostics/handlers";
import {
  getLearningCoordinator,
  LearningCoordinator,
} from "./learning-service";
import {
  LearningMessage,
  ILearningMessages,
  ILearningResponses,
} from "./learning-contracts";

export function createLearningHandlers(
  load: () => Pick<
    LearningCoordinator,
    "status" | "update" | "continueImport"
  > = getLearningCoordinator,
  readiness: () => Record<string, number> = () => ({})
): Partial<IHandlers<ILearningMessages, ILearningResponses>> {
  async function run(
    sender: chrome.runtime.MessageSender,
    task: () => ReturnType<LearningCoordinator["status"]>
  ) {
    if (!isDiagnosticsSender(sender))
      return { ok: false as const, code: "denied" as const };
    try {
      return {
        ok: true as const,
        value: { ...(await task()), readiness: readiness() },
      };
    } catch (error) {
      return {
        ok: false as const,
        code:
          error instanceof ActivityStorageError && error.code === "conflict"
            ? ("stale" as const)
            : error instanceof ActivityStorageError &&
              error.code === "invalid_record"
            ? ("invalid_request" as const)
            : ("unavailable" as const),
      };
    }
  }
  function epoch(value: unknown): string {
    if (typeof value !== "string" || !/^[a-zA-Z0-9_.:-]{1,180}$/.test(value))
      throw new ActivityStorageError("invalid_record");
    return value;
  }
  return {
    [LearningMessage.GetLearningStatus]: (_message, sender) =>
      run(sender, () => load().status()),
    [LearningMessage.SetLearningOptions]: ({ dataEpoch, options }, sender) =>
      run(sender, () => load().update(epoch(dataEpoch), options)),
    [LearningMessage.ContinueHistoryImport]: ({ dataEpoch }, sender) =>
      run(sender, () => load().continueImport(epoch(dataEpoch))),
  };
}
