import { createSignal, onCleanup, onMount } from "solid-js";
import { For, Show } from "solid-js/web";
import styles from "./settings.module.scss";
import rankingStyles from "./smart-ranking-settings.module.scss";
import type { ISettingsResetTarget } from "./settings-reset";
import { MSwitch } from "../components/m-switch";
import {
  getSmartRankingSettings,
  setSmartRankingConfig,
  setSmartRankingEnabled,
  testSmartRankingConfig,
  requestRankingPermission,
  subscribeRankingSettingsChanged,
} from "../api/ranking";
import {
  defaultSmartRankingConfig,
  defaultSmartRankingProviders,
  getRankingPermissionOrigin,
  normalizeSmartRankingProviders,
} from "../../modules/ranking/config";
import type {
  ISmartRankingConfig,
  ISmartRankingSettings,
  ISmartRankingTestResult,
  RankingProvider,
} from "../../modules/ranking/contracts";

type SettingsAction = "test" | "save" | "toggle";
const providerOptions: { id: RankingProvider; name: string; model: string }[] =
  [
    { id: "jev", name: "Jev", model: "jev-latest" },
    { id: "bailian", name: "Alibaba Cloud", model: "decision-model-preview" },
  ];

interface IProps {
  active: boolean;
  compact?: boolean;
  onResetReady?: (target: ISettingsResetTarget) => void;
}

export function SmartRankingSettings(props: IProps) {
  const [config, setConfig] = createSignal<ISmartRankingConfig>({
    ...defaultSmartRankingConfig,
  });
  const [providers, setProviders] = createSignal<
    ISmartRankingSettings["providers"]
  >(
    normalizeSmartRankingProviders(
      defaultSmartRankingProviders,
      defaultSmartRankingConfig
    )
  );
  const [status, setStatus] = createSignal("Loading settings…");
  const [pending, setPending] = createSignal(true);
  const [loaded, setLoaded] = createSignal(false);
  const [pendingAction, setPendingAction] = createSignal<
    "load" | SettingsAction
  >("load");
  const [testResult, setTestResult] = createSignal<ISmartRankingTestResult>();
  const [error, setError] = createSignal("");
  const [keyVisible, setKeyVisible] = createSignal(false);
  const [activeProvider, setActiveProvider] = createSignal<RankingProvider>(
    defaultSmartRankingConfig.provider
  );
  const [savedProviders, setSavedProviders] = createSignal(
    normalizeSmartRankingProviders(undefined, defaultSmartRankingConfig)
  );
  let savedConfig = { ...defaultSmartRankingConfig };
  let dirty = false;
  let statusPending = false;
  let storageRefreshPending = false;
  let disposed = false;
  let settingsRevision = 0;
  let operationId = 0;
  let saving = Promise.resolve();
  let statusTimer: ReturnType<typeof setInterval> | undefined;
  let stopWatching = () => {};

  onMount(() => {
    props.onResetReady?.({
      prepare: prepareReset,
      reload: () => {
        if (!disposed) void loadSettings();
      },
    });
    stopWatching = subscribeRankingSettingsChanged(onStorageChanged);
    statusTimer = setInterval(() => void refreshStatus(), 3000);
    void loadSettings();
  });
  onCleanup(() => {
    disposed = true;
    if (statusTimer !== undefined) clearInterval(statusTimer);
    stopWatching();
  });

  return (
    <div class={rankingStyles.settings}>
      <div class={`${styles.settings__row} ${rankingStyles.toggleRow}`}>
        <label for="smartRankingEnabled" class={styles.settings__label}>
          <i class={styles.iconInLabel}>sort</i>
          Smart ranking
        </label>
        <MSwitch
          id="smartRankingEnabled"
          isOn={config().enabled}
          disabled={pending() || !loaded()}
          toggleOnClick
          onToggle={() => startAction("toggle")}
        />
      </div>
      <Show when={!props.compact}>
        <div
          class={rankingStyles.providers}
          role="group"
          aria-label="Provider to edit"
        >
          <For each={providerOptions}>
            {(provider) => (
              <button
                type="button"
                aria-pressed={config().provider === provider.id}
                class={rankingStyles.provider}
                classList={{
                  [rankingStyles.providerSelected]:
                    config().provider === provider.id,
                }}
                disabled={pending() || !loaded()}
                on:click={() => {
                  if (config().provider === provider.id) return;
                  setKeyVisible(false);
                  updateConfig({
                    provider: provider.id,
                    ...providers()[provider.id],
                  });
                }}
              >
                <span class={rankingStyles.providerRadio} aria-hidden="true" />
                <span class={rankingStyles.providerName}>{provider.name}</span>
                <Show
                  when={provider.id === activeProvider()}
                  fallback={
                    <Show when={savedProviders()[provider.id].apiKey}>
                      <span class={rankingStyles.badge}>Configured</span>
                    </Show>
                  }
                >
                  <span class={rankingStyles.activeBadge}>
                    {config().enabled ? "Active" : "Selected"}
                  </span>
                </Show>
              </button>
            )}
          </For>
        </div>
        <div class={rankingStyles.providerDetails}>
          <h3 class={rankingStyles.providerHeading}>
            {
              providerOptions.find(
                (provider) => provider.id === config().provider
              )?.name
            }
          </h3>
          <div class={rankingStyles.field}>
            <span class={rankingStyles.fieldLabel}>Model</span>
            <div class={rankingStyles.model}>
              {
                providerOptions.find(
                  (provider) => provider.id === config().provider
                )?.model
              }
            </div>
          </div>
          <div class={rankingStyles.field}>
            <label for="smartRankingEndpoint">System One endpoint</label>
            <input
              id="smartRankingEndpoint"
              type="url"
              value={config().endpoint}
              disabled={pending() || !loaded()}
              spellcheck={false}
              autocomplete="off"
              onInput={(event) =>
                updateConfig({ endpoint: event.currentTarget.value })
              }
            />
          </div>
          <div class={rankingStyles.field}>
            <label for="smartRankingApiKey">API Key</label>
            <div class={rankingStyles.keyField}>
              <input
                id="smartRankingApiKey"
                class={rankingStyles.keyInput}
                type={keyVisible() ? "text" : "password"}
                value={config().apiKey}
                disabled={pending() || !loaded()}
                autocomplete="off"
                spellcheck={false}
                onInput={(event) =>
                  updateConfig({ apiKey: event.currentTarget.value })
                }
              />
              <button
                type="button"
                class={rankingStyles.keyVisibility}
                aria-label={keyVisible() ? "Hide API key" : "Show API key"}
                aria-pressed={keyVisible()}
                disabled={pending() || !loaded()}
                on:click={() => setKeyVisible(!keyVisible())}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
                  <circle cx="12" cy="12" r="3" />
                  <Show when={keyVisible()}>
                    <path d="M4 4l16 16" />
                  </Show>
                </svg>
              </button>
            </div>
          </div>
          <div class={rankingStyles.actions}>
            <span class={rankingStyles.buttons}>
              <button
                type="button"
                class={rankingStyles.test}
                disabled={pending() || !loaded()}
                on:click={() => startAction("test")}
              >
                Test connection
              </button>
              <button
                type="button"
                class={rankingStyles.save}
                disabled={pending() || !loaded()}
                on:click={() => startAction("save")}
              >
                {config().provider === activeProvider()
                  ? "Save changes"
                  : "Save & use"}
              </button>
            </span>
            <span class={rankingStyles.status} role="status" aria-live="polite">
              {pending()
                ? pendingAction() === "test"
                  ? "Testing…"
                  : pendingAction() === "save"
                  ? "Saving…"
                  : pendingAction() === "toggle"
                  ? "Updating…"
                  : "Loading…"
                : testResult()
                ? `${testResult()!.ok ? "Test passed" : "Test failed"}: ${
                    testResult()!.message
                  }${
                    testResult()!.elapsedMs !== undefined
                      ? ` (${testResult()!.elapsedMs} ms)`
                      : ""
                  }`
                : status()}
            </span>
          </div>
        </div>
        <p class={rankingStyles.note}>
          Keys are stored separately on this device. When enabled, public tab
          titles, domains, local time and usage statistics are sent to the
          active provider. Screenshots and full URLs are not sent. Test uses
          sample data without saving.
        </p>
      </Show>
      <Show when={props.compact && !loaded() && !pending()}>
        <p class={rankingStyles.error} role="alert">
          Settings unavailable. Reopen this popup to retry.
        </p>
      </Show>
      <Show when={error()}>
        <p class={rankingStyles.error} role="alert">
          {error()}
        </p>
      </Show>
    </div>
  );

  function updateConfig(change: Partial<ISmartRankingConfig>) {
    dirty = true;
    settingsRevision++;
    const next = { ...config(), ...change };
    setConfig(next);
    setProviders((previous) => ({
      ...previous,
      [next.provider]: { endpoint: next.endpoint, apiKey: next.apiKey },
    }));
    setTestResult(undefined);
    setError("");
    setStatus("Unsaved changes");
  }

  function applySettings(settings: ISmartRankingSettings | undefined) {
    if (!settings?.config || !settings.status) {
      throw new Error(
        "No settings response. Reload the extension and try again."
      );
    }
    dirty = false;
    settingsRevision++;
    savedConfig = { ...settings.config };
    setActiveProvider(settings.config.provider);
    setSavedProviders(
      normalizeSmartRankingProviders(settings.providers, settings.config)
    );
    setConfig(settings.config);
    setProviders(
      normalizeSmartRankingProviders(settings.providers, settings.config)
    );
    setLoaded(true);
    setTestResult(undefined);
    applyStatus(settings.status);
  }

  function applyStatus(status: ISmartRankingSettings["status"]) {
    setStatus(status.message || status.state);
    setError(
      status.state === "error"
        ? status.message || "Smart ranking is unavailable."
        : ""
    );
  }

  async function refreshStatus() {
    if (storageRefreshPending && !pending() && !disposed) {
      onStorageChanged();
      return;
    }
    if (
      !props.active ||
      pending() ||
      dirty ||
      testResult() ||
      statusPending ||
      disposed
    )
      return;
    // A status-only response must not unlock an uninitialized default draft.
    if (!loaded()) {
      await loadSettings();
      return;
    }
    statusPending = true;
    const revision = settingsRevision;
    try {
      const settings: ISmartRankingSettings | undefined =
        await getSmartRankingSettings();
      if (
        !props.active ||
        pending() ||
        dirty ||
        testResult() ||
        disposed ||
        revision !== settingsRevision
      )
        return;
      if (!settings?.status) {
        throw new Error("No smart ranking status response.");
      }
      applyStatus(settings.status);
    } catch (reason) {
      if (
        props.active &&
        !pending() &&
        !dirty &&
        !testResult() &&
        !disposed &&
        revision === settingsRevision
      ) {
        setError(`Could not refresh smart ranking status: ${String(reason)}`);
      }
    } finally {
      statusPending = false;
    }
  }

  function onStorageChanged() {
    if (disposed) return;
    if (pending()) {
      storageRefreshPending = true;
      return;
    }
    storageRefreshPending = false;
    if (!dirty) {
      void loadSettings();
      return;
    }
    const operation = operationId;
    const revision = settingsRevision;
    void getSmartRankingSettings()
      .then((settings) => {
        if (!isCurrentOperation(operation, revision) || pending()) {
          storageRefreshPending = true;
          return;
        }
        if (!settings?.config) return;
        savedConfig = { ...settings.config };
        setActiveProvider(settings.config.provider);
        setSavedProviders(
          normalizeSmartRankingProviders(settings.providers, settings.config)
        );
        setConfig((draft) => ({ ...draft, enabled: settings.config.enabled }));
        applyStatus(settings.status);
        if (settings.status.state !== "error")
          setStatus(`${settings.status.message} Unsaved API changes.`);
      })
      .catch(() => {
        if (!disposed) storageRefreshPending = true;
      });
  }

  function settleOperation(operation: number) {
    if (disposed || operation !== operationId) return;
    setPending(false);
    if (storageRefreshPending) onStorageChanged();
  }

  async function prepareReset() {
    // Invalidate permission callbacks, loads and Test results before resetting.
    operationId++;
    settingsRevision++;
    dirty = false;
    setTestResult(undefined);
    setError("");
    setPendingAction("load");
    setLoaded(false);
    setPending(true);
    await saving;
  }

  async function loadSettings() {
    const operation = ++operationId;
    const revision = ++settingsRevision;
    setPendingAction("load");
    setPending(true);
    try {
      const settings = await getSmartRankingSettings();
      if (isCurrentOperation(operation, revision)) applySettings(settings);
    } catch (reason) {
      if (isCurrentOperation(operation, revision)) {
        setLoaded(false);
        setError(`Could not load smart ranking: ${String(reason)}`);
        setStatus("Settings unavailable");
      }
    } finally {
      settleOperation(operation);
    }
  }

  function startAction(action: SettingsAction) {
    if (pending() || !loaded()) return;
    const next =
      action === "toggle"
        ? { ...savedConfig, enabled: !config().enabled }
        : {
            ...config(),
            endpoint: config().endpoint.trim(),
            apiKey: config().apiKey.trim(),
          };
    if (action === "toggle")
      setConfig((draft) => ({ ...draft, enabled: next.enabled }));
    const profiles = normalizeSmartRankingProviders(savedProviders(), next);
    setError("");
    setTestResult(undefined);
    let permissionOrigin: string;
    if (action === "test" || next.enabled) {
      try {
        permissionOrigin = getRankingPermissionOrigin(next);
        if (!next.apiKey)
          throw new Error(
            action === "toggle"
              ? "Save an API Key before enabling smart ranking."
              : "Enter an API Key first."
          );
      } catch (reason) {
        reportActionError(action, String(reason));
        return;
      }
    }
    const operation = ++operationId;
    const revision = ++settingsRevision;
    setPendingAction(action);
    setPending(true);
    if (action !== "test" && !next.enabled) {
      runAction();
      return;
    }
    try {
      // Keep either permission request inside its native button click.
      requestRankingPermission(
        permissionOrigin!,
        (granted, permissionError) => {
          if (!isCurrentOperation(operation, revision)) return;
          if (permissionError || !granted) {
            reportActionError(
              action,
              permissionError?.message || "Provider access was not granted."
            );
            settleOperation(operation);
            return;
          }
          runAction();
        }
      );
    } catch (reason) {
      if (isCurrentOperation(operation, revision)) {
        reportActionError(
          action,
          `Could not request provider access: ${String(reason)}`
        );
        settleOperation(operation);
      }
    }

    function runAction() {
      const completion = performAction(
        action,
        next,
        profiles,
        operation,
        revision
      );
      if (action !== "test") saving = completion;
    }
  }

  async function performAction(
    action: SettingsAction,
    next: ISmartRankingConfig,
    profiles: ISmartRankingSettings["providers"],
    operation: number,
    revision: number
  ) {
    try {
      if (action === "test") {
        const result: ISmartRankingTestResult = await testSmartRankingConfig(
          next
        );
        if (!isCurrentOperation(operation, revision)) return;
        if (!result || typeof result.ok !== "boolean") {
          throw new Error(
            "No connection test response. Reload the extension and try again."
          );
        }
        setTestResult(result);
      } else {
        const settings =
          action === "toggle"
            ? await setSmartRankingEnabled(next.enabled)
            : await setSmartRankingConfig(next, profiles);
        if (!isCurrentOperation(operation, revision)) return;
        if (!settings?.config || !settings.status) {
          throw new Error(
            "No settings response. Reload the extension and try again."
          );
        }
        if (action === "toggle") {
          // Only the enabled state changes; API drafts and per-provider edits stay intact.
          savedConfig = { ...settings.config };
          setActiveProvider(settings.config.provider);
          setSavedProviders(
            normalizeSmartRankingProviders(settings.providers, settings.config)
          );
          setConfig((draft) => ({
            ...draft,
            enabled: settings.config.enabled,
          }));
          applyStatus(settings.status);
          if (dirty && settings.status.state !== "error")
            setStatus(`${settings.status.message} Unsaved API changes.`);
        } else if (settings.status.state === "error") {
          // A later step can fail after the configuration was already saved.
          savedConfig = { ...settings.config };
          setActiveProvider(settings.config.provider);
          setSavedProviders(
            normalizeSmartRankingProviders(settings.providers, settings.config)
          );
          setConfig((draft) => ({
            ...draft,
            enabled: settings.config.enabled,
          }));
          applyStatus(settings.status);
        } else {
          const other = next.provider === "jev" ? "bailian" : "jev";
          const otherDraft = providers()[other];
          applySettings(settings);
          const savedOther = settings.providers[other];
          if (
            otherDraft.endpoint !== savedOther.endpoint ||
            otherDraft.apiKey !== savedOther.apiKey
          ) {
            setProviders((current) => ({ ...current, [other]: otherDraft }));
            dirty = true;
            setStatus("Saved. Other provider has unsaved changes.");
          }
        }
      }
    } catch (reason) {
      if (isCurrentOperation(operation, revision)) {
        reportActionError(
          action,
          `Could not ${
            action === "test"
              ? "test connection"
              : action === "toggle"
              ? "update smart ranking"
              : "save smart ranking"
          }: ${String(reason)}`
        );
      }
    } finally {
      settleOperation(operation);
    }
  }

  function isCurrentOperation(operation: number, revision: number) {
    return (
      !disposed && operation === operationId && revision === settingsRevision
    );
  }

  function reportActionError(action: SettingsAction, message: string) {
    if (action === "toggle")
      setConfig((draft) => ({ ...draft, enabled: savedConfig.enabled }));
    if (action === "test") {
      setTestResult({ ok: false, message });
      setError("");
    } else {
      setError(message);
    }
  }
}
