import { openDB } from "idb";
import { ACTIVITY_DATABASE_VERSION, IActivityDatabase } from "./database";
import type { IProducerState } from "./contracts";

/** Inspect the durable ledger directly; it has no production read API. */
export async function readProducerState(
  databaseName: string,
  runtimeSessionId: string,
  producerId: string
): Promise<IProducerState | undefined> {
  const db = await openDB<IActivityDatabase>(
    databaseName,
    ACTIVITY_DATABASE_VERSION
  );
  try {
    return (await db.get(
      "meta",
      `producer:${runtimeSessionId}:${producerId}`
    )) as IProducerState | undefined;
  } finally {
    db.close();
  }
}
