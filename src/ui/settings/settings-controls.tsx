import { createEffect, createSignal, onCleanup } from "solid-js";
import { For, Show } from "solid-js/web";
import type { ISettings, ThemeMode } from "../../modules/settings/contracts";
import { requestTabPreviewPermission } from "../api/previews";
import { requestPinchPermission } from "../api/switcher";
import { MSwitch } from "../components/m-switch";
import type { ISettingsStoreObject } from "./settings-store";
import { settingsResetRevision } from "./settings-reset";
import styles from "./settings.module.scss";

export interface ISettingsControlProps {
  store: ISettingsStoreObject;
  setSettingsOptions: (options: Partial<ISettings>) => Promise<void>;
}

type ToggleSetting = {
  [K in keyof ISettings]: ISettings[K] extends boolean ? K : never;
}[keyof ISettings];

const themeOptions: { value: ThemeMode; label: string; icon: string }[] = [
  { value: "auto", label: "Auto", icon: "brightness_auto" },
  { value: "light", label: "Light", icon: "wb_sunny" },
  { value: "dark", label: "Dark", icon: "nights_stay" },
];

export function ThemeControl(props: ISettingsControlProps) {
  const [error, setError] = createSignal("");
  return (
    <>
      <div
        class={styles.settings__row}
        classList={{ [styles.choiceRow]: true }}
      >
        <span class={styles.settings__label}>
          <i class={styles.iconInLabel} aria-hidden="true">
            brightness_6
          </i>
          Theme
        </span>
        <div class={styles.segmented} role="group" aria-label="Theme">
          <For each={themeOptions}>
            {(option) => (
              <button
                type="button"
                class={styles.segmented__option}
                classList={{
                  [styles.segmented__option_active]:
                    props.store.settings.themeMode === option.value,
                }}
                aria-pressed={props.store.settings.themeMode === option.value}
                onClick={() => {
                  setError("");
                  void props
                    .setSettingsOptions({ themeMode: option.value })
                    .catch((error) => {
                      setError(`Could not save theme: ${String(error)}`);
                    });
                }}
              >
                <i class={styles.segmented__icon} aria-hidden="true">
                  {option.icon}
                </i>
                {option.label}
              </button>
            )}
          </For>
        </div>
      </div>
      <ControlError message={error()} />
    </>
  );
}

export function SettingsToggle(
  props: ISettingsControlProps & {
    setting: ToggleSetting;
    label: string;
    icon: string;
    title?: string;
  }
) {
  const [pending, setPending] = createSignal<boolean>();
  const [error, setError] = createSignal("");
  return (
    <>
      <div class={styles.settings__row}>
        <label
          for={props.setting}
          class={styles.settings__label}
          title={props.title}
        >
          <i class={styles.iconInLabel} aria-hidden="true">
            {props.icon}
          </i>
          {props.label}
        </label>
        <MSwitch
          id={props.setting}
          isOn={pending() ?? props.store.settings[props.setting]}
          disabled={pending() !== undefined}
          onToggle={() => {
            if (pending() !== undefined) return;
            const enabled = !props.store.settings[props.setting];
            setPending(enabled);
            setError("");
            void props
              .setSettingsOptions({ [props.setting]: enabled })
              .catch((error) => {
                setError(
                  `Could not save ${props.label.toLowerCase()}: ${String(
                    error
                  )}`
                );
              })
              .finally(() => {
                setPending(undefined);
                restoreSwitch(
                  props.setting,
                  props.store.settings[props.setting]
                );
              });
          }}
        />
      </div>
      <ControlError message={error()} />
    </>
  );
}

export function TabPreviewControl(props: ISettingsControlProps) {
  return (
    <PermissionToggle
      {...props}
      setting="isTabPreviewEnabled"
      label="Tab previews"
      icon="image"
      title="Cache tab screenshots for automatic or hover previews. Requires website access."
      requestPermission={requestTabPreviewPermission}
    />
  );
}

export function PinchGestureControl(props: ISettingsControlProps) {
  return (
    <PermissionToggle
      {...props}
      setting="isPinchGestureEnabled"
      label="Pinch to open"
      icon="touch_app"
      title="Pinch inward to open tabs when the page is not magnified. Requires website access. Editors and embedded content keep their own gestures."
      requestPermission={requestPinchPermission}
    />
  );
}

export function HoldGestureControl(props: ISettingsControlProps) {
  return (
    <>
      <PermissionToggle
        {...props}
        setting="isHoldGestureEnabled"
        label="Hold to open"
        icon="mouse"
        title="Press and hold a normal trackpad or mouse click to open tabs. Moving, selecting text, scrolling and interactive controls cancel the hold. Requires website access."
        requestPermission={requestPinchPermission}
      />
      <Show when={props.store.settings.isHoldGestureEnabled}>
        <HoldDurationControl {...props} />
      </Show>
    </>
  );
}

function HoldDurationControl(props: ISettingsControlProps) {
  const [draft, setDraft] = createSignal(props.store.settings.holdGestureDelay);
  const [editing, setEditing] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal("");
  createEffect(() => {
    const saved = props.store.settings.holdGestureDelay;
    if (!editing() && !pending()) setDraft(saved);
  });
  return (
    <>
      <div class={styles.settings__row}>
        <label for="holdGestureDelay" class={styles.settings__label}>
          <i class={styles.iconInLabel} aria-hidden="true">
            timer
          </i>
          Hold duration
        </label>
        <div class={styles.holdDuration}>
          <input
            id="holdGestureDelay"
            class={styles.holdDuration__slider}
            type="range"
            min="400"
            max="1200"
            step="50"
            value={draft()}
            aria-valuetext={`${draft()} milliseconds`}
            disabled={pending()}
            onInput={(event) => {
              setEditing(true);
              setDraft(event.currentTarget.valueAsNumber);
            }}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (pending() || !Number.isFinite(value)) return;
              setPending(true);
              setEditing(false);
              setError("");
              void props
                .setSettingsOptions({ holdGestureDelay: value })
                .catch((saveError) => {
                  setError(
                    `Could not save hold duration: ${String(saveError)}`
                  );
                })
                .finally(() => setPending(false));
            }}
            onBlur={() => setEditing(false)}
          />
          <output for="holdGestureDelay" class={styles.holdDuration__value}>
            {draft()} ms
          </output>
        </div>
      </div>
      <ControlError message={error()} />
    </>
  );
}

function PermissionToggle(
  props: ISettingsControlProps & {
    setting:
      | "isTabPreviewEnabled"
      | "isPinchGestureEnabled"
      | "isHoldGestureEnabled";
    label: string;
    icon: string;
    title: string;
    requestPermission: (
      callback: (granted: boolean, error?: { message?: string }) => void
    ) => void;
  }
) {
  const [pending, setPending] = createSignal<boolean>();
  const [error, setError] = createSignal("");
  let revision = 0;
  createEffect(() => {
    settingsResetRevision();
    revision++;
    setPending(undefined);
    setError("");
  });
  onCleanup(() => revision++);
  return (
    <>
      <div class={styles.settings__row}>
        <label
          for={props.setting}
          class={styles.settings__label}
          title={props.title}
        >
          <i class={styles.iconInLabel} aria-hidden="true">
            {props.icon}
          </i>
          {props.label}
        </label>
        <MSwitch
          id={props.setting}
          isOn={pending() ?? props.store.settings[props.setting]}
          onToggle={toggle}
          toggleOnClick={true}
          disabled={pending() !== undefined}
        />
      </div>
      <ControlError message={error()} />
    </>
  );

  function settle() {
    setPending(undefined);
    restoreSwitch(props.setting, props.store.settings[props.setting]);
  }

  function toggle() {
    if (pending() !== undefined) return;
    const current = revision;
    const enabled = !props.store.settings[props.setting];
    setError("");
    setPending(enabled);
    if (!enabled) {
      void save(false, current);
      return;
    }
    try {
      // Chrome requires this request in the original native click stack.
      props.requestPermission((granted, requestError) => {
        if (current !== revision) return;
        if (requestError || !granted) {
          setError(
            requestError?.message ||
              `Website access was not granted. ${props.label} remains off.`
          );
          settle();
          return;
        }
        void save(true, current);
      });
    } catch (requestError) {
      if (current !== revision) return;
      setError(String(requestError));
      settle();
    }
  }

  async function save(enabled: boolean, current: number) {
    try {
      await props.setSettingsOptions({ [props.setting]: enabled });
      if (current !== revision) return;
      if (props.store.settings[props.setting] !== enabled) {
        setError(
          `Could not update ${props.label.toLowerCase()}. Please try again.`
        );
      }
    } catch (saveError) {
      if (current === revision)
        setError(
          `Could not save ${props.label.toLowerCase()}: ${String(saveError)}`
        );
    } finally {
      if (current === revision) settle();
    }
  }
}

function ControlError(props: { message: string }) {
  return (
    <Show when={props.message}>
      <div class={styles.settings__row} role="alert">
        <span class={styles.settings__label}>{props.message}</span>
      </div>
    </Show>
  );
}

function restoreSwitch(id: string, enabled: boolean) {
  const control = document.getElementById(id);
  if (control instanceof HTMLInputElement) control.checked = enabled;
}
