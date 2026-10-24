import { createSignal, JSX } from "solid-js";
import { For, Show } from "solid-js/web";
import { getMinimumTabHeight } from "../../modules/settings/config";
import type {
  ISettings,
  PopupPosition,
} from "../../modules/settings/contracts";
import { openDiagnostics, openShortcutSettings } from "../api/settings";
import { MBanner } from "../components/m-banner/m-banner";
import { MNumberInput } from "../components/m-text-field/m-number-input";
import {
  HoldGestureControl,
  PinchGestureControl,
  SettingsToggle,
  TabPreviewControl,
  ThemeControl,
} from "./settings-controls";
import { resetSettings, ISettingsResetTarget } from "./settings-reset";
import type { ISettingsStoreObject } from "./settings-store";
import { SmartRankingSettings } from "./smart-ranking-settings";
import { BrowsingOverview } from "./browsing-overview";
import styles from "./settings.module.scss";

export type SettingsSection =
  | "overview"
  | "preferences"
  | "smart-ranking"
  | "data";

interface IProps {
  section: SettingsSection;
  store: ISettingsStoreObject;
  setKeyboardShortcutsEnabled: (enabled: boolean) => void;
  setShortcutsBannerVisible: (visible: boolean) => void;
  setSettingsOptions: (options: Partial<ISettings>) => Promise<void>;
  restoreDefaultSettings: () => Promise<void>;
}

const positionOptions: { value: PopupPosition; label: string; icon: string }[] =
  [
    { value: "center", label: "Center", icon: "filter_center_focus" },
    { value: "mouse", label: "Near mouse", icon: "mouse" },
  ];

function Section(props: {
  icon: string;
  title: string;
  children: JSX.Element;
  wide?: boolean;
}) {
  return (
    <section
      class={styles.section}
      classList={{ [styles.section_wide]: props.wide }}
    >
      <div class={styles.section__header}>
        <i class={styles.iconInLabel} aria-hidden="true">
          {props.icon}
        </i>
        <h2 class={styles.section__title}>{props.title}</h2>
      </div>
      <div class={styles.section__body}>{props.children}</div>
    </section>
  );
}

function Row(props: { children: JSX.Element; choice?: boolean }) {
  return (
    <div
      class={styles.settings__row}
      classList={{ [styles.choiceRow]: props.choice }}
    >
      {props.children}
    </div>
  );
}

export function SettingsForm(props: IProps) {
  const [resetPending, setResetPending] = createSignal(false);
  const [actionError, setActionError] = createSignal("");
  let rankingResetTarget: ISettingsResetTarget | undefined;

  return (
    <div class={styles.form}>
      <Show when={props.section === "overview"}>
        <BrowsingOverview />
      </Show>
      {/* Keep every section mounted so navigation preserves unsaved API drafts. */}
      <div hidden={props.section !== "preferences"}>
        <Show
          when={
            !props.store.isKeyboardShortcutsEnabled &&
            props.store.isShortcutsBannerVisible
          }
        >
          <MBanner
            icon="report_problem"
            message="Keyboard shortcuts are not configured. You can set them in Chrome settings."
            actionMessage="Set up shortcuts"
            onAction={() => {
              props.setShortcutsBannerVisible(false);
              runAction(openShortcutSettings);
            }}
            onDismiss={() => {
              props.setShortcutsBannerVisible(false);
              props.setKeyboardShortcutsEnabled(true);
            }}
          />
        </Show>
        <div class={styles.preferencesGrid}>
          <section
            class={styles.section}
            classList={{ [styles.section_wide]: true }}
            aria-label="Theme"
          >
            <div class={styles.section__body}>
              <ThemeControl {...props} />
            </div>
          </section>
          <Section icon="straighten" title="Appearance">
            <SettingsToggle
              {...props}
              setting="isVisualEffectsEnabled"
              icon="blur_on"
              label="Visual effects"
              title="Frosted glass and short animations. Uses more graphics resources while open."
            />
            <Row choice>
              <span class={styles.settings__label}>
                <i class={styles.iconInLabel} aria-hidden="true">
                  open_with
                </i>
                Popup position
              </span>
              <div
                class={styles.segmented}
                role="group"
                aria-label="Popup position"
              >
                <For each={positionOptions}>
                  {(option) => (
                    <button
                      type="button"
                      class={styles.segmented__option}
                      classList={{
                        [styles.segmented__option_active]:
                          props.store.settings.popupPosition === option.value,
                      }}
                      aria-pressed={
                        props.store.settings.popupPosition === option.value
                      }
                      onClick={() =>
                        runAction(() =>
                          props.setSettingsOptions({
                            popupPosition: option.value,
                          })
                        )
                      }
                    >
                      <i class={styles.segmented__icon} aria-hidden="true">
                        {option.icon}
                      </i>
                      {option.label}
                    </button>
                  )}
                </For>
              </div>
            </Row>
            <NumberSetting
              {...props}
              setting="fontSize"
              label="Font size"
              icon="format_size"
              suffix="px"
              min={8}
            />
            <NumberSetting
              {...props}
              setting="iconSize"
              label="Icon size"
              icon="crop_original"
              suffix="px"
              min={8}
            />
            <NumberSetting
              {...props}
              setting="opacity"
              label="Opacity"
              icon="opacity"
              suffix="%"
              min={0}
              max={100}
            />
          </Section>
          <Section icon="tune" title="Behavior">
            <SettingsToggle
              {...props}
              setting="isSwitchingToPreviouslyUsedTab"
              icon="low_priority"
              label="Switch to a previously used tab"
            />
            <SettingsToggle
              {...props}
              setting="isStayingOpen"
              icon="flip_to_front"
              label="Stay open"
            />
            <PinchGestureControl {...props} />
            <HoldGestureControl {...props} />
            <SettingsToggle
              {...props}
              setting="isHoverSelectingTab"
              icon="mouse"
              label="Hover selects tab"
            />
            <SettingsToggle
              {...props}
              setting="isShowingTabsFromAllWindows"
              icon="select_all"
              label="Show tabs from all windows"
            />
          </Section>
          <Section icon="view_quilt" title="Layout">
            <NumberSetting
              {...props}
              setting="popupWidth"
              label="Popup width"
              icon="border_horizontal"
              suffix="px"
              min={200}
            />
            <NumberSetting
              {...props}
              setting="tabHeight"
              label="Tab height"
              icon="format_line_spacing"
              suffix="px"
              min={getMinimumTabHeight(props.store.settings)}
              max={Math.max(10000, getMinimumTabHeight(props.store.settings))}
            />
            <NumberSetting
              {...props}
              setting="numberOfTabsToShow"
              label="Max number of tabs"
              icon="format_list_numbered"
              integer={true}
            />
          </Section>
          <Section icon="image" title="Previews">
            <TabPreviewControl {...props} />
            <Show when={props.store.settings.isTabPreviewEnabled}>
              <SettingsToggle
                {...props}
                setting="isTabPreviewAutoEnabled"
                icon="image"
                label="Auto previews"
                title="Automatically preview the selected tab. Turn off to preview only when hovering the website icon; screenshots remain cached."
              />
            </Show>
          </Section>
          <Section icon="timer" title="Text scrolling" wide>
            <div class={styles.pairedControls}>
              <NumberSetting
                {...props}
                setting="textScrollDelay"
                label="Text scroll delay"
                icon="timer"
                suffix="ms"
              />
              <NumberSetting
                {...props}
                setting="textScrollSpeed"
                label="Text scroll speed"
                icon="text_rotation_none"
                suffix="%"
                scale={100}
              />
            </div>
          </Section>
        </div>
      </div>
      <div hidden={props.section !== "smart-ranking"}>
        <Section icon="sort" title="Smart ranking">
          <SmartRankingSettings
            active={props.section === "smart-ranking"}
            onResetReady={(target) => (rankingResetTarget = target)}
          />
        </Section>
      </div>
      <div hidden={props.section !== "data"}>
        <Section icon="bug_report" title="Data & diagnostics">
          <button
            type="button"
            class={styles.resetRow}
            title="Open the local decision timeline, learning controls and exports"
            onClick={() => runAction(openDiagnostics)}
          >
            <i class={styles.iconInLabel} aria-hidden="true">
              bug_report
            </i>
            <span class={styles.resetRow__text}>Open diagnostics</span>
            <i class={styles.iconInLabel} aria-hidden="true">
              open_in_new
            </i>
          </button>
        </Section>
        <Section icon="keyboard" title="Keyboard shortcuts">
          <button
            type="button"
            class={styles.resetRow}
            onClick={() => runAction(openShortcutSettings)}
          >
            <i class={styles.iconInLabel} aria-hidden="true">
              keyboard
            </i>
            <span class={styles.resetRow__text}>Configure in Chrome</span>
            <i class={styles.iconInLabel} aria-hidden="true">
              open_in_new
            </i>
          </button>
        </Section>
        <Section icon="restore" title="Reset settings">
          <p>
            Restores preferences and clears saved Smart ranking API settings.
          </p>
          <button
            type="button"
            class={styles.resetRow}
            title="Restore every setting to its default value"
            disabled={resetPending()}
            onClick={() => void restoreDefaults()}
          >
            <i class={styles.iconInLabel} aria-hidden="true">
              restore
            </i>
            <span class={styles.resetRow__text}>
              {resetPending() ? "Resetting…" : "Reset all to defaults"}
            </span>
          </button>
        </Section>
      </div>
      <Show when={actionError()}>
        <div class={styles.settings__row} role="alert">
          {actionError()}
        </div>
      </Show>
    </div>
  );

  function runAction(action: () => Promise<unknown>) {
    setActionError("");
    void action().catch((error) =>
      setActionError(`Could not complete this action: ${String(error)}`)
    );
  }

  async function restoreDefaults() {
    if (resetPending()) return;
    setResetPending(true);
    setActionError("");
    try {
      await resetSettings(props.restoreDefaultSettings, rankingResetTarget);
    } catch (error) {
      setActionError(`Could not reset settings: ${String(error)}`);
    } finally {
      setResetPending(false);
    }
  }
}

type NumberSettingKey = {
  [K in keyof ISettings]: ISettings[K] extends number ? K : never;
}[keyof ISettings];

function NumberSetting(
  props: Pick<IProps, "store" | "setSettingsOptions"> & {
    setting: NumberSettingKey;
    label: string;
    icon: string;
    suffix?: string;
    min?: number;
    max?: number;
    integer?: boolean;
    scale?: number;
  }
) {
  const [error, setError] = createSignal("");
  return (
    <>
      <Row>
        <label for={props.setting} class={styles.settings__label}>
          <i class={styles.iconInLabel} aria-hidden="true">
            {props.icon}
          </i>
          {props.label}
        </label>
        <MNumberInput
          id={props.setting}
          suffix={props.suffix}
          min={props.min}
          max={props.max}
          integer={props.integer}
          value={
            props.scale
              ? Math.round(props.store.settings[props.setting] * props.scale)
              : props.store.settings[props.setting]
          }
          onInput={(value) => {
            setError("");
            void props
              .setSettingsOptions({
                [props.setting]: value / (props.scale ?? 1),
              })
              .catch((error) => {
                setError(
                  `Could not save ${props.label.toLowerCase()}: ${String(
                    error
                  )}`
                );
              });
          }}
        />
      </Row>
      <Show when={error()}>
        <div class={styles.settings__row} role="alert">
          {error()}
        </div>
      </Show>
    </>
  );
}
