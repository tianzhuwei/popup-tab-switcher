import { mountPreviewPage } from "../../ui/preview/preview";

const dispose = mountPreviewPage();
window.addEventListener("pagehide", dispose, { once: true });
