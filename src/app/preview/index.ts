import { initializeRuntimeDebug } from "../../platform/logging/runtime-debug";
import { mountPreviewPage } from "../../ui/preview/preview";

const dispose = mountPreviewPage();
window.addEventListener("pagehide", dispose, { once: true });

const disposeRuntimeDebug = initializeRuntimeDebug("preview");
window.addEventListener("pagehide", disposeRuntimeDebug, { once: true });
