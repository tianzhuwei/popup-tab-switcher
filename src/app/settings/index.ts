import { initializeRuntimeDebug } from "../../platform/logging/runtime-debug";
import { renderSettingsPage } from "../../ui/settings/settings";
import { Port } from "../../platform/chrome/constants";
import { refreshSettingsPreview, settingsClient } from "../../ui/api/settings";

document.addEventListener("DOMContentLoaded", () => {
  // The connection is necessary for tracking settings popup closing (https://stackoverflow.com/q/15798516/3167855)
  chrome.runtime.connect({ name: Port.POPUP_SCRIPT });
  refreshSettingsPreview();
  renderSettingsPage(settingsClient);
});

const disposeRuntimeDebug = initializeRuntimeDebug("settings");
window.addEventListener("pagehide", disposeRuntimeDebug, { once: true });
