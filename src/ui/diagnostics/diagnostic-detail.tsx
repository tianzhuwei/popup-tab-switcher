import { For, Show } from "solid-js/web";
import styles from "./diagnostics.module.scss";
import {
  createDiagnosticTimeline,
  formatDate,
  formatProbability,
} from "./detail-model";
import type { IDiagnosticDetail } from "../../modules/activity/diagnostics/contracts";
import type {
  IPageSnapshot,
  IRecordVersions,
} from "../../modules/activity/contracts";

interface IProps {
  detail: IDiagnosticDetail;
}

function Fields(props: { values: Record<string, unknown> }) {
  return (
    <dl class={styles.fields}>
      <For each={Object.entries(props.values)}>
        {([key, value]) => (
          <div>
            <dt>{key}</dt>
            <dd>
              {value === null || value === undefined
                ? "Not recorded"
                : typeof value === "object"
                ? JSON.stringify(value)
                : String(value)}
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
}

function Versions(props: { versions: IRecordVersions }) {
  return (
    <details class={styles.disclosure}>
      <summary>Record versions</summary>
      <Fields
        values={{
          Extension: props.versions.extensionVersion,
          Features: props.versions.featureVersion,
          Policy: props.versions.policyVersion,
          Question: props.versions.questionVersion,
          Identity: props.versions.identityVersion,
        }}
      />
    </details>
  );
}

function pageLabel(
  page:
    | (Pick<IPageSnapshot, "title" | "domain"> & { pageKey?: string | null })
    | null
): string {
  return page
    ? [page.title, page.domain].filter(Boolean).join(" · ") ||
        page.pageKey ||
        "Unknown page"
    : "Not recorded";
}

export function DiagnosticDetail(props: IProps) {
  const decision = () => props.detail.decision;
  const finalPresentation = () =>
    props.detail.presentations.find(
      (item) => item.displayRevision === decision().finalDisplayRevision
    );
  const candidateLabel = (tabKey: string | null) => {
    if (!tabKey) return "Not recorded";
    const candidate = decision().candidates.find(
      (item) => item.tabKey === tabKey
    );
    return candidate
      ? `${pageLabel(candidate)} (${tabKey})`
      : `${tabKey} · outside recorded candidate snapshot`;
  };
  const missing = () =>
    Array.from(
      new Set([...props.detail.missing, ...decision().missingReasons])
    );

  return (
    <article class={styles.detailContent}>
      <section class={styles.section}>
        <div class={styles.sectionHeading}>
          <h2>Decision detail</h2>
          <span class={styles.badge}>{decision().completeness}</span>
        </div>
        <p class={styles.identifier}>{decision().decisionId}</p>
        <Fields
          values={{
            Trigger: decision().trigger,
            Attempted: formatDate(decision().attemptedAt),
            State: decision().state,
            "Current page": pageLabel(decision().contextSnapshot.current),
            Scope: decision().scope.allWindows
              ? "All windows"
              : `Window ${decision().scope.windowId ?? "unknown"}`,
            "Local time at decision": `${
              decision().contextSnapshot.localTime.hour
            }:00 · weekday ${decision().contextSnapshot.localTime.weekday}`,
            Candidates: `${decision().candidates.length} recorded / ${
              decision().candidateCount
            } total`,
            "Snapshot truncated": decision().snapshotTruncated,
            "Final display revision": decision().finalDisplayRevision,
            "Observation sequence": decision().asOfObservationSeq,
          }}
        />
        <Show when={missing().length || props.detail.truncated}>
          <div class={styles.notice}>
            <strong>Incomplete evidence</strong>
            <ul>
              <For each={missing()}>{(reason) => <li>{reason}</li>}</For>
              <Show when={props.detail.truncated}>
                <li>Detail records reached the query limit.</li>
              </Show>
            </ul>
          </div>
        </Show>
        <p class={styles.hint}>
          Recorded inputs and outputs can be inspected here. Policy replay needs
          the matching code and feature versions; calling a model again may
          produce a different result.
        </p>
        <Versions versions={decision().versions} />
      </section>

      <section class={styles.section}>
        <h3>Evidence timeline</h3>
        <p class={styles.hint}>
          Times come from recorded events. A render receipt does not establish
          which rows the user saw.
        </p>
        <ol class={styles.timeline}>
          <For each={createDiagnosticTimeline(props.detail)}>
            {(entry) => (
              <li>
                <time title={formatDate(entry.at)}>
                  {new Date(entry.at).toLocaleTimeString(undefined, {
                    hour12: false,
                  })}
                  <small>
                    {entry.at - decision().attemptedAt >= 0 ? "+" : ""}
                    {entry.at - decision().attemptedAt} ms
                  </small>
                </time>
                <div>
                  <strong>{entry.label}</strong>
                  <p>{entry.description}</p>
                </div>
              </li>
            )}
          </For>
        </ol>
      </section>

      <section class={styles.section}>
        <h3>Candidates and frozen features</h3>
        <p class={styles.hint}>
          Positions below are 1-based. Actual position and probability refer
          only to the recorded final display revision; “—” means not recorded in
          that presentation.
        </p>
        <div class={styles.tableScroll}>
          <table>
            <thead>
              <tr>
                <th>Candidate</th>
                <th>MRU</th>
                <th>Protected roles</th>
                <th>Model option</th>
                <th>Actual position</th>
                <th>Displayed probability</th>
                <th>Frozen features</th>
              </tr>
            </thead>
            <tbody>
              <For each={decision().candidates}>
                {(candidate) => {
                  const actualIndex = () =>
                    finalPresentation()?.orderedTabKeys.indexOf(
                      candidate.tabKey
                    );
                  return (
                    <tr>
                      <td>
                        <strong>{candidate.title || "Untitled"}</strong>
                        <small>
                          {candidate.domain || "Domain not recorded"}
                        </small>
                        <small class={styles.identifier}>
                          {candidate.tabKey}
                        </small>
                      </td>
                      <td>{candidate.mruRank + 1}</td>
                      <td>{candidate.protectedReasons.join(", ") || "None"}</td>
                      <td>
                        {candidate.includedInModel
                          ? candidate.criterionId || "Included"
                          : "Excluded"}
                        <small>{candidate.eligibilityReason}</small>
                      </td>
                      <td>
                        {actualIndex() !== undefined && actualIndex()! >= 0
                          ? actualIndex()! + 1
                          : "—"}
                      </td>
                      <td>
                        {formatProbability(
                          finalPresentation()?.displayProbabilities[
                            candidate.tabKey
                          ]
                        )}
                      </td>
                      <td>
                        <details>
                          <summary>View features</summary>
                          <Fields values={{ ...candidate.features }} />
                        </details>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </div>
        <Show when={!decision().candidates.length}>
          <p class={styles.empty}>No candidate snapshot was retained.</p>
        </Show>
        <details class={styles.disclosure}>
          <summary>Recorded MRU order and recent context</summary>
          <Fields
            values={{
              "MRU tab keys": decision().contextSnapshot.mruTabKeys.join(" → "),
              "Recent visits": decision()
                .contextSnapshot.recentVisits.map(pageLabel)
                .join(" → "),
              "Current tab": decision().currentTabKey,
              "Previous tab": decision().previousTabKey,
              "Pinned tabs": decision().pinnedTabKeys.join(", ") || "None",
            }}
          />
        </details>
      </section>

      <section class={styles.section}>
        <h3>Predictions and cache links</h3>
        <p class={styles.hint}>
          A successful prediction may never have been displayed. Link status and
          presentation receipts are separate evidence.
        </p>
        <Show
          when={decision().inferenceLinks.length}
          fallback={<p class={styles.empty}>No prediction links recorded.</p>}
        >
          <div class={styles.tableScroll}>
            <table>
              <thead>
                <tr>
                  <th>Inference</th>
                  <th>Link status</th>
                  <th>Cache age</th>
                  <th>Display revision</th>
                  <th>Not applied / missing reason</th>
                </tr>
              </thead>
              <tbody>
                <For each={decision().inferenceLinks}>
                  {(link) => (
                    <tr>
                      <td class={styles.identifier}>{link.inferenceId}</td>
                      <td>{link.status}</td>
                      <td>
                        {link.cacheAgeMs === null
                          ? "Not recorded"
                          : `${link.cacheAgeMs} ms`}
                      </td>
                      <td>{link.displayRevision ?? "—"}</td>
                      <td>{link.reason || "—"}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
        <For each={props.detail.predictions}>
          {(prediction) => (
            <details class={styles.disclosure}>
              <summary>
                <span class={styles.identifier}>{prediction.inferenceId}</span>{" "}
                · {prediction.status} · {prediction.source}
              </summary>
              <Fields
                values={{
                  Source: prediction.source,
                  Trigger: prediction.trigger,
                  Provider: prediction.provider,
                  "Requested model": prediction.requestedModel,
                  "Resolved model": prediction.resolvedModel,
                  Started: formatDate(prediction.startedAt),
                  Finished: formatDate(prediction.finishedAt),
                  "Elapsed ms": prediction.elapsedMs,
                  "Provider latency ms": prediction.providerLatencyMs,
                  "Configuration revision": prediction.configRevision,
                  "Error code": prediction.errorCode,
                  "HTTP status": prediction.httpStatus,
                  "Probability transform": prediction.probabilityTransform,
                  Confidence: prediction.confidence,
                  "Input tokens": prediction.inputTokens,
                  "Request current page": pageLabel(
                    prediction.stateSnapshot.current
                  ),
                  "Request local time": `${prediction.stateSnapshot.localTime.hour}:00 · weekday ${prediction.stateSnapshot.localTime.weekday}`,
                  "Request recent visits": prediction.stateSnapshot.recentVisits
                    .map(pageLabel)
                    .join(" → "),
                }}
              />
              <div class={styles.tableScroll}>
                <table>
                  <thead>
                    <tr>
                      <th>Input position</th>
                      <th>Option / candidate</th>
                      <th>MRU position</th>
                      <th>Raw probability</th>
                      <th>Accepted probability</th>
                      <th>Input features</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={prediction.stateSnapshot.candidates}>
                      {(candidate, index) => (
                        <tr>
                          <td>{index() + 1}</td>
                          <td>
                            <strong>{candidate.title}</strong>
                            <small>{candidate.domain}</small>
                            <small class={styles.identifier}>
                              {candidate.id} ·{" "}
                              {prediction.criteriaSnapshot.tabKeys[
                                candidate.id
                              ] || "Tab mapping missing"}
                            </small>
                          </td>
                          <td>{candidate.recentRank + 1}</td>
                          <td>
                            {formatProbability(
                              prediction.rawProbabilities?.[candidate.id]
                            )}
                          </td>
                          <td>
                            {formatProbability(
                              prediction.acceptedProbabilities?.[candidate.id]
                            )}
                          </td>
                          <td>
                            <details>
                              <summary>View input</summary>
                              <Fields values={{ ...candidate }} />
                            </details>
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
              <Versions versions={prediction.versions} />
            </details>
          )}
        </For>
      </section>

      <section class={styles.section}>
        <h3>Actual presentations</h3>
        <Show
          when={props.detail.presentations.length}
          fallback={
            <p class={styles.empty}>
              No presentation receipt was retained. Actual ordering is unknown.
            </p>
          }
        >
          <For each={props.detail.presentations}>
            {(presentation) => (
              <details
                class={styles.disclosure}
                open={
                  presentation.displayRevision ===
                  decision().finalDisplayRevision
                }
              >
                <summary>
                  Revision {presentation.displayRevision} ·{" "}
                  {presentation.reason} · {presentation.rankingSource}
                </summary>
                <Fields
                  values={{
                    Rendered: formatDate(presentation.renderedAt),
                    "Elapsed ms": presentation.elapsedMs,
                    "Ranking source": presentation.rankingSource,
                    Inference: presentation.inferenceId,
                    "Cache age ms": presentation.cacheAgeMs,
                    "Rendered count": presentation.renderedCount,
                    "List truncated": presentation.listTruncated,
                    "Visibility evidence": presentation.visibilityScope,
                    Locked: formatDate(presentation.lockedAt),
                    "Lock reason": presentation.lockReason,
                    Selected: candidateLabel(presentation.selectedTabKey),
                    "Selected index (0-based)": presentation.selectedIndex,
                  }}
                />
                <ol class={styles.orderList}>
                  <For each={presentation.orderedTabKeys}>
                    {(tabKey) => (
                      <li>
                        {candidateLabel(tabKey)}
                        <small>
                          {presentation.protectedReasonsByTab[tabKey]?.join(
                            ", "
                          ) || "Unprotected"}{" "}
                          · probability{" "}
                          {formatProbability(
                            presentation.displayProbabilities[tabKey]
                          )}
                        </small>
                      </li>
                    )}
                  </For>
                </ol>
              </details>
            )}
          </For>
        </Show>
      </section>

      <section class={styles.section}>
        <h3>Intent and observed activation</h3>
        <Show
          when={props.detail.outcome}
          fallback={<p class={styles.empty}>No outcome record was retained.</p>}
        >
          <>
            <Fields
              values={{
                Outcome: props.detail.outcome!.kind,
                Reason: props.detail.outcome!.reason,
                "Requested target": candidateLabel(
                  props.detail.outcome!.requestedTabKey
                ),
                "Confirmation method": props.detail.outcome!.confirmationMethod,
                "Intent time": formatDate(props.detail.outcome!.requestedAt),
                "Display revision": props.detail.outcome!.displayRevision,
                "Displayed index (0-based)":
                  props.detail.outcome!.displayedIndex,
                "Baseline index (0-based)": props.detail.outcome!.baselineIndex,
                "Activation status": props.detail.outcome!.activationStatus,
                "Observed target": candidateLabel(
                  props.detail.outcome!.activatedTabKey
                ),
                "Activation time": formatDate(
                  props.detail.outcome!.activatedAt
                ),
                "Failure code": props.detail.outcome!.failureCode,
                "Keyboard steps": props.detail.outcome!.keyboardSteps,
                "Pointer selections": props.detail.outcome!.pointerSelections,
                "Scroll events": props.detail.outcome!.scrollEvents,
                "Training eligibility":
                  props.detail.outcome!.trainingEligibility,
                "Exclusion reasons":
                  props.detail.outcome!.exclusionReasons.join(", ") || "None",
                Ended: formatDate(props.detail.outcome!.endedAt),
              }}
            />
            <p class={styles.hint}>
              Selection intent alone is not proof of Chrome activation. Unknown
              or pending activation remains unresolved.
            </p>
          </>
        </Show>
      </section>

      <section class={styles.section}>
        <h3>Related diagnostic logs</h3>
        <Show
          when={props.detail.logs.length}
          fallback={
            <p class={styles.empty}>
              No related diagnostic logs were retained.
            </p>
          }
        >
          <div class={styles.tableScroll}>
            <table>
              <thead>
                <tr>
                  <th>Time / level</th>
                  <th>Component / event</th>
                  <th>Code</th>
                  <th>Safe details</th>
                </tr>
              </thead>
              <tbody>
                <For each={props.detail.logs}>
                  {(log) => (
                    <tr>
                      <td>
                        {formatDate(log.occurredAt)}
                        <small>
                          {log.level} · {log.repeatCount} occurrence(s)
                        </small>
                      </td>
                      <td>
                        {log.component}
                        <small>{log.event}</small>
                      </td>
                      <td>
                        {log.code}
                        <small class={styles.identifier}>
                          {log.inferenceId || ""}
                        </small>
                      </td>
                      <td>
                        <Fields values={{ ...log.safeDetails }} />
                        <Show when={log.repeatCount > 1}>
                          <small>
                            Last occurrence: {formatDate(log.lastOccurredAt)}
                          </small>
                        </Show>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </section>
    </article>
  );
}
