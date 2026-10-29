import { createSignal, onCleanup, onMount } from "solid-js";
import { Show } from "solid-js/web";
import styles from "./diagnostics.module.scss";
import { formatBytes } from "./detail-model";
import {
  clearRuntimeDebugLog,
  downloadRuntimeDebugLog,
  getRuntimeDebugStatus,
  setRuntimeDebugEnabled,
} from "../api/runtime-debug";
import type { IRuntimeDebugStatus } from "../../platform/logging/runtime-debug-contracts";

/** Runtime evidence stays independent of learning collection and its storage. */
export function RuntimeDebugControls() {
  const [status, setStatus] = createSignal<IRuntimeDebugStatus | null>(null);
  const [pending, setPending] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [error, setError] = createSignal("");
  let disposed = false;

  onMount(() => void refresh());
  onCleanup(() => {
    disposed = true;
  });

  async function run(action: () => Promise<void>) {
    if (pending()) return;
    setPending(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch {
      if (!disposed)
        setError("Could not update runtime debug. Refresh and try again.");
    } finally {
      if (!disposed) setPending(false);
    }
  }

  function refresh() {
    return run(async () => {
      const next = await getRuntimeDebugStatus();
      if (!disposed) setStatus(next);
    });
  }

  function changeEnabled(enabled: boolean) {
    return run(async () => {
      const next = await setRuntimeDebugEnabled(enabled);
      if (disposed) return;
      setStatus(next);
      setMessage(enabled ? "Runtime debug enabled." : "Runtime debug paused.");
    });
  }

  function clear() {
    return run(async () => {
      const next = await clearRuntimeDebugLog();
      if (disposed) return;
      setStatus(next);
      setMessage("Runtime debug log cleared.");
    });
  }

  function download() {
    return run(async () => {
      const count = await downloadRuntimeDebugLog();
      if (!disposed) setMessage(`Exported ${count} runtime debug record(s).`);
    });
  }

  return (
    <section
      class={styles.learningPanel}
      aria-label="Runtime debug"
      aria-busy={pending()}
    >
      <div class={styles.sectionHeading}>
        <h2>Runtime debug</h2>
        <button
          type="button"
          disabled={pending()}
          onClick={() => void refresh()}
        >
          Refresh debug status
        </button>
      </div>
      <p class={styles.hint}>
        Enable this before reproducing a problem, then export the local log.
        Records include extension operations and sanitized errors. Page content,
        URLs, API keys, and model requests are excluded.
      </p>
      <label class={styles.checkboxLabel}>
        <input
          type="checkbox"
          checked={status()?.enabled || false}
          disabled={pending() || !status()}
          on:click={(event) => {
            event.preventDefault();
            void changeEnabled(!status()?.enabled);
          }}
        />
        Enable runtime debug
      </label>
      <p class={styles.hint}>
        Off by default. The preference is saved; logs are cleared when the
        extension reloads or the browser restarts. Keep at most 1,000 records or
        1 MiB. This does not change learning collection.
      </p>
      <Show when={status()}>
        <div class={styles.metrics}>
          <span>
            Recording:{" "}
            <strong>{status()!.enabled ? "Enabled" : "Paused"}</strong>
          </span>
          <span>
            Retained records:{" "}
            <strong>{status()!.count.toLocaleString()}</strong>
          </span>
          <span>
            Log size: <strong>{formatBytes(status()!.bytes)}</strong>
          </span>
        </div>
      </Show>
      <div class={styles.learningActions}>
        <button
          type="button"
          disabled={pending() || !status()}
          onClick={() => void download()}
        >
          Export debug log
        </button>
        <button
          type="button"
          disabled={pending() || !status()}
          onClick={() => void clear()}
        >
          Clear debug log
        </button>
        <span class={styles.hint} role="status" aria-live="polite">
          {pending() ? "Updating runtime debug…" : message()}
        </span>
      </div>
      <Show when={error()}>
        <p class={styles.error} role="alert">
          {error()}
        </p>
      </Show>
    </section>
  );
}
