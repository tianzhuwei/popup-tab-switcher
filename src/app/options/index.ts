import { initializeRuntimeDebug } from "../../platform/logging/runtime-debug";
import { renderSettingsPage } from "../../ui/settings/settings";
import { settingsClient } from "../../ui/api/settings";

document.addEventListener("DOMContentLoaded", () => {
  // A full settings tab never activates a different tab to show a preview.
  void renderSettingsPage({ ...settingsClient, preview: undefined }, true);
});

const disposeRuntimeDebug = initializeRuntimeDebug("options");
window.addEventListener("pagehide", disposeRuntimeDebug, { once: true });
