import { createSignal } from "solid-js";

const [settingsResetRevision, setSettingsResetRevision] = createSignal(0);
export { settingsResetRevision };

export interface ISettingsResetTarget {
  prepare: () => Promise<void>;
  reload: () => void;
}

/** Finish an already-dispatched save before resetting its backend settings. */
export async function resetSettings(
  restoreDefaults: () => Promise<void>,
  target?: ISettingsResetTarget
): Promise<void> {
  setSettingsResetRevision((revision) => revision + 1);
  try {
    await target?.prepare();
    await restoreDefaults();
  } finally {
    // A failed reset may still have changed part of the persisted settings.
    target?.reload();
  }
}
