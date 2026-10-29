import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { For, Show, render } from "solid-js/web";
import styles from "./diagnostics.module.scss";
import { DiagnosticDetail } from "./diagnostic-detail";
import { LearningControls } from "./learning-controls";
import { RuntimeDebugControls } from "./runtime-debug-controls";
import { formatBytes, formatDate } from "./detail-model";
import {
  clearLearningData,
  downloadDiagnostics,
  getDiagnosticDetail,
  getDiagnosticsStatus,
  queryDiagnostics,
  subscribeDiagnosticsTheme,
} from "../api/diagnostics";
import { getSettings } from "../api/settings";
import { applyTheme } from "../theme/apply-theme";
import { createThemeMode } from "../theme/use-theme-mode";
import type {
  IDecisionSummary,
  IDiagnosticCursor,
  IDiagnosticDetail,
  IDiagnosticQuery,
  IDiagnosticStatus,
} from "../../modules/activity/diagnostics/contracts";
import type { ThemeMode } from "../../modules/settings/contracts";

const PAGE_SIZE = 40;

function DiagnosticsPage() {
  const [theme, setTheme] = createSignal<ThemeMode>("auto");
  const isDark = createThemeMode(theme);
  const [status, setStatus] = createSignal<IDiagnosticStatus | null>(null);
  const [items, setItems] = createSignal<IDecisionSummary[]>([]);
  const [cursor, setCursor] = createSignal<IDiagnosticCursor | null>(null);
  const [epoch, setEpoch] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal<IDiagnosticQuery>({});
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [detail, setDetail] = createSignal<IDiagnosticDetail | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [detailLoading, setDetailLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [detailError, setDetailError] = createSignal("");
  const [searched, setSearched] = createSignal(false);
  const [scanned, setScanned] = createSignal(0);
  const [lastRefresh, setLastRefresh] = createSignal<number | null>(null);
  const [fullLocalExport, setFullLocalExport] = createSignal(false);
  const [exporting, setExporting] = createSignal(false);
  const [exportCount, setExportCount] = createSignal(0);
  const [exportMessage, setExportMessage] = createSignal("");
  const [clearConfirm, setClearConfirm] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);
  const [clearMessage, setClearMessage] = createSignal("");
  let fromInput: HTMLInputElement;
  let toInput: HTMLInputElement;
  let decisionInput: HTMLInputElement;
  let inferenceInput: HTMLInputElement;
  let codeInput: HTMLInputElement;
  let listGeneration = 0;
  let detailGeneration = 0;
  let exportController: AbortController | null = null;
  let disposed = false;

  createEffect(() =>
    applyTheme(document.documentElement, isDark(), { dark: styles.dark })
  );
  onMount(() => {
    let themeReceived = false;
    const unsubscribe = subscribeDiagnosticsTheme((mode) => {
      themeReceived = true;
      setTheme(mode);
    });
    onCleanup(unsubscribe);
    void getSettings()
      .then((settings) => {
        if (!disposed && !themeReceived) setTheme(settings.themeMode);
      })
      .catch(() => undefined);
    void refresh({});
  });
  onCleanup(() => {
    disposed = true;
    listGeneration++;
    detailGeneration++;
    exportController?.abort();
  });

  const busy = () => loading() || clearing();
  const unavailable = () => !epoch() || status()?.storage.state !== "ready";

  function invalidateDetails() {
    detailGeneration++;
    setSelectedId(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError("");
  }

  function invalidateEpoch(message: string) {
    listGeneration++;
    invalidateDetails();
    setItems([]);
    setCursor(null);
    setEpoch(null);
    setLoading(false);
    exportController?.abort();
    setError(message);
  }

  async function refresh(nextQuery = query()) {
    const generation = ++listGeneration;
    invalidateDetails();
    setItems([]);
    setCursor(null);
    setScanned(0);
    setLoading(true);
    setError("");
    setSearched(false);
    setQuery(nextQuery);
    try {
      const nextStatus = await getDiagnosticsStatus();
      if (generation !== listGeneration || disposed) return;
      setStatus(nextStatus);
      const dataEpoch = nextStatus.control?.dataEpoch;
      if (epoch() !== (dataEpoch || null)) exportController?.abort();
      setEpoch(dataEpoch || null);
      setLastRefresh(Date.now());
      if (!dataEpoch || nextStatus.storage.state !== "ready") {
        setError("Learning storage is unavailable. Refresh to try again.");
        return;
      }
      const result = await queryDiagnostics({
        query: nextQuery,
        limit: PAGE_SIZE,
      });
      if (generation !== listGeneration || disposed) return;
      if (result.dataEpoch !== dataEpoch) {
        invalidateEpoch(
          "Learning data changed while loading. Refresh to load the current records."
        );
        return;
      }
      setItems(result.items);
      setCursor(result.nextCursor);
      setScanned(result.scanned);
      setSearched(true);
    } catch {
      if (generation === listGeneration && !disposed)
        setError(
          "Could not load diagnostics. Refresh to try again; learning storage may be unavailable."
        );
    } finally {
      if (generation === listGeneration && !disposed) setLoading(false);
    }
  }

  async function loadMore() {
    const nextCursor = cursor();
    const dataEpoch = epoch();
    if (!nextCursor || !dataEpoch || busy()) return;
    const generation = listGeneration;
    setLoading(true);
    setError("");
    try {
      const result = await queryDiagnostics({
        query: query(),
        cursor: nextCursor,
        limit: PAGE_SIZE,
      });
      if (generation !== listGeneration || disposed) return;
      if (result.dataEpoch !== dataEpoch) {
        invalidateEpoch(
          "Learning data changed while loading. Refresh to load the current records."
        );
        return;
      }
      setItems((current) => {
        const ids = new Set(current.map((item) => item.decisionId));
        return [
          ...current,
          ...result.items.filter((item) => !ids.has(item.decisionId)),
        ];
      });
      setCursor(result.nextCursor);
      setScanned((count) => count + result.scanned);
    } catch {
      if (generation === listGeneration && !disposed)
        setError(
          "Could not load the next page. Try Load more again, or refresh."
        );
    } finally {
      if (generation === listGeneration && !disposed) setLoading(false);
    }
  }

  async function selectDecision(decisionId: string) {
    const dataEpoch = epoch();
    if (!dataEpoch || clearing()) return;
    const generation = ++detailGeneration;
    setSelectedId(decisionId);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    try {
      const result = await getDiagnosticDetail(decisionId, dataEpoch);
      if (generation !== detailGeneration || disposed || epoch() !== dataEpoch)
        return;
      if (result && result.dataEpoch !== dataEpoch) {
        invalidateEpoch(
          "Learning data changed while loading this decision. Refresh to continue."
        );
        return;
      }
      setDetail(result);
      if (!result)
        setDetailError(
          "This decision is no longer available. It may have expired or been cleared. Refresh the list."
        );
    } catch {
      if (generation === detailGeneration && !disposed)
        setDetailError(
          "Could not load this decision. Select it again or refresh the list."
        );
    } finally {
      if (generation === detailGeneration && !disposed) setDetailLoading(false);
    }
  }

  function search(event: SubmitEvent) {
    event.preventDefault();
    const from = fromInput.value
      ? new Date(fromInput.value).getTime()
      : undefined;
    const to = toInput.value ? new Date(toInput.value).getTime() : undefined;
    if (
      (from !== undefined && (!Number.isSafeInteger(from) || from < 0)) ||
      (to !== undefined && (!Number.isSafeInteger(to) || to < 0)) ||
      (from !== undefined && to !== undefined && from > to)
    ) {
      setError("Choose a valid time range with From before To.");
      return;
    }
    const decisionId = decisionInput.value.trim() || undefined;
    const inferenceId = inferenceInput.value.trim() || undefined;
    const code = codeInput.value.trim() || undefined;
    if (
      [decisionId, inferenceId].some(
        (value) =>
          value !== undefined && !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value)
      )
    ) {
      setError(
        "IDs must start with a letter or number and use only letters, numbers, periods, underscores, colons, or hyphens (up to 128 characters)."
      );
      return;
    }
    if (code && !/^[a-z][a-z0-9_]{0,63}$/i.test(code)) {
      setError(
        "An error code must start with a letter and use only letters, numbers, or underscores (up to 64 characters)."
      );
      return;
    }
    void refresh({ from, to, decisionId, inferenceId, code });
  }

  async function startExport(single: boolean) {
    const dataEpoch = epoch();
    const decisionId = single ? selectedId() || undefined : undefined;
    if (!dataEpoch || exporting() || clearing() || (single && !detail()))
      return;
    const controller = new AbortController();
    exportController = controller;
    setExporting(true);
    setExportCount(0);
    setExportMessage("");
    try {
      const result = await downloadDiagnostics({
        query: query(),
        dataEpoch,
        mode: fullLocalExport() ? "local" : "sharing",
        decisionId,
        signal: controller.signal,
        onProgress: (count) => {
          if (!disposed && exportController === controller)
            setExportCount(count);
        },
      });
      if (!disposed && epoch() === dataEpoch)
        setExportMessage(
          `Downloaded ${result.count} decision(s).${
            result.truncated
              ? " Some evidence was truncated or the export reached its size/record limit. Check the manifest; narrow the time range if needed."
              : ""
          }`
        );
    } catch {
      if (!disposed)
        setExportMessage(
          controller.signal.aborted
            ? "Export cancelled."
            : "Could not export diagnostics. Refresh the records and try again."
        );
    } finally {
      if (exportController === controller) {
        exportController = null;
        if (!disposed) setExporting(false);
      }
    }
  }

  async function clearData() {
    const dataEpoch = epoch();
    if (!dataEpoch || !clearConfirm() || clearing()) return;
    setClearing(true);
    setClearMessage("");
    ++listGeneration;
    invalidateDetails();
    exportController?.abort();
    try {
      await clearLearningData(dataEpoch);
      if (disposed) return;
      setItems([]);
      setCursor(null);
      setEpoch(null);
      setClearConfirm(false);
      setClearMessage(
        "Learning data cleared. Settings and other saved extension data were preserved."
      );
      await refresh(query());
    } catch {
      if (!disposed) {
        setItems([]);
        setCursor(null);
        setEpoch(null);
        setClearConfirm(false);
        setClearMessage(
          "The clear operation did not finish. Some learning records may already be deleted. The current storage state has been refreshed; retry Clear learning data to finish."
        );
        await refresh(query());
      }
    } finally {
      if (!disposed) setClearing(false);
    }
  }

  return (
    <main class={styles.page}>
      <header class={styles.header}>
        <div>
          <p class={styles.eyebrow}>Popup Tab Switcher</p>
          <h1>Diagnostics</h1>
          <p class={styles.subtitle}>
            Inspect recorded decisions, predictions, and actual presentations.
          </p>
        </div>
        <button
          class={styles.primaryButton}
          onClick={() => void refresh()}
          disabled={busy()}
        >
          {loading() ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      <section
        class={styles.statusPanel}
        aria-label="Learning storage status"
        aria-busy={loading()}
      >
        <div class={styles.statusGrid}>
          <div>
            <span>Storage</span>
            <strong>{status()?.storage.state || "Loading…"}</strong>
            <small>
              {status()?.storage.code ||
                status()?.maintenanceError ||
                "Local learning records"}
            </small>
          </div>
          <div>
            <span>Collection</span>
            <strong>
              {status()?.control
                ? status()!.control!.collectionEnabled
                  ? "Enabled"
                  : "Paused"
                : "Unavailable"}
            </strong>
            <small>
              {status()?.collection.dropped ?? "—"} dropped ·{" "}
              {status()?.collection.failures ?? "—"} failures
              {status()?.collection.code
                ? ` · ${status()!.collection.code}`
                : ""}
            </small>
          </div>
          <div>
            <span>Logical storage budget</span>
            <strong>
              {formatBytes(status()?.usage?.logicalBytes)} /{" "}
              {formatBytes(status()?.limits?.maxBytes)}
            </strong>
            <small>
              Estimated record bytes, not physical disk use
              {status()?.usage?.cleanupPending ? " · cleanup pending" : ""}
            </small>
          </div>
          <div>
            <span>Retained decisions</span>
            <strong>
              {status()?.usage?.counts.decisions.toLocaleString() ?? "—"}
            </strong>
            <small>
              Oldest: {formatDate(status()?.earliestDecisionAt ?? null)}
            </small>
          </div>
        </div>
        <details class={styles.statusDetails}>
          <summary>Record counts and retention</summary>
          <div class={styles.metrics}>
            <For each={Object.entries(status()?.usage?.counts || {})}>
              {([name, count]) => (
                <span>
                  {name}: <strong>{count.toLocaleString()}</strong>
                </span>
              )}
            </For>
            <span>
              Average decision: {formatBytes(status()?.averageDecisionBytes)}
            </span>
            <span>
              Recent-sample P95: {formatBytes(status()?.p95DecisionBytes)}
            </span>
            <Show when={status()?.limits}>
              <>
                <span>
                  Record retention:{" "}
                  {Math.round(status()!.limits!.rawAgeMs / 86400000)} days
                </span>
                <span>
                  Log retention:{" "}
                  {Math.round(status()!.limits!.logAgeMs / 86400000)} days
                </span>
                <span>
                  Decision limit:{" "}
                  {status()!.limits!.maxDecisions.toLocaleString()}
                </span>
              </>
            </Show>
            <For each={Object.entries(status()?.usage?.evicted || {})}>
              {([name, count]) => (
                <span>
                  Evicted {name}: {count.toLocaleString()}
                </span>
              )}
            </For>
          </div>
        </details>
        <p class={styles.hint}>
          Snapshot updated{" "}
          {lastRefresh() ? formatDate(lastRefresh()) : "when loaded"}. Use
          Refresh to load changes; this page does not poll.
        </p>
      </section>

      <RuntimeDebugControls />

      <LearningControls
        dataEpoch={epoch()}
        refreshedAt={lastRefresh()}
        disabled={busy()}
      />

      <form class={styles.filters} onSubmit={search}>
        <div class={styles.sectionHeading}>
          <h2>Find decisions</h2>
          <span class={styles.hint}>
            Times use your local time zone. ID and code filters are exact
            matches.
          </span>
        </div>
        <div class={styles.filterGrid}>
          <label>
            From
            <input
              ref={fromInput!}
              type="datetime-local"
              step="1"
              disabled={busy()}
            />
          </label>
          <label>
            To
            <input
              ref={toInput!}
              type="datetime-local"
              step="1"
              disabled={busy()}
            />
          </label>
          <label>
            Decision ID
            <input
              ref={decisionInput!}
              type="text"
              placeholder="Exact decisionId"
              disabled={busy()}
            />
          </label>
          <label>
            Inference ID
            <input
              ref={inferenceInput!}
              type="text"
              placeholder="Exact inferenceId"
              disabled={busy()}
            />
          </label>
          <label>
            Error code
            <input
              ref={codeInput!}
              type="text"
              placeholder="Exact code"
              disabled={busy()}
            />
          </label>
          <button class={styles.primaryButton} type="submit" disabled={busy()}>
            Search
          </button>
        </div>
      </form>
      <Show when={error()}>
        <p class={styles.error} role="alert">
          {error()}
        </p>
      </Show>

      <section class={styles.exportPanel} aria-label="Export diagnostics">
        <div>
          <h2>Export diagnostics</h2>
          <p class={styles.hint}>
            Sharing mode consistently masks titles, domains, and runtime IDs.
            Individual behavior may still be identifiable. Exports exclude keys,
            identity secrets, headers, and screenshots. Files stay local;
            nothing is uploaded. Batch exports stop at 5,000 decisions or 50 MB.
            Export uses the last applied search; narrow its filters for larger
            histories.
          </p>
          <label class={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={fullLocalExport()}
              onChange={(event) =>
                setFullLocalExport(event.currentTarget.checked)
              }
              disabled={exporting() || clearing()}
            />
            Include original titles, domains, and IDs in a full local export
          </label>
        </div>
        <div class={styles.exportActions}>
          <button
            onClick={() => void startExport(true)}
            disabled={!detail() || exporting() || busy() || unavailable()}
          >
            Export selected JSON
          </button>
          <button
            onClick={() => void startExport(false)}
            disabled={exporting() || busy() || unavailable() || !searched()}
          >
            Export filtered JSONL
          </button>
          <Show when={exporting()}>
            <button onClick={() => exportController?.abort()}>
              Cancel export
            </button>
          </Show>
          <span role="status" aria-live="polite">
            {exporting()
              ? `Preparing ${exportCount()} decision(s)…`
              : exportMessage()}
          </span>
        </div>
      </section>

      <div class={styles.workspace}>
        <section
          class={styles.listPanel}
          aria-label="Decision list"
          aria-busy={loading()}
        >
          <div class={styles.listHeader}>
            <h2>
              Decisions <span>{items().length}</span>
            </h2>
            <small>{scanned().toLocaleString()} records scanned</small>
          </div>
          <div class={styles.decisionList}>
            <For each={items()}>
              {(item) => (
                <button
                  class={styles.decisionButton}
                  classList={{
                    [styles.selected]: selectedId() === item.decisionId,
                  }}
                  aria-pressed={selectedId() === item.decisionId}
                  disabled={clearing()}
                  onClick={() => void selectDecision(item.decisionId)}
                >
                  <span class={styles.decisionMeta}>
                    {formatDate(item.attemptedAt)}
                    <span class={styles.badge}>{item.trigger}</span>
                  </span>
                  <strong>{item.title || "Untitled context"}</strong>
                  <span>{item.domain || "Domain not recorded"}</span>
                  <span class={styles.identifier}>{item.decisionId}</span>
                  <span class={styles.decisionMeta}>
                    {item.candidateCount} candidates · {item.completeness}
                    <span>{item.outcome || item.state}</span>
                  </span>
                  <Show when={item.missingReasons.length}>
                    <small class={styles.warning}>
                      {item.missingReasons.join(", ")}
                    </small>
                  </Show>
                  <Show when={item.activationStatus}>
                    <small>Activation: {item.activationStatus}</small>
                  </Show>
                </button>
              )}
            </For>
            <Show when={!items().length}>
              <p class={styles.empty}>
                {loading()
                  ? "Loading decisions…"
                  : searched()
                  ? cursor()
                    ? "No matches in this scan. Load more to continue searching."
                    : "No decisions match these filters. Collection may be paused, or older records may have expired."
                  : "Search or refresh to load available decisions."}
              </p>
            </Show>
          </div>
          <Show when={cursor()}>
            <div class={styles.listFooter}>
              <button onClick={() => void loadMore()} disabled={busy()}>
                {loading() ? "Loading…" : "Load more"}
              </button>
              <small>Bounded pages may have no matching records.</small>
            </div>
          </Show>
        </section>
        <section
          class={styles.detailPanel}
          aria-label="Selected decision"
          aria-busy={detailLoading()}
        >
          <Show when={detailLoading()}>
            <p class={styles.empty} role="status">
              Loading decision detail…
            </p>
          </Show>
          <Show when={detailError()}>
            <p class={styles.error} role="alert">
              {detailError()}
            </p>
          </Show>
          <Show when={detail()}>
            <DiagnosticDetail detail={detail()!} />
          </Show>
          <Show when={!detailLoading() && !detailError() && !detail()}>
            <div class={styles.detailPlaceholder}>
              <span aria-hidden="true">↗</span>
              <h2>Select a decision</h2>
              <p>
                Load its recorded context, prediction links, presentation
                history, and outcome.
              </p>
            </div>
          </Show>
        </section>
      </div>

      <section class={styles.clearPanel}>
        <div>
          <h2>Clear learning data</h2>
          <p>
            Delete local behavior, decisions, predictions, presentations,
            outcomes, logs, and learned identity data. This is separate from
            Reset settings.
          </p>
          <p class={styles.hint}>
            Preserves provider keys, settings, MRU order, pins, screenshots, and
            the request budget. Deleted learning records cannot be recovered.
          </p>
        </div>
        <Show
          when={clearConfirm()}
          fallback={
            <button
              class={styles.dangerButton}
              disabled={busy() || unavailable() || exporting()}
              onClick={() => {
                setClearConfirm(true);
                setClearMessage("");
              }}
            >
              Clear learning data…
            </button>
          }
        >
          <div class={styles.clearConfirmation}>
            <strong>Delete all learning records?</strong>
            <p>
              Confirm to permanently clear this extension’s local learning
              history.
            </p>
            <div class={styles.buttonRow}>
              <button
                onClick={() => setClearConfirm(false)}
                disabled={clearing()}
              >
                Keep data
              </button>
              <button
                class={styles.dangerButton}
                onClick={() => void clearData()}
                disabled={clearing() || loading()}
              >
                {clearing() ? "Clearing…" : "Delete learning data"}
              </button>
            </div>
          </div>
        </Show>
        <Show when={clearMessage()}>
          <p role="status" class={styles.hint}>
            {clearMessage()}
          </p>
        </Show>
      </section>
    </main>
  );
}

export function renderDiagnosticsPage(): void {
  document.documentElement.classList.add(styles.root);
  render(() => <DiagnosticsPage />, document.body);
}
