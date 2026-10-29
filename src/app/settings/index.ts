import { initializeRuntimeDebug } from "../../platform/logging/runtime-debug";
import { renderSettingsPage } from "../../ui/settings/settings";
import { settingsClient } from "../../ui/api/settings";
import { createSettingsPreviewClient } from "../../ui/api/settings-preview";

document.addEventListener("DOMContentLoaded", () => {
  const preview = createSettingsPreviewClient();
  window.addEventListener("pagehide", preview.dispose, { once: true });
  preview.refresh();
  renderSettingsPage({ ...settingsClient, preview: preview.refresh });
});

const disposeRuntimeDebug = initializeRuntimeDebug("settings");
window.addEventListener("pagehide", disposeRuntimeDebug, { once: true });
