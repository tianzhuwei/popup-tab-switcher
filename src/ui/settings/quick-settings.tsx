import { createSignal } from "solid-js";
import { Show } from "solid-js/web";
import { openOptionsPage } from "../api/settings";
import {
  SettingsToggle,
  TabPreviewControl,
  ThemeControl,
  ISettingsControlProps,
} from "./settings-controls";
import { SmartRankingSettings } from "./smart-ranking-settings";
import styles from "./settings.module.scss";

export function QuickSettings(props: ISettingsControlProps) {
  const [error, setError] = createSignal("");
  return (
    <div class={styles.form}>
      <div class={styles.quickTheme}>
        <i class={styles.iconInLabel} aria-hidden="true">
          brightness_6
        </i>
        Theme
      </div>
      <ThemeControl {...props} />
      <TabPreviewControl {...props} />
      <SettingsToggle
        {...props}
        setting="isHoverSelectingTab"
        label="Hover selects tab"
        icon="mouse"
      />
      <SettingsToggle
        {...props}
        setting="isVisualEffectsEnabled"
        label="Visual effects"
        icon="blur_on"
        title="Frosted glass and short animations. Uses more graphics resources while open."
      />
      <SmartRankingSettings active={true} compact />
      <button
        type="button"
        class={styles.resetRow}
        onClick={() => {
          setError("");
          void openOptionsPage("preferences").catch((error) =>
            setError(`Could not open settings: ${String(error)}`)
          );
        }}
      >
        <i class={styles.iconInLabel} aria-hidden="true">
          tune
        </i>
        <span class={styles.resetRow__text}>All settings</span>
        <i class={styles.iconInLabel} aria-hidden="true">
          open_in_new
        </i>
      </button>
      <Show when={error()}>
        <div class={styles.settings__row} role="alert">
          {error()}
        </div>
      </Show>
    </div>
  );
}
