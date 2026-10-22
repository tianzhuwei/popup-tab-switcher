import { createEffect, createSignal, onCleanup } from "solid-js";
import { For, Show } from "solid-js/web";
import styles from "./diagnostics.module.scss";
import { formatDate } from "./detail-model";
import {
  continueHistoryImport,
  getLearningStatus,
  requestHistoryPermission,
  setLearningOptions,
} from "../api/learning";
import type {
  ILearningOptions,
  ILearningStatus,
} from "../../modules/activity/learning-contracts";

interface IProps {
  dataEpoch: string | null;
  refreshedAt: number | null;
  disabled: boolean;
}

export function LearningControls(props: IProps) {
  const [status, setStatus] = createSignal<ILearningStatus | null>(null);
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal("");
  const [message, setMessage] = createSignal("");
  let generation = 0;
  let disposed = false;

  createEffect(() => {
    const expectedEpoch = props.dataEpoch;
    // Parent refresh and clear invalidate in-flight reads and permission prompts.
    props.refreshedAt;
    const disabled = props.disabled;
    const revision = ++generation;
    setStatus(null);
    setError("");
    setMessage("");
    setPending(false);
    if (expectedEpoch && !disabled) void load(expectedEpoch, revision);
  });
  onCleanup(() => {
    disposed = true;
    generation++;
  });

  function current(expectedEpoch: string, revision: number): boolean {
    return (
      !disposed &&
      revision === generation &&
      props.dataEpoch === expectedEpoch &&
      !props.disabled
    );
  }

  function accept(
    next: ILearningStatus,
    expectedEpoch: string,
    revision: number
  ): boolean {
    if (!current(expectedEpoch, revision)) return false;
    if (next.dataEpoch !== expectedEpoch) {
      setStatus(null);
      throw new Error(
        "Learning data changed. Refresh Diagnostics to continue."
      );
    }
    setStatus(next);
    return true;
  }

  async function load(expectedEpoch: string, revision = ++generation) {
    setPending(true);
    setError("");
    try {
      accept(await getLearningStatus(), expectedEpoch, revision);
    } catch (reason) {
      if (current(expectedEpoch, revision))
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not load local learning."
        );
    } finally {
      if (current(expectedEpoch, revision)) setPending(false);
    }
  }

  function startSave(option: keyof ILearningOptions, enabled: boolean) {
    const previous = status();
    const expectedEpoch = props.dataEpoch;
    if (!previous || !expectedEpoch || pending() || props.disabled) return;
    const revision = ++generation;
    // Keep this call in the native click stack; do not query storage first.
    const permission =
      option === "historyImport" && enabled && !previous.historyPermission
        ? requestHistoryPermission()
        : Promise.resolve(true);
    setPending(true);
    setError("");
    setMessage("");
    void (async () => {
      try {
        const granted = await permission;
        if (!current(expectedEpoch, revision)) return;
        if (!granted) {
          setMessage(
            "Browsing history access was not granted. The option remains off."
          );
          return;
        }
        const next = await setLearningOptions(expectedEpoch, {
          ...previous.options,
          [option]: enabled,
        });
        if (accept(next, expectedEpoch, revision))
          setMessage("Learning options saved.");
      } catch (reason) {
        if (current(expectedEpoch, revision))
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not save local learning."
          );
      } finally {
        if (current(expectedEpoch, revision)) setPending(false);
      }
    })();
  }

  async function continueImport() {
    const expectedEpoch = props.dataEpoch;
    if (!expectedEpoch || pending() || props.disabled) return;
    const revision = ++generation;
    setPending(true);
    setError("");
    setMessage("");
    try {
      if (
        accept(
          await continueHistoryImport(expectedEpoch),
          expectedEpoch,
          revision
        )
      )
        setMessage(
          "History import status updated. Refresh to view later changes."
        );
    } catch (reason) {
      if (current(expectedEpoch, revision))
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not continue history import."
        );
    } finally {
      if (current(expectedEpoch, revision)) setPending(false);
    }
  }

  const disabled = () => pending() || props.disabled || !status();
  const historyState = () => status()?.history.state;

  return (
    <section
      class={styles.learningPanel}
      aria-label="Local learning"
      aria-busy={pending()}
    >
      <div class={styles.sectionHeading}>
        <h2>Local learning</h2>
        <button
          type="button"
          disabled={pending() || props.disabled || !props.dataEpoch}
          onClick={() => props.dataEpoch && void load(props.dataEpoch)}
        >
          Refresh learning status
        </button>
      </div>
      <p class={styles.hint}>
        Collect local evidence independently of remote predictions. These
        options make no model requests and do not add history to model inputs.
      </p>
      <label class={styles.checkboxLabel}>
        <input
          type="checkbox"
          checked={status()?.options.localCollection || false}
          disabled={disabled()}
          on:click={(event) => {
            event.preventDefault();
            startSave("localCollection", !status()?.options.localCollection);
          }}
        />
        Collect locally without Smart ranking
      </label>
      <label class={styles.checkboxLabel}>
        <input
          type="checkbox"
          checked={status()?.options.historyImport || false}
          disabled={disabled()}
          on:click={(event) => {
            event.preventDefault();
            startSave("historyImport", !status()?.options.historyImport);
          }}
        />
        Use browsing history
      </label>
      <p class={styles.hint}>
        History access is optional. Import local-device navigation visits from a
        bounded recent period; history also enables local collection. Imported
        navigation is kept separate from observed tab switches.
      </p>
      <Show when={status()}>
        <div class={styles.metrics}>
          <span>
            Collection:{" "}
            <strong>
              {status()!.collectionEnabled ? "Enabled" : "Paused"}
            </strong>
          </span>
          <span>
            History access:{" "}
            <strong>
              {status()!.historyPermission ? "Granted" : "Not granted"}
            </strong>
          </span>
          <span>
            Retained history visits:{" "}
            <strong>{status()!.history.visits.toLocaleString()}</strong>
          </span>
          <span>
            Page summaries:{" "}
            <strong>{status()!.history.summaries.toLocaleString()}</strong>
          </span>
          <span>
            Import: <strong>{historyState()?.status || "Not started"}</strong>
          </span>
        </div>
        <Show when={historyState()}>
          <p class={styles.hint}>
            Window: {formatDate(historyState()!.from)} –{" "}
            {formatDate(historyState()!.to)}.{" "}
            {historyState()!.pagesProcessed.toLocaleString()} pages processed ·{" "}
            {historyState()!.visitsImported.toLocaleString()} visits imported ·{" "}
            {historyState()!.pagesSkipped.toLocaleString()} pages skipped.{" "}
            Updated {formatDate(historyState()!.updatedAt)}.
          </p>
        </Show>
        <Show when={historyState()?.truncated || historyState()?.pagesSkipped}>
          <p class={`${styles.hint} ${styles.warning}`}>
            Import coverage is partial. Limits or skipped pages leave gaps;
            these counts do not represent all browsing history.
          </p>
        </Show>
        <Show when={historyState()?.lastError}>
          <p class={`${styles.hint} ${styles.warning}`}>
            Import status: {historyState()!.lastError}
          </p>
        </Show>
        <div class={styles.learningActions}>
          <button
            type="button"
            onClick={() => void continueImport()}
            disabled={
              disabled() ||
              !status()?.options.historyImport ||
              !status()?.historyPermission
            }
          >
            Continue history import
          </button>
          <span class={styles.hint} role="status" aria-live="polite">
            {pending() ? "Updating local learning…" : message()}
          </span>
        </div>
        <details class={styles.statusDetails}>
          <summary>History summaries and feature definitions</summary>
          <p class={styles.hint}>
            {status()!.history.featureVersion} · source: chrome_history · raw
            visits: {status()!.history.rawRetentionDays} days · summaries:{" "}
            {status()!.history.summaryRetentionDays} days, subject to the shared
            storage budget. Counts use UTC calendar days; the decayed score uses
            a 14-day half-life. At most 20 page summaries are shown. These are
            navigation counts, not tab-selection labels.
          </p>
          <Show
            when={status()!.summaries.length}
            fallback={<p class={styles.hint}>No retained history summaries.</p>}
          >
            <div class={styles.tableScroll}>
              <table>
                <thead>
                  <tr>
                    <th>Page</th>
                    <th>7 days</th>
                    <th>30 days</th>
                    <th>Decayed visits</th>
                    <th>Coverage</th>
                    <th>Available / evaluated</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={status()!.summaries.slice(0, 20)}>
                    {(summary) => (
                      <tr>
                        <td>
                          {summary.title || "Untitled page"}
                          <small>{summary.domain}</small>
                        </td>
                        <td>{summary.visits7d.toLocaleString()}</td>
                        <td>{summary.visits30d.toLocaleString()}</td>
                        <td>{summary.decayedVisits.toFixed(2)}</td>
                        <td>
                          {formatDate(summary.coverageFrom)}
                          <small>to {formatDate(summary.coverageTo)}</small>
                        </td>
                        <td>
                          {formatDate(summary.availableAt)}
                          <small>as of {formatDate(summary.asOf)}</small>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </Show>
        </details>
        <details class={styles.statusDetails}>
          <summary>Prediction readiness counters</summary>
          <p class={styles.hint}>
            Counts cover this background worker since its start or learning-data
            clear. They are diagnostic counters, not complete daily request
            totals. Refresh to load changes; no automatic polling is used.
          </p>
          <div class={styles.metrics}>
            <For each={Object.entries(status()!.readiness)}>
              {([name, value]) => (
                <span>
                  {name}:{" "}
                  <strong>
                    {name === "startedAt"
                      ? formatDate(value)
                      : value.toLocaleString()}
                  </strong>
                </span>
              )}
            </For>
          </div>
        </details>
      </Show>
      <Show when={error()}>
        <p class={styles.error} role="alert">
          {error()}
        </p>
      </Show>
    </section>
  );
}
