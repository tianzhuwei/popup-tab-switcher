import type {
  ActivityStore,
  IActivityLimits,
  IActivityUsage,
  IDecisionRecord,
  IMaintenanceResult,
  IProducerState,
} from "./contracts";
import {
  ActivityDatabase,
  ALL_ACTIVITY_STORES,
  IActivityDatabase,
  logicalBytes,
} from "./database";

const DAY = 24 * 60 * 60_000;
export const DEFAULT_ACTIVITY_LIMITS: IActivityLimits = {
  rawAgeMs: 30 * DAY,
  logAgeMs: 7 * DAY,
  maxEvents: 50_000,
  maxDecisions: 5_000,
  maxPredictions: 10_000,
  maxLogs: 10_000,
  maxPages: 1_000,
  maxHistoryVisits: 20_000,
  maxHistorySummaries: 1_000,
  historySummaryAgeMs: 180 * DAY,
  maxBytes: 20_000_000,
  maxRecordBytes: 128_000,
  maxLogDetailsBytes: 2_000,
  cleanupBatchSize: 100,
};

/** Indexed, bounded work. A later write/startup resumes when pending is true. */
export async function maintainActivity(
  db: ActivityDatabase,
  limits: IActivityLimits,
  now: number
): Promise<IMaintenanceResult> {
  const tx = db.transaction(ALL_ACTIVITY_STORES, "readwrite");
  try {
    const usage = (await tx.objectStore("meta").get("usage")) as IActivityUsage;
    let remaining = limits.cleanupBatchSize;
    let deleted = 0;
    let pending = false;
    const overBytes = () => usage.logicalBytes > limits.maxBytes;
    async function remove<S extends ActivityStore>(
      store: S,
      key: IActivityDatabase[S]["key"],
      reason: string
    ) {
      const record = await tx.objectStore(store).get(key);
      if (!record) return;
      await tx.objectStore(store).delete(key);
      usage.logicalBytes = Math.max(0, usage.logicalBytes - record.__bytes);
      usage.counts[store]--;
      usage.evicted[reason] = (usage.evicted[reason] || 0) + 1;
      if (store === "decisions") {
        usage.decisionBytesTotal = Math.max(
          0,
          usage.decisionBytesTotal - record.__bytes
        );
        usage.decisionSizeSample = usage.decisionSizeSample.filter(
          (sample) => sample.decisionId !== key
        );
      }
      deleted++;
    }
    async function removeDecision(decision: IDecisionRecord, reason: string) {
      // Each decision is capped at 128 presentation revisions at the repository boundary.
      // Delete its complete owned family in this transaction, never just its outcome.
      const presentations = await tx
        .objectStore("presentations")
        .index("decisionId")
        .getAllKeys(decision.decisionId);
      for (const key of presentations)
        await remove("presentations", key, reason);
      await remove("outcomes", decision.decisionId, reason);
      await remove("decisions", decision.decisionId, reason);
      remaining--;
    }
    async function trimTimeStore<S extends "events" | "logs">(
      store: S,
      index: "occurredAt",
      maxCount: number,
      cutoff: number
    ) {
      let cursor = await tx.objectStore(store).index(index).openCursor();
      while (cursor) {
        const reason =
          Number(cursor.key) < cutoff
            ? `${store}_age`
            : usage.counts[store] > maxCount
            ? `${store}_count`
            : overBytes()
            ? "bytes"
            : null;
        if (!reason) break;
        if (remaining <= 0) {
          pending = true;
          break;
        }
        await remove(store, cursor.primaryKey, reason);
        remaining--;
        cursor = await cursor.continue();
      }
    }

    // Imported navigation evidence shares the activity budget but never owns a decision.
    for (const [store, index, maxCount, cutoff] of [
      [
        "historyVisits",
        "visitTime",
        limits.maxHistoryVisits,
        now - limits.rawAgeMs,
      ],
      [
        "historySummaries",
        "updatedAt",
        limits.maxHistorySummaries,
        now - limits.historySummaryAgeMs,
      ],
    ] as const) {
      let cursor = await tx.objectStore(store).index(index).openCursor();
      while (cursor) {
        const reason =
          Number(cursor.key) < cutoff
            ? `${store}_age`
            : usage.counts[store] > maxCount
            ? `${store}_count`
            : overBytes()
            ? "bytes"
            : null;
        if (!reason) break;
        if (remaining <= 0) {
          pending = true;
          break;
        }
        await remove(store, cursor.primaryKey, reason);
        remaining--;
        cursor = await cursor.continue();
      }
    }

    // Keep individual daily buckets bounded even when the same page is still active.
    const historyCutoff =
      Math.floor(now / DAY) * DAY - limits.historySummaryAgeMs + DAY;
    let historyCursor = await tx
      .objectStore("historySummaries")
      .index("firstVisitDay")
      .openCursor(IDBKeyRange.upperBound(historyCutoff, true));
    while (historyCursor) {
      if (remaining <= 0) {
        pending = true;
        break;
      }
      const record = historyCursor.value;
      const buckets = record.dailyVisits.filter(
        (bucket) => bucket.day >= historyCutoff
      );
      if (!buckets.length) {
        await remove(
          "historySummaries",
          record.pageKey,
          "historySummaries_age"
        );
      } else {
        const { __bytes, __mergedIds, ...previous } = record;
        const next = {
          ...previous,
          dailyVisits: buckets,
          firstVisitDay: buckets[0].day,
        };
        const bytes = logicalBytes(next);
        await historyCursor.update({ ...next, __bytes: bytes });
        usage.logicalBytes += bytes - __bytes;
      }
      remaining--;
      historyCursor = await historyCursor.continue();
    }

    // Cheap logs first, then oldest decision families, then independent raw events.
    await trimTimeStore(
      "logs",
      "occurredAt",
      limits.maxLogs,
      now - limits.logAgeMs
    );
    let decisionCursor = await tx
      .objectStore("decisions")
      .index("attemptedAt")
      .openCursor();
    while (decisionCursor) {
      const decision = decisionCursor.value;
      const reason =
        decision.attemptedAt < now - limits.rawAgeMs
          ? "decisions_age"
          : usage.counts.decisions > limits.maxDecisions
          ? "decisions_count"
          : null;
      if (reason) {
        if (remaining <= 0) {
          pending = true;
          break;
        }
        await removeDecision(decision, reason);
      } else break;
      decisionCursor = await decisionCursor.continue();
    }
    while (overBytes()) {
      const ended = await tx
        .objectStore("decisions")
        .index("stateTime")
        .openCursor(
          IDBKeyRange.bound(["ended", 0], ["ended", Number.MAX_SAFE_INTEGER])
        );
      const interrupted = await tx
        .objectStore("decisions")
        .index("stateTime")
        .openCursor(
          IDBKeyRange.bound(
            ["interrupted", 0],
            ["interrupted", Number.MAX_SAFE_INTEGER]
          )
        );
      const oldest = !ended
        ? interrupted?.value
        : !interrupted
        ? ended.value
        : ended.value.attemptedAt <= interrupted.value.attemptedAt
        ? ended.value
        : interrupted.value;
      if (!oldest) break;
      if (remaining <= 0) {
        pending = true;
        break;
      }
      await removeDecision(oldest, "bytes");
    }
    await trimTimeStore(
      "events",
      "occurredAt",
      limits.maxEvents,
      now - limits.rawAgeMs
    );

    let predictionCursor = await tx
      .objectStore("predictions")
      .index("startedAt")
      .openCursor();
    while (predictionCursor) {
      const prediction = predictionCursor.value;
      const reason =
        prediction.startedAt < now - limits.rawAgeMs
          ? "predictions_age"
          : usage.counts.predictions > limits.maxPredictions
          ? "predictions_count"
          : overBytes()
          ? "bytes"
          : null;
      if (!reason) break;
      if (remaining <= 0) {
        pending = true;
        break;
      }
      // A shared inference may be referenced by more than one retained decision.
      const presentation = await tx
        .objectStore("presentations")
        .index("inferenceId")
        .get(prediction.inferenceId);
      const referenced =
        (await tx
          .objectStore("decisions")
          .index("inferenceIds")
          .get(prediction.inferenceId)) ||
        (presentation &&
          (await tx.objectStore("decisions").get(presentation.decisionId)));
      if (referenced) {
        await removeDecision(referenced, reason);
        // Revisit this inference after the next bounded pass if references remain.
        pending = true;
      } else {
        await remove("predictions", prediction.inferenceId, reason);
        remaining--;
      }
      predictionCursor = await predictionCursor.continue();
    }

    // Pages are a recent dictionary, not the source of historical snapshots.
    // Strict LRU: historical decisions retain their own original metadata.
    let pageCursor = await tx
      .objectStore("pages")
      .index("lastSeenAt")
      .openCursor();
    while (
      pageCursor &&
      (usage.counts.pages > limits.maxPages || overBytes())
    ) {
      if (remaining <= 0) {
        pending = true;
        break;
      }
      await remove(
        "pages",
        pageCursor.primaryKey,
        overBytes() ? "bytes" : "pages_count"
      );
      remaining--;
      pageCursor = await pageCursor.continue();
    }

    // The producer ledger is separately bounded and is included in logical bytes.
    // Continue its cursor across maintenance passes rather than rescan from the start.
    let producerCursor = await tx
      .objectStore("meta")
      .openCursor(
        IDBKeyRange.lowerBound(
          usage.producerCleanupCursor || "producer:",
          !!usage.producerCleanupCursor
        )
      );
    let scanned = 0;
    while (
      producerCursor &&
      producerCursor.key.startsWith("producer:") &&
      scanned < limits.cleanupBatchSize
    ) {
      const producer = producerCursor.value as IProducerState;
      scanned++;
      usage.producerCleanupCursor = producerCursor.key;
      const retainedEvent =
        producer.source === "receipt"
          ? undefined
          : await tx
              .objectStore("events")
              .index("producer")
              .getKey(
                IDBKeyRange.bound(
                  [producer.runtimeSessionId, producer.producerId, 0],
                  [
                    producer.runtimeSessionId,
                    producer.producerId,
                    Number.MAX_SAFE_INTEGER,
                  ]
                )
              );
      let retainedDecision = false;
      if (producer.source === "receipt") {
        for (const id of (producer.decisionIds || []).slice(0, 64)) {
          if (await tx.objectStore("decisions").getKey(id)) {
            retainedDecision = true;
            break;
          }
        }
      }
      if (
        producer.updatedAt < now - limits.rawAgeMs ||
        (producer.source === "receipt" ? !retainedDecision : !retainedEvent)
      ) {
        await producerCursor.delete();
        usage.logicalBytes = Math.max(
          0,
          usage.logicalBytes - logicalBytes(producer)
        );
        usage.evicted.producer_age = (usage.evicted.producer_age || 0) + 1;
        deleted++;
      }
      producerCursor = await producerCursor.continue();
    }
    if (!producerCursor || !producerCursor.key.startsWith("producer:"))
      usage.producerCleanupCursor = null;
    else pending = true;
    pending =
      pending ||
      overBytes() ||
      usage.counts.events > limits.maxEvents ||
      usage.counts.decisions > limits.maxDecisions ||
      usage.counts.predictions > limits.maxPredictions ||
      usage.counts.logs > limits.maxLogs ||
      usage.counts.historyVisits > limits.maxHistoryVisits ||
      usage.counts.historySummaries > limits.maxHistorySummaries;
    usage.updatedAt = now;
    usage.cleanupPending = pending;
    await tx.objectStore("meta").put(usage);
    const earliest = await tx
      .objectStore("decisions")
      .index("attemptedAt")
      .openKeyCursor();
    const samples = usage.decisionSizeSample
      .map((sample) => sample.bytes)
      .sort((a, b) => a - b);
    const result: IMaintenanceResult = {
      deleted,
      pending,
      logicalBytes: usage.logicalBytes,
      decisions: usage.counts.decisions,
      earliestDecisionAt: earliest ? Number(earliest.key) : null,
      averageDecisionBytes: usage.counts.decisions
        ? usage.decisionBytesTotal / usage.counts.decisions
        : null,
      p95DecisionBytes: samples.length
        ? samples[Math.ceil(samples.length * 0.95) - 1]
        : null,
      evicted: { ...usage.evicted },
    };
    await tx.done;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {}
    await tx.done.catch(() => {});
    throw error;
  }
}
