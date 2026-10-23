import type {
  IActivityControl,
  IActivityLimits,
  IActivityUsage,
  IBehaviorEvent,
} from "../contracts";
import {
  ActivityStorageError,
  ActivityTransaction,
  logicalBytes,
} from "../database";
import type { IFocusLedger } from "./contracts";
import type { IFocusUpdate } from "./policy";

/** The ledger and its completed event must commit or roll back together. */
export async function persistFocusUpdate(
  tx: ActivityTransaction,
  control: IActivityControl,
  previous: IFocusLedger | null,
  update: IFocusUpdate,
  limits: IActivityLimits,
  now: number,
  recordProducer: (
    tx: ActivityTransaction,
    event: IBehaviorEvent
  ) => Promise<number>
): Promise<boolean> {
  const usage = (await tx.objectStore("meta").get("usage")) as IActivityUsage;
  usage.logicalBytes +=
    logicalBytes(update.ledger) - (previous ? logicalBytes(previous) : 0);
  if (logicalBytes(update.ledger) > limits.maxRecordBytes)
    throw new ActivityStorageError("capacity");
  let inserted = false;
  if (update.event) {
    const event = update.event;
    const existing = await tx.objectStore("events").get(event.eventId);
    if (existing) {
      if (
        existing.kind !== "focus_interval" ||
        existing.previousPageKey !== event.previousPageKey ||
        existing.focusedDurationMs !== event.focusedDurationMs
      )
        throw new ActivityStorageError("conflict");
    } else {
      const bytes = logicalBytes(event);
      if (bytes > limits.maxRecordBytes)
        throw new ActivityStorageError("capacity");
      await tx.objectStore("events").add({ ...event, __bytes: bytes });
      usage.logicalBytes += bytes + (await recordProducer(tx, event));
      usage.counts.events++;
      control.observationSeq++;
      inserted = true;
    }
  }
  if (usage.logicalBytes > limits.maxBytes)
    throw new ActivityStorageError("capacity");
  usage.updatedAt = now;
  usage.cleanupPending ||= inserted;
  await tx.objectStore("meta").put(update.ledger);
  await tx.objectStore("meta").put(control);
  await tx.objectStore("meta").put(usage);
  return inserted;
}
