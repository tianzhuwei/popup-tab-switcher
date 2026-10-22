import { probePopup } from "./contracts";
import { sendTabMessageAndGetResponse } from "../../platform/messaging/transport";

export interface IPopupMessageTarget extends chrome.tabs.MessageSendOptions {
  documentId?: string;
}

const POPUP_PROBE_TIMEOUT = 1000;

/** Missing and busy documents must stay distinct when recovering popup state. */
export async function probePopupHost(
  tabId: number,
  target: IPopupMessageTarget = { frameId: 0 }
): Promise<boolean | undefined> {
  try {
    return (
      (await sendTabMessageAndGetResponse<boolean>(
        tabId,
        probePopup(),
        target,
        POPUP_PROBE_TIMEOUT
      )) === true
    );
  } catch (error) {
    if (
      error instanceof Error &&
      /Receiving end does not exist|message port closed before a response|message channel closed before a response/i.test(
        error.message
      )
    )
      return false;
    return undefined;
  }
}
