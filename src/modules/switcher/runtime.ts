import uuid from "../../platform/uuid";

let pending: Promise<string> | undefined;

/** Survives worker sleep, but changes when the extension is reloaded. */
export function getPopupRuntimeEpoch(): Promise<string> {
  if (!pending) {
    pending = chrome.storage.session
      .get("popupRuntimeEpoch")
      .then(async (saved) => {
        if (
          typeof saved.popupRuntimeEpoch === "string" &&
          saved.popupRuntimeEpoch
        )
          return saved.popupRuntimeEpoch;
        const epoch = uuid();
        await chrome.storage.session.set({ popupRuntimeEpoch: epoch });
        return epoch;
      })
      .catch((error) => {
        pending = undefined;
        throw error;
      });
  }
  return pending;
}
