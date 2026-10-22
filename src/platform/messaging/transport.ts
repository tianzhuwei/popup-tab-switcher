export function hasOwnProperty<X extends {}, Y extends PropertyKey>(
  obj: X,
  prop: Y
): obj is X & Record<Y, unknown> {
  return Object.prototype.hasOwnProperty.call(obj, prop);
}

export function sendMessageAndGetResponse<Response>(
  message: unknown,
  timeoutMs?: number
): Promise<Response> {
  return requestMessage<Response>(
    (callback) => chrome.runtime.sendMessage(message, callback),
    timeoutMs
  );
}

export function sendTabMessageAndGetResponse<Response>(
  tabId: number,
  message: unknown,
  options: chrome.tabs.MessageSendOptions & { documentId?: string } = {},
  timeoutMs?: number
): Promise<Response> {
  return requestMessage<Response>(
    (callback) => chrome.tabs.sendMessage(tabId, message, options, callback),
    timeoutMs
  );
}

function requestMessage<Response>(
  send: (callback: (response: unknown) => void) => void,
  timeoutMs?: number
): Promise<Response> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return false;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      return true;
    };
    if (timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        if (finish()) reject(new Error("Extension message timed out."));
      }, timeoutMs);
    }
    try {
      send((response) => {
        // Consume lastError even if a response arrives after our deadline.
        const error = chrome.runtime.lastError;
        if (!finish()) return;
        if (error) {
          reject(new Error(error.message || "Extension message failed."));
        } else if (
          typeof response === "object" &&
          response !== null &&
          hasOwnProperty(response, "__popupTabSwitcherError") &&
          typeof response.__popupTabSwitcherError === "string"
        ) {
          reject(new Error(response.__popupTabSwitcherError));
        } else {
          resolve(response as Response);
        }
      });
    } catch (error) {
      if (finish()) reject(error);
    }
  });
}

export function sendMessage<Response = void>(
  message: unknown
): Promise<Response> {
  return chrome.runtime.sendMessage(message);
}
