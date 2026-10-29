import { log } from "../logging/logger";
import { recordRuntimeError } from "../logging/runtime-debug";
import { hasOwnProperty } from "./transport";

type MessageSender = chrome.runtime.MessageSender;

export type IHandlers<
  Messages,
  Responses extends { [Key in keyof Messages]: unknown }
> = {
  [Key in keyof Messages]: (
    message: Messages[Key],
    sender: MessageSender
  ) => Responses[Key] extends void ? void : Promise<Responses[Key]>;
};

interface IDispatchOptions {
  messageTypes?: readonly string[];
  quietTypes?: readonly string[];
}

function isTypedObject(object: unknown): object is { type: string } {
  return (
    typeof object === "object" &&
    object !== null &&
    hasOwnProperty(object, "type") &&
    typeof object.type === "string"
  );
}

export function handleMessage<
  Messages,
  Responses extends { [Key in keyof Messages]: unknown }
>(
  handlers: Partial<IHandlers<Messages, Responses>>,
  options: IDispatchOptions = {}
) {
  const messageTypes = new Set(options.messageTypes || Object.keys(handlers));
  const quietTypes = new Set(options.quietTypes);
  return (
    message: unknown,
    sender: MessageSender,
    sendResponse: (response?: unknown) => void
  ) => {
    if (!isTypedObject(message)) {
      console.error(
        "Message must have the 'type' property of string value.",
        message
      );
      return;
    }
    if (!messageTypes.has(message.type)) {
      console.error("There is no message of such type in registry.", message);
      return;
    }
    const handler = handlers[message.type as keyof Messages] as
      | ((message: unknown, sender: MessageSender) => unknown)
      | undefined;
    if (!handler) {
      console.error(
        `There is no handler for the message.type = ${message.type}`,
        message
      );
      return;
    }
    if (!quietTypes.has(message.type)) {
      log(`[Message received]`, message);
    }
    const respond = (response: unknown) => {
      try {
        sendResponse(response);
      } catch {
        // The requesting page may have navigated or closed while awaiting us.
      }
    };
    const respondWithError = (error: unknown) => {
      log("[Message handler failed]", message.type, error);
      // Preserve safe provenance at the throwing side before transport wraps the error.
      // Never inspect message payloads containing settings or credentials.
      if (!message.type.startsWith("RuntimeDebug")) {
        const identity = message as {
          traceId?: string;
          requestId?: string;
          popupId?: string;
        };
        recordRuntimeError("handler_failed", error, {
          traceId: identity.traceId || identity.requestId,
          popupId: identity.popupId,
          tabId: sender.tab?.id,
          documentId: sender.documentId,
        });
      }
      respond({
        __popupTabSwitcherError:
          error instanceof Error ? error.message : String(error),
      });
    };
    try {
      const response = handler(message, sender);
      if (response !== undefined) {
        Promise.resolve(response).then(respond, respondWithError);
        return true; // indicates that response will be sent asynchronously
      }
    } catch (error) {
      respondWithError(error);
    }
  };
}
