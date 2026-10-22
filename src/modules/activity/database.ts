import { DBSchema, IDBPDatabase, IDBPTransaction, openDB } from "idb";
import type {
  ActivityMeta,
  ActivityStore,
  IActivityRecords,
} from "./contracts";

export const ACTIVITY_DATABASE_NAME = "popup-tab-switcher-activity";
export const ACTIVITY_DATABASE_VERSION = 3;
export const ACTIVITY_STORES: ActivityStore[] = [
  "events",
  "pages",
  "decisions",
  "predictions",
  "presentations",
  "outcomes",
  "logs",
  "historyVisits",
  "historySummaries",
];
export const ALL_ACTIVITY_STORES = [...ACTIVITY_STORES, "meta"] as (
  | ActivityStore
  | "meta"
)[];

export interface ISizedRecord {
  __bytes: number;
  __mergedIds?: string[];
}
export type IActivityDatabase = {
  [S in ActivityStore]: {
    key: S extends "presentations" ? [string, number] : string;
    value: IActivityRecords[S] & ISizedRecord;
    indexes: { [name: string]: IDBValidKey };
  };
} & {
  meta: { key: string; value: ActivityMeta };
};
// Keep this assignment checked when the schema changes.
type CheckedSchema<T extends DBSchema> = T;
export type ActivityDatabase = IDBPDatabase<CheckedSchema<IActivityDatabase>>;
export type ActivityTransaction = IDBPTransaction<
  IActivityDatabase,
  (ActivityStore | "meta")[],
  "readwrite"
>;

export class ActivityStorageError extends Error {
  constructor(
    public code:
      | "unavailable"
      | "blocked"
      | "version_changed"
      | "terminated"
      | "invalid_record"
      | "quota"
      | "capacity"
      | "conflict",
    message = code
  ) {
    super(message);
    this.name = "ActivityStorageError";
  }
}

/** No migration work, crypto or network is awaited inside an upgrade transaction. */
export function openActivityDatabase(
  name = ACTIVITY_DATABASE_NAME,
  onClosed: (code: "version_changed" | "terminated") => void = () => {}
): Promise<ActivityDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    let connection: ActivityDatabase | undefined;
    const deadline = setTimeout(() => {
      blocked = true;
      reject(new ActivityStorageError("unavailable"));
    }, 3000);
    const opening = openDB<IActivityDatabase>(name, ACTIVITY_DATABASE_VERSION, {
      upgrade(db, oldVersion, _newVersion, tx) {
        if (oldVersion < 1) {
          const events = db.createObjectStore("events", { keyPath: "eventId" });
          events.createIndex("occurredAt", "occurredAt");
          events.createIndex(
            "producer",
            ["runtimeSessionId", "producerId", "producerSeq"],
            { unique: true }
          );
          events.createIndex("tabTime", ["tabKey", "occurredAt"]);
          db.createObjectStore("pages", { keyPath: "pageKey" }).createIndex(
            "lastSeenAt",
            "lastSeenAt"
          );
          const decisions = db.createObjectStore("decisions", {
            keyPath: "decisionId",
          });
          decisions.createIndex("attemptedAt", "attemptedAt");
          decisions.createIndex("state", "state");
          decisions.createIndex("stateTime", ["state", "attemptedAt"]);
          decisions.createIndex("ownerTime", ["ownerTabKey", "attemptedAt"]);
          decisions.createIndex("inferenceIds", "inferenceIds", {
            multiEntry: true,
          });
          const predictions = db.createObjectStore("predictions", {
            keyPath: "inferenceId",
          });
          predictions.createIndex("startedAt", "startedAt");
          predictions.createIndex("status", "status");
          predictions.createIndex("contextTime", ["contextKey", "startedAt"]);
          const presentations = db.createObjectStore("presentations", {
            keyPath: ["decisionId", "displayRevision"],
          });
          presentations.createIndex("decisionId", "decisionId");
          presentations.createIndex("renderedAt", "renderedAt");
          presentations.createIndex("inferenceId", "inferenceId");
          const outcomes = db.createObjectStore("outcomes", {
            keyPath: "decisionId",
          });
          outcomes.createIndex("endedAt", "endedAt");
          outcomes.createIndex("kind", "kind");
          const logs = db.createObjectStore("logs", { keyPath: "logId" });
          logs.createIndex("occurredAt", "occurredAt");
          logs.createIndex("decisionId", "decisionId");
          logs.createIndex("inferenceId", "inferenceId");
          logs.createIndex("componentCode", ["component", "code"]);
          logs.createIndex("mergedIds", "__mergedIds", {
            multiEntry: true,
            unique: true,
          });
          db.createObjectStore("meta", { keyPath: "key" });
        }
        if (oldVersion < 2) {
          tx.objectStore("decisions").createIndex("attemptedId", [
            "attemptedAt",
            "decisionId",
          ]);
          tx.objectStore("presentations").createIndex("decisionInference", [
            "decisionId",
            "inferenceId",
          ]);
          tx.objectStore("logs").createIndex("decisionCode", [
            "decisionId",
            "code",
          ]);
          tx.objectStore("logs").createIndex("inferenceCode", [
            "inferenceId",
            "code",
          ]);
        }
        if (oldVersion < 3) {
          const visits = db.createObjectStore("historyVisits", {
            keyPath: "visitKey",
          });
          visits.createIndex("visitTime", "visitTime");
          visits.createIndex("pageTime", ["pageKey", "visitTime"]);
          const summaries = db.createObjectStore("historySummaries", {
            keyPath: "pageKey",
          });
          summaries.createIndex("updatedAt", "updatedAt");
          summaries.createIndex("firstVisitDay", "firstVisitDay");
        }
      },
      blocked() {
        blocked = true;
        clearTimeout(deadline);
        reject(new ActivityStorageError("blocked"));
      },
      blocking() {
        connection?.close();
        onClosed("version_changed");
      },
      terminated() {
        onClosed("terminated");
      },
    });
    opening.then(
      (db) => {
        clearTimeout(deadline);
        connection = db;
        if (blocked) db.close();
        else resolve(db);
      },
      () => {
        clearTimeout(deadline);
        reject(new ActivityStorageError("unavailable"));
      }
    );
  });
}

export function logicalBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
