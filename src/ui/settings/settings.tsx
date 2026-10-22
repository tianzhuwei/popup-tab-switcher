import { render } from "solid-js/web";
import { createEffect, onCleanup, onMount } from "solid-js";
import styles from "./settings.module.scss";
import { createSettingsStore, ISettingsStore } from "./settings-store";
import { SettingsForm } from "./settings-form";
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
}

function Settings(props: ISettingsProps) {
  const {
    store,
    setKeyboardShortcutsEnabled,
    setShortcutsBannerVisible,
    setSettingsOptions,
    restoreDefaultSettings,
  } = props.settingsStore;
  const isDark = createThemeMode(() => store.settings.themeMode);
  let settingsElement: HTMLDivElement;

  onMount(() => {
    onCleanup(observeSettingsPageHeight(settingsElement));
  });

  // Toggle a class on <html> so the body background (and other root-level
  // theme variables) follow the active theme.
  // Also set body background directly — inline <style> and CSS modules may
  // both lose to the cascade; direct element.style always wins.
  createEffect(() => {
    const dark = isDark();
    applyTheme(document.documentElement, dark, { dark: "theme-dark" });
    document.body.style.backgroundColor = "var(--settings-background-color)";
  });

  return (
    <div
      ref={settingsElement!}
      class={`${styles.settings} mdc-typography`}
      classList={getThemeClasses(isDark(), { dark: styles.settings_dark })}
    >
      <SettingsForm
        store={store}
        setKeyboardShortcutsEnabled={setKeyboardShortcutsEnabled}
        setShortcutsBannerVisible={setShortcutsBannerVisible}
        setSettingsOptions={setSettingsOptions}
        restoreDefaultSettings={restoreDefaultSettings}
      />
    </div>
  );
}

export async function renderSettingsPage(settingsService: ISettingsClient) {
  const [initialSettings, areShortcutsEnabled, shortcutsBannerSeen] =
    await Promise.all([
      settingsService.getSettingsObject(),
      areShortcutsSet(),
      getShortcutsBannerSeen(),
    ]);
  const isShortcutsBannerVisible = !areShortcutsEnabled && !shortcutsBannerSeen;
  if (isShortcutsBannerVisible) {
    markShortcutsBannerSeen();
  }
  const settingsStore = createSettingsStore({
    settingsService,
    initialSettings,
    areShortcutsEnabled,
    isShortcutsBannerVisible,
  });
  render(() => <Settings settingsStore={settingsStore} />, document.body);
}
