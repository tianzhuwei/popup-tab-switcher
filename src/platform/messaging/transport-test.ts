import assert from "assert";
import { handleMessage } from "./dispatcher";
import { sendMessageAndGetResponse } from "./transport";
import {
  probePopup,
  SwitcherMessage,
  ISwitcherMessages,
  ISwitcherResponses,
} from "../../modules/switcher/contracts";

type ResponseCallback = (response: unknown) => void;

describe("Message transport compatibility", () => {
  let originalChrome: PropertyDescriptor | undefined;
  let originalProduction: PropertyDescriptor | undefined;
  let runtime: {
    lastError?: { message?: string };
    sendMessage: (message: unknown, callback?: ResponseCallback) => void;
  };

  beforeEach(() => {
    originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    originalProduction = Object.getOwnPropertyDescriptor(
      globalThis,
      "PRODUCTION"
    );
    runtime = { sendMessage: () => {} };
    Object.defineProperties(globalThis, {
      chrome: { configurable: true, value: { runtime } },
      PRODUCTION: { configurable: true, value: true },
    });
  });

  afterEach(() => {
    for (const [name, descriptor] of [
      ["chrome", originalChrome],
      ["PRODUCTION", originalProduction],
    ] as const) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  it("preserves callback responses and sends before returning", async () => {
    let sent = false;
    runtime.sendMessage = (message, callback) => {
      sent = true;
      assert.deepStrictEqual(message, probePopup());
      callback?.(true);
    };
    const response = sendMessageAndGetResponse<boolean>(probePopup());
    assert.strictEqual(sent, true);
    assert.strictEqual(await response, true);
  });

  it("propagates runtime errors and synchronous send failures", async () => {
    runtime.sendMessage = (_message, callback) => {
      runtime.lastError = { message: "Document unavailable" };
      callback?.(undefined);
    };
    await assert.rejects(
      sendMessageAndGetResponse(probePopup()),
      /Document unavailable/
    );
    runtime.sendMessage = () => {
      throw new Error("Extension context invalidated");
    };
    await assert.rejects(
      sendMessageAndGetResponse(probePopup()),
      /Extension context invalidated/
    );
  });

  it("rejects the existing handler-error envelope", async () => {
    runtime.sendMessage = (_message, callback) =>
      callback?.({ __popupTabSwitcherError: "Permission denied" });
    await assert.rejects(
      sendMessageAndGetResponse(probePopup()),
      /Permission denied/
    );
  });

  it("times out once and still consumes lastError from a late callback", async () => {
    let lateResponse!: ResponseCallback;
    let reads = 0;
    runtime.sendMessage = (_message, callback) => {
      lateResponse = callback!;
    };
    await assert.rejects(
      sendMessageAndGetResponse(probePopup(), 0),
      /timed out/
    );
    Object.defineProperty(runtime, "lastError", {
      get: () => {
        reads += 1;
        return { message: "Late port closure" };
      },
    });
    lateResponse(true);
    assert.strictEqual(reads, 1);
  });

  it("keeps the channel open for asynchronous handler responses", async () => {
    const listener = handleMessage<ISwitcherMessages, ISwitcherResponses>({
      [SwitcherMessage.ProbePopup]: async () => true,
    });
    const response = new Promise((resolve) => {
      assert.strictEqual(listener(probePopup(), {}, resolve), true);
    });
    assert.strictEqual(await response, true);
  });

  it("preserves the error envelope for synchronous and asynchronous failures", async () => {
    for (const handler of [
      () => {
        throw new Error("Handler failed");
      },
      () => Promise.reject(new Error("Handler failed")),
    ]) {
      const listener = handleMessage<ISwitcherMessages, ISwitcherResponses>({
        [SwitcherMessage.ProbePopup]: handler,
      });
      const response = await new Promise((resolve) =>
        listener(probePopup(), {}, resolve)
      );
      assert.deepStrictEqual(response, {
        __popupTabSwitcherError: "Handler failed",
      });
    }
  });
});
