import { render, For, Show } from "solid-js/web";
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import styles from "./settings.module.scss";
import { createSettingsStore, ISettingsStore } from "./settings-store";
import { SettingsForm, SettingsSection } from "./settings-form";
import { QuickSettings } from "./quick-settings";
import {
  areShortcutsSet,
  getShortcutsBannerSeen,
  markShortcutsBannerSeen,
} from "../api/settings";
import type { ISettingsClient } from "../../modules/settings/contracts";
import { createThemeMode } from "../theme/use-theme-mode";
import { applyTheme, getThemeClasses } from "../theme/apply-theme";
import { observeSettingsPageHeight } from "./page-host";

interface ISettingsProps {
  settingsStore: ISettingsStore;
  fullPage: boolean;
}

const sections: {
  id: SettingsSection;
  title: string;
  icon: string;
  description: string;
}[] = [
  {
    id: "overview",
    title: "Browsing overview",
    icon: "bar_chart",
    description: "See your browsing patterns, with data kept on this device.",
  },
  {
    id: "preferences",
    title: "Preferences",
    icon: "tune",
    description: "Make the switcher feel right for you.",
  },
  {
    id: "smart-ranking",
    title: "Smart ranking",
    icon: "sort",
    description: "Configure predictions and your model provider.",
  },
  {
    id: "data",
    title: "Data & diagnostics",
    icon: "storage",
    description: "Manage local data, troubleshooting and defaults.",
  },
];

function Settings(props: ISettingsProps) {
  const {
    store,
    setKeyboardShortcutsEnabled,
    setShortcutsBannerVisible,
    setSettingsOptions,
    restoreDefaultSettings,
  } = props.settingsStore;
  const isDark = createThemeMode(() => store.settings.themeMode);
  const currentSection = (): SettingsSection =>
    sections.find(({ id }) => `#${id}` === location.hash)?.id ?? "preferences";
  const [section, setSection] = createSignal(currentSection());
  const heading = () => sections.find(({ id }) => id === section())!;
  let settingsElement: HTMLDivElement;

  onMount(() => {
    if (!props.fullPage) onCleanup(observeSettingsPageHeight(settingsElement));
    const onHashChange = () => setSection(currentSection());
    window.addEventListener("hashchange", onHashChange);
    onCleanup(() => window.removeEventListener("hashchange", onHashChange));
  });
  onCleanup(() => props.settingsStore.dispose());
  createEffect(() => {
    applyTheme(document.documentElement, isDark(), { dark: "theme-dark" });
    document.documentElement.classList.toggle("theme-light", !isDark());
    document.title = props.fullPage
      ? `TabPop — ${heading().title}`
      : "TabPop — Quick settings";
  });

  return (
    <div
      ref={settingsElement!}
      class={styles.settings}
      classList={{
        ...getThemeClasses(isDark(), { dark: styles.settings_dark }),
        [styles.page]: props.fullPage,
        [styles.popup]: !props.fullPage,
      }}
    >
      <Show
        when={props.fullPage}
        fallback={
          <>
            <header class={styles.quickHeader}>
              <i class={styles.brandIcon} aria-hidden="true">
                tab
              </i>
              <div>
                <strong>TabPop</strong>
                <p>Quick settings</p>
              </div>
            </header>
            <QuickSettings
              store={store}
              setSettingsOptions={setSettingsOptions}
            />
            <Show when={store.error}>
              <p class={styles.error} role="alert">
                {store.error}
              </p>
            </Show>
          </>
        }
      >
        <a
          href="#preferences"
          class={styles.skipLink}
          onClick={(event) => {
            event.preventDefault();
            document.getElementById("settings-content")?.focus();
          }}
        >
          Skip to settings
        </a>
        <aside class={styles.sidebar}>
          <div class={styles.brand}>
            <i class={styles.brandIcon} aria-hidden="true">
              tab
            </i>
            <strong>TabPop</strong>
          </div>
          <nav aria-label="Settings sections">
            <For each={sections}>
              {(item) => (
                <a
                  href={`#${item.id}`}
                  classList={{ [styles.navActive]: section() === item.id }}
                  aria-current={section() === item.id ? "page" : undefined}
                >
                  <i class={styles.iconInLabel} aria-hidden="true">
                    {item.icon}
                  </i>
                  {item.title}
                </a>
              )}
            </For>
          </nav>
          <p class={styles.localNote}>
            <i class={styles.iconInLabel} aria-hidden="true">
              storage
            </i>
            Local to this browser
          </p>
        </aside>
        <main class={styles.content} id="settings-content" tabindex="-1">
          <header class={styles.pageHeader}>
            <div>
              <h1>{heading().title}</h1>
              <p>{heading().description}</p>
            </div>
            <span class={styles.saveStatus} role="status" aria-live="polite">
              {store.isSaving
                ? "Saving…"
                : store.error
                ? "Could not save"
                : section() === "smart-ranking"
                ? "Use Save for API changes"
                : section() === "overview"
                ? "Local data only"
                : "Changes save automatically"}
            </span>
          </header>
          <Show when={store.error}>
            <p class={styles.error} role="alert">
              {store.error}
            </p>
          </Show>
          <SettingsForm
            section={section()}
            store={store}
            setKeyboardShortcutsEnabled={setKeyboardShortcutsEnabled}
            setShortcutsBannerVisible={setShortcutsBannerVisible}
            setSettingsOptions={setSettingsOptions}
            restoreDefaultSettings={restoreDefaultSettings}
          />
        </main>
      </Show>
    </div>
  );
}

export async function renderSettingsPage(
  settingsService: ISettingsClient,
  fullPage = false
) {
  try {
    const [initialSettings, areShortcutsEnabled, shortcutsBannerSeen] =
      await Promise.all([
        settingsService.getSettingsObject(),
        areShortcutsSet().catch(() => undefined),
        getShortcutsBannerSeen().catch(() => undefined),
      ]);
    const isShortcutsBannerVisible =
      areShortcutsEnabled === false && shortcutsBannerSeen === false;
    if (fullPage && isShortcutsBannerVisible)
      void markShortcutsBannerSeen().catch(() => {});
    const settingsStore = createSettingsStore({
      settingsService,
      initialSettings,
      areShortcutsEnabled,
      isShortcutsBannerVisible,
    });
    render(
      () => <Settings settingsStore={settingsStore} fullPage={fullPage} />,
      document.body
    );
  } catch {
    render(
      () => (
        <div class={styles.loadError} role="alert">
          <h1>Settings unavailable</h1>
          <p>Settings could not be loaded. Reload this page to try again.</p>
          <button type="button" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      ),
      document.body
    );
  }
}
