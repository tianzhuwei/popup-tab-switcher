import type { IHandlers } from "../../platform/messaging/dispatcher";
import { PreviewsMessage as Message } from "./contracts";
import type { IPreviewsMessages, IPreviewsResponses } from "./contracts";
import { readTabPreview } from "./service";

export const previewHandlers: Partial<
  IHandlers<IPreviewsMessages, IPreviewsResponses>
> = {
  [Message.GetTabPreview]: async ({ token, tabId }, sender) => {
    if (
      sender.url !== chrome.runtime.getURL("preview/index.html") ||
      sender.frameId === 0 ||
      sender.tab?.id === undefined ||
      typeof token !== "string" ||
      !Number.isInteger(tabId)
    )
      return;
    return readTabPreview(token, tabId, sender.tab.id);
  },
};
