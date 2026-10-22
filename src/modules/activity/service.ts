import { ActivityRepository } from "./repository";
import { ActivityIdentity } from "./identity";
import { ActivityRuntime } from "./runtime";
import { ActivityStorageError } from "./database";

export interface IActivityServices {
  repository: ActivityRepository;
  identity: ActivityIdentity;
  runtime: ActivityRuntime;
}

interface IActivityStorageStatus {
  state: "idle" | "initializing" | "ready" | "unavailable";
  code: string | null;
}

let initialization: Promise<IActivityServices | null> | undefined;
let status: IActivityStorageStatus = { state: "idle", code: null };

/** Backend only. C1 prepares storage; collection is wired separately in C2. */
export function getActivityService(): Promise<IActivityServices | null> {
  if (!initialization) {
    status = { state: "initializing", code: null };
    initialization = initialize().catch((error: unknown) => {
      // A later caller may retry once storage recovers. Keep concurrent callers
      // on this attempt, without scheduling retries in the background.
      initialization = undefined;
      // Do not persist an error about failing storage back into that storage.
      status = {
        state: "unavailable",
        code:
          error instanceof ActivityStorageError
            ? error.code
            : "initialization_failed",
      };
      return null;
    });
  }
  return initialization;
}

export function getActivityStorageStatus(): IActivityStorageStatus {
  return { ...status };
}

async function initialize(): Promise<IActivityServices> {
  const repository = new ActivityRepository();
  try {
    const control = await repository.initialize();
    const runtime = new ActivityRuntime(repository);
    if (!(await runtime.initialize(control))) {
      throw new Error("activity_session_unavailable");
    }
    await repository.runMaintenance();
    const identity = new ActivityIdentity(repository);
    status = { state: "ready", code: null };
    return { repository, identity, runtime };
  } catch (error) {
    repository.close();
    throw error;
  }
}
