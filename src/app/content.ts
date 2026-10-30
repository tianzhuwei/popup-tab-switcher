import "@webcomponents/custom-elements"; // polyfill for custom elements
import { initPopupTabSwitcher } from "../ui/switcher/host";
import { recordRuntimeError } from "../platform/logging/runtime-debug";

void initPopupTabSwitcher().catch((error) =>
  recordRuntimeError("handler_failed", error, { reason: "failed" })
);
