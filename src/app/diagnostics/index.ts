import { initializeRuntimeDebug } from "../../platform/logging/runtime-debug";
import { renderDiagnosticsPage } from "../../ui/diagnostics/diagnostics";

document.addEventListener("DOMContentLoaded", renderDiagnosticsPage);

const disposeRuntimeDebug = initializeRuntimeDebug("diagnostics");
window.addEventListener("pagehide", disposeRuntimeDebug, { once: true });
