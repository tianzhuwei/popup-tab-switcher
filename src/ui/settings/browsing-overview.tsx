import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { For, Show } from "solid-js/web";
import type { IBrowsingStatistics } from "../../modules/activity/statistics/contracts";
import { getBrowsingStatistics } from "../api/statistics";
import { openDiagnostics } from "../api/settings";
import styles from "./browsing-overview.module.scss";

type Period = 1 | 7 | 30;
type Metric = "historyVisits" | "focusedMs" | "activations";
const periods: { days: Period; label: string }[] = [
  { days: 1, label: "1 day" },
  { days: 7, label: "1 week" },
  { days: 30, label: "1 month" },
];
const metrics: { key: Metric; label: string }[] = [
  { key: "historyVisits", label: "History visits" },
  { key: "focusedMs", label: "Focused time" },
  { key: "activations", label: "Tab switches" },
];
const countFormatter = new Intl.NumberFormat();

export function BrowsingOverview() {
  const [days, setDays] = createSignal<Period>(7);
  const [data, setData] = createSignal<IBrowsingStatistics>();
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal("");
  const [actionError, setActionError] = createSignal("");
  const [metric, setMetric] = createSignal<Metric>("activations");
  const [sort, setSort] = createSignal<Metric>("focusedMs");
  const [descending, setDescending] = createSignal(true);
  const [search, setSearch] = createSignal("");
  let requestId = 0;
  let disposed = false;
  const sites = createMemo(() => {
    const query = search().trim().toLowerCase();
    const key = sort();
    return [...(data()?.sites ?? [])]
      .filter((site) => site.domain.toLowerCase().includes(query))
      .sort((a, b) => {
        const left = a[key];
        const right = b[key];
        if (left === null && right !== null) return 1;
        if (right === null && left !== null) return -1;
        const difference = (left ?? 0) - (right ?? 0);
        return (
          (descending() ? -difference : difference) ||
          a.domain.localeCompare(b.domain)
        );
      });
  });
  const chartMaximum = createMemo(() =>
    Math.max(1, ...(data()?.daily ?? []).map((day) => day[metric()] ?? 0))
  );
  const chartHasValues = createMemo(
    () => data()?.daily.some((day) => day[metric()] !== null) ?? false
  );

  onMount(() => {
    document.addEventListener("visibilitychange", refreshWhenVisible);
    void load();
  });
  onCleanup(() => {
    disposed = true;
    requestId++;
    document.removeEventListener("visibilitychange", refreshWhenVisible);
  });

  return (
    <div class={styles.overview}>
      <div class={styles.toolbar}>
        <div
          class={styles.periods}
          role="group"
          aria-label="Statistics time range"
        >
          <For each={periods}>
            {(period) => (
              <button
                type="button"
                aria-pressed={days() === period.days}
                classList={{ [styles.selected]: days() === period.days }}
                onClick={() => {
                  if (days() === period.days) return;
                  setDays(period.days);
                  void load();
                }}
              >
                {period.label}
              </button>
            )}
          </For>
        </div>
        <button
          type="button"
          class={styles.button}
          disabled={loading()}
          onClick={() => void load()}
        >
          <i class={styles.icon} aria-hidden="true">
            refresh
          </i>
          {loading() ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <Show when={error()}>
        <div class={styles.error} role="alert">
          <strong>Statistics could not be loaded.</strong>
          <p>{error()}</p>
          <button
            type="button"
            class={styles.button}
            onClick={() => void load()}
          >
            Try again
          </button>
        </div>
      </Show>
      <Show when={loading()}>
        <div class={styles.loading} role="status">
          Loading browsing activity…
        </div>
      </Show>
      <Show when={data()} keyed>
        {(statistics) => (
          <>
            <div class={styles.recording}>
              <div>
                <span
                  class={styles.statusDot}
                  classList={{
                    [styles.statusDot_paused]:
                      !statistics.coverage.collectionEnabled,
                  }}
                />
                <strong>
                  {statistics.coverage.collectionEnabled
                    ? "Local collection enabled"
                    : "Local collection paused"}
                </strong>
                <span class={styles.updated}>
                  Updated{" "}
                  {formatDate(statistics.asOf, statistics.timeZone, true)}
                </span>
              </div>
              <button
                type="button"
                class={styles.linkButton}
                onClick={manageCollection}
              >
                Manage collection
              </button>
            </div>
            <Show when={actionError()}>
              <p class={styles.error} role="alert">
                {actionError()}
              </p>
            </Show>
            <div class={styles.summary}>
              <MetricCard
                icon="public"
                label="History visits"
                value={formatValue(
                  statistics.totals.historyVisits,
                  "historyVisits"
                )}
                note={
                  statistics.coverage.historyEnabled
                    ? statistics.coverage.historyPermission
                      ? "Imported navigation records"
                      : "History access unavailable"
                    : "History import is off"
                }
              />
              <MetricCard
                icon="schedule"
                label="Estimated active time"
                value={formatValue(statistics.totals.focusedMs, "focusedMs")}
                note="Recorded foreground intervals"
              />
              <MetricCard
                icon="swap_horiz"
                label="Tab switches"
                value={formatValue(
                  statistics.totals.activations,
                  "activations"
                )}
                note="Recorded tab activations"
              />
              <MetricCard
                icon="language"
                label="Sites"
                value={countFormatter.format(statistics.totals.siteCount)}
                note="Distinct recorded hostnames"
              />
            </div>
            <div class={styles.coverageNote}>
              <i class={styles.icon} aria-hidden="true">
                info_outline
              </i>
              <p>
                Based on retained local records. Coverage may be incomplete;
                active time stops after one minute of system inactivity and
                excludes unverified gaps.
                <Show when={!statistics.coverage.historyEnabled}>
                  {" "}
                  History import is off, so visit counts are unavailable.
                </Show>
                <Show
                  when={
                    statistics.coverage.historyEnabled &&
                    !statistics.coverage.historyPermission
                  }
                >
                  {" "}
                  History access is unavailable.
                </Show>
              </p>
            </div>
            <section class={styles.card} aria-labelledby="activity-trend-title">
              <div class={styles.cardHeader}>
                <div>
                  <h2 id="activity-trend-title">Activity over time</h2>
                  <p>{rangeLabel(statistics)}</p>
                </div>
                <label class={styles.metricLabel}>
                  Show
                  <select
                    value={metric()}
                    onChange={(event) =>
                      setMetric(event.currentTarget.value as Metric)
                    }
                  >
                    <For each={metrics}>
                      {(option) => (
                        <option value={option.key}>{option.label}</option>
                      )}
                    </For>
                  </select>
                </label>
              </div>
              <Show
                when={chartHasValues()}
                fallback={
                  <p class={styles.empty}>
                    This metric is unavailable for the selected period.
                  </p>
                }
              >
                <figure class={styles.figure}>
                  <figcaption class={styles.chartCaption}>
                    {metrics.find((entry) => entry.key === metric())?.label} by
                    local calendar day
                  </figcaption>
                  <ul
                    class={styles.chart}
                    aria-label="Daily activity, with a recorded value for each day."
                  >
                    <For each={statistics.daily}>
                      {(day, index) => (
                        <li
                          class={styles.chartDay}
                          title={`${day.date}: ${formatValue(
                            day[metric()],
                            metric()
                          )}`}
                        >
                          <span class={styles.srOnly}>
                            {day.date}: {formatValue(day[metric()], metric())}
                          </span>
                          <div class={styles.barTrack} aria-hidden="true">
                            <Show
                              when={day[metric()] !== null}
                              fallback={
                                <span class={styles.unknownValue}>—</span>
                              }
                            >
                              <div
                                class={styles.bar}
                                style={{
                                  height: `${
                                    ((day[metric()] ?? 0) / chartMaximum()) *
                                    100
                                  }%`,
                                }}
                              />
                            </Show>
                          </div>
                          <span
                            class={styles.dayLabel}
                            aria-hidden="true"
                            classList={{
                              [styles.dayLabel_sparse]:
                                statistics.daily.length > 10 &&
                                index() % 5 !== 0 &&
                                index() !== statistics.daily.length - 1,
                            }}
                          >
                            {day.date.slice(5)}
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                  <p class={styles.chartFootnote}>
                    Bars use the same scale. First and last days may cover only
                    part of a day.
                  </p>
                </figure>
              </Show>
            </section>
            <section class={styles.card} aria-labelledby="sites-title">
              <div class={styles.cardHeader}>
                <div>
                  <h2 id="sites-title">Your sites</h2>
                  <p>Compare frequency and estimated foreground time.</p>
                </div>
                <label class={styles.search}>
                  <span class={styles.srOnly}>Filter sites by hostname</span>
                  <i class={styles.icon} aria-hidden="true">
                    search
                  </i>
                  <input
                    type="search"
                    placeholder="Find a site"
                    value={search()}
                    onInput={(event) => setSearch(event.currentTarget.value)}
                  />
                </label>
              </div>
              <Show
                when={statistics.sites.length > 0}
                fallback={
                  <div class={styles.empty}>
                    <strong>No site activity in this period.</strong>
                    <p>
                      Enable local collection in Diagnostics, or choose another
                      period. Data appears as activity is recorded.
                    </p>
                  </div>
                }
              >
                <div
                  class={styles.tableScroll}
                  tabindex="0"
                  aria-label="Site activity table; scroll horizontally on smaller screens"
                >
                  <table class={styles.table}>
                    <caption class={styles.srOnly}>
                      Recorded site activity. Activate a column heading to
                      change sorting.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Site</th>
                        <For each={metrics}>
                          {(column) => (
                            <th
                              scope="col"
                              aria-sort={
                                sort() === column.key
                                  ? descending()
                                    ? "descending"
                                    : "ascending"
                                  : "none"
                              }
                            >
                              <button
                                type="button"
                                onClick={() => changeSort(column.key)}
                              >
                                {column.label}
                                <span aria-hidden="true">
                                  {sort() === column.key
                                    ? descending()
                                      ? " ↓"
                                      : " ↑"
                                    : " ↕"}
                                </span>
                              </button>
                            </th>
                          )}
                        </For>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={sites()}>
                        {(site) => (
                          <tr>
                            <th scope="row">
                              <span class={styles.siteIdentity}>
                                <span
                                  class={styles.siteIcon}
                                  aria-hidden="true"
                                >
                                  {site.domain[0]?.toUpperCase() || "·"}
                                </span>
                                <span class={styles.hostname}>
                                  {site.domain}
                                </span>
                              </span>
                            </th>
                            <For each={metrics}>
                              {(column) => (
                                <td>
                                  {formatValue(site[column.key], column.key)}
                                </td>
                              )}
                            </For>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </div>
                <Show when={sites().length === 0}>
                  <p class={styles.empty}>No matching hostnames.</p>
                </Show>
                <p class={styles.tableNote}>
                  {countFormatter.format(sites().length)} shown ·{" "}
                  {countFormatter.format(statistics.totals.siteCount)} sites in
                  retained records. The list includes up to 200 hostnames.
                  <Show when={hasTruncated(statistics)}>
                    {" "}
                    Results are bounded; totals may include sites outside this
                    list.
                  </Show>
                </p>
              </Show>
            </section>
            <details class={styles.details}>
              <summary>How these numbers are collected</summary>
              <div class={styles.definitions}>
                <p>
                  <strong>History visits</strong> are optional imported
                  navigation records. <strong>Tab switches</strong> are recorded
                  activations; they are a separate source and are never added to
                  visit counts.
                </p>
                <p>
                  <strong>Estimated active time</strong> sums recorded intervals
                  while a tab was active in the focused browser window,
                  including the current confirmed interval. It includes the
                  first minute of inactivity, excludes unverified gaps, and does
                  not measure active reading. An em dash means unavailable, not
                  zero.
                </p>
                <p>
                  Periods cover the preceding{" "}
                  {statistics.days === 1
                    ? "24 hours"
                    : `${statistics.days} days`}
                  ; daily bars use {statistics.timeZone}. Collection and
                  retention limits can leave gaps, so these are partial
                  observations.
                </p>
                <dl>
                  <div>
                    <dt>Oldest event in this result</dt>
                    <dd>
                      {formatOptionalDate(
                        statistics.coverage.oldestEventAt,
                        statistics.timeZone
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Oldest history visit in this result</dt>
                    <dd>
                      {formatOptionalDate(
                        statistics.coverage.oldestHistoryAt,
                        statistics.timeZone
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>History import</dt>
                    <dd>
                      {statistics.coverage.historyEnabled
                        ? statistics.coverage.historyStatus || "Enabled"
                        : "Off"}
                    </dd>
                  </div>
                  <div>
                    <dt>Query limit reached</dt>
                    <dd>
                      {hasTruncated(statistics)
                        ? "Yes — some results may be omitted"
                        : "No"}
                    </dd>
                  </div>
                  <div>
                    <dt>Unattributed tab switches</dt>
                    <dd>
                      {formatValue(
                        statistics.coverage.unattributed.activations,
                        "activations"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Unattributed history visits</dt>
                    <dd>
                      {formatValue(
                        statistics.coverage.unattributed.historyVisits,
                        "historyVisits"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Unattributed focused time</dt>
                    <dd>
                      {formatValue(
                        statistics.coverage.unattributed.focusedMs,
                        "focusedMs"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Records scanned</dt>
                    <dd>
                      {countFormatter.format(
                        statistics.coverage.scanned.events
                      )}{" "}
                      events ·{" "}
                      {countFormatter.format(
                        statistics.coverage.scanned.historyVisits
                      )}{" "}
                      history visits
                    </dd>
                  </div>
                  <div>
                    <dt>Recorded intervals</dt>
                    <dd>
                      {countFormatter.format(statistics.totals.knownIntervals)}
                    </dd>
                  </div>
                  <div>
                    <dt>Retention removals</dt>
                    <dd>
                      {countFormatter.format(
                        Object.values(statistics.coverage.evicted).reduce(
                          (total, count) => total + count,
                          0
                        )
                      )}{" "}
                      records
                    </dd>
                  </div>
                </dl>
                <Show when={statistics.coverage.reasons.length > 0}>
                  <p>
                    <strong>Coverage notes:</strong>{" "}
                    {statistics.coverage.reasons
                      .map((reason) => coverageReason(reason))
                      .join("; ")}
                    .
                  </p>
                </Show>
                <p>
                  Collection permissions, history import, exports and
                  learning-data clearing are managed in Diagnostics. Statistics
                  stay local and do not automatically change Smart ranking
                  inputs.
                </p>
              </div>
            </details>
          </>
        )}
      </Show>
    </div>
  );

  function refreshWhenVisible() {
    if (!disposed && document.visibilityState === "visible" && !loading()) {
      void load();
    }
  }

  async function load() {
    const current = ++requestId;
    setData(undefined);
    setError("");
    setLoading(true);
    try {
      const result = await getBrowsingStatistics({
        days: days(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (!disposed && current === requestId) setData(result);
    } catch (reason) {
      if (!disposed && current === requestId) setError(String(reason));
    } finally {
      if (!disposed && current === requestId) setLoading(false);
    }
  }

  function changeSort(key: Metric) {
    if (sort() === key) setDescending((value) => !value);
    else {
      setSort(key);
      setDescending(true);
    }
  }

  function manageCollection() {
    setActionError("");
    void openDiagnostics().catch((reason) => {
      if (!disposed)
        setActionError(`Could not open Diagnostics: ${String(reason)}`);
    });
  }
}

function MetricCard(props: {
  icon: string;
  label: string;
  value: string;
  note: string;
}) {
  return (
    <article class={styles.metricCard}>
      <div class={styles.metricTitle}>
        <span>{props.label}</span>
        <i class={styles.icon} aria-hidden="true">
          {props.icon}
        </i>
      </div>
      <strong class={styles.metricValue}>{props.value}</strong>
      <p>{props.note}</p>
    </article>
  );
}

function formatValue(value: number | null, metric: Metric): string {
  if (value === null) return "—";
  if (metric !== "focusedMs") return countFormatter.format(value);
  if (value === 0) return "0 min";
  const minutes = Math.floor(value / 60000);
  if (minutes === 0) return "<1 min";
  const hours = Math.floor(minutes / 60);
  return hours
    ? `${countFormatter.format(hours)}h ${minutes % 60}m`
    : `${minutes} min`;
}

function formatDate(
  timestamp: number,
  timeZone: string,
  withTime = false
): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    month: "short",
    day: "numeric",
    ...(withTime ? ({ hour: "2-digit", minute: "2-digit" } as const) : {}),
  }).format(timestamp);
}

function formatOptionalDate(
  timestamp: number | null,
  timeZone: string
): string {
  return timestamp === null
    ? "No retained records"
    : formatDate(timestamp, timeZone, true);
}

function rangeLabel(data: IBrowsingStatistics): string {
  return `${formatDate(data.from, data.timeZone, true)} – ${formatDate(
    data.to,
    data.timeZone,
    true
  )}`;
}

function hasTruncated(data: IBrowsingStatistics): boolean {
  return Object.values(data.coverage.truncated).some(Boolean);
}

function coverageReason(reason: string): string {
  const descriptions: Record<string, string> = {
    observed_evidence_only: "Only recorded observations are included",
    active_foreground_time_estimated:
      "Active time pauses after one minute of system inactivity",
    open_and_worker_interrupted_intervals_not_counted:
      "Ongoing or interrupted intervals are excluded",
    current_interval_confirmed:
      "Confirmed time in the current interval is included",
    current_interval_live_tail: "The current foreground interval is included",
    unconfirmed_gaps_not_counted: "Unverified interruption gaps are excluded",
    collection_gaps_not_reconstructed:
      "Missing collection periods are not reconstructed",
    collection_disabled: "Local collection is paused",
    history_unavailable: "History visits are unavailable",
    history_import_incomplete: "History import is incomplete",
    unknown_durations: "Some durations are unknown",
    retained_data_evicted:
      "Some older records were removed by retention limits",
    scan_truncated: "Query or display limits were reached",
    missing_page_metadata: "Some activity could not be attributed to a site",
    no_observations: "No observations were found in this period",
  };
  return descriptions[reason] || reason.replace(/[-_]/g, " ");
}
