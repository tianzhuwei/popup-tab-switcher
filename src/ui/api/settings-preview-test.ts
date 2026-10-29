import assert from "assert";
import { createSettingsPreviewClient } from "./settings-preview";
import { closePopup, SwitcherMessage } from "../../modules/switcher/contracts";
import { Port } from "../../platform/chrome/constants";

describe("Quick settings preview connection", () => {
  interface IConnection {
    messages: unknown[];
    messageListeners: ((message: unknown) => void)[];
    disconnectListeners: (() => void)[];
    disconnects: number;
    failPost: boolean;
    postMessage(message: unknown): void;
    disconnect(): void;
  }
  let originalChrome: PropertyDescriptor | undefined;
  let connections: IConnection[];
  let connectOptions: unknown[];
  let closes: { tabId: number; message: unknown; options: unknown }[];
  let client: ReturnType<typeof createSettingsPreviewClient>;

  beforeEach(() => {
    originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    connections = [];
    connectOptions = [];
    closes = [];
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: {
          connect(options: unknown) {
            connectOptions.push(options);
            const connection: IConnection = {
              messages: [],
              messageListeners: [],
              disconnectListeners: [],
              disconnects: 0,
              failPost: false,
              postMessage(message) {
                if (this.failPost) throw new Error("Port disconnected");
                this.messages.push(message);
              },
              disconnect() {
                this.disconnects++;
                this.disconnectListeners.forEach((listener) => listener());
              },
            };
            connections.push(connection);
            return {
              postMessage: connection.postMessage.bind(connection),
              disconnect: connection.disconnect.bind(connection),
              onMessage: {
                addListener: (listener: (message: unknown) => void) =>
                  connection.messageListeners.push(listener),
              },
              onDisconnect: {
                addListener: (listener: () => void) =>
                  connection.disconnectListeners.push(listener),
              },
            };
          },
        },
        tabs: {
          sendMessage(
            tabId: number,
            message: unknown,
            options: unknown,
            callback: (value: unknown) => void
          ) {
            closes.push({ tabId, message, options });
            callback(undefined);
          },
        },
      },
    });
    client = createSettingsPreviewClient();
  });

  afterEach(() => {
    client.dispose();
    if (originalChrome)
      Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  function ready(connection: IConnection, tabId: number, previewId: string) {
    connection.messageListeners.forEach((listener) =>
      listener({ type: "SettingsPreviewReady", tabId, previewId })
    );
  }

  it("reuses one connection for repeated settings refreshes", () => {
    client.refresh();
    client.refresh();
    assert.deepStrictEqual(connectOptions, [{ name: Port.POPUP_SCRIPT }]);
    assert.deepStrictEqual(connections[0].messages, [
      { type: SwitcherMessage.DEMO_SETTINGS },
      { type: SwitcherMessage.DEMO_SETTINGS },
    ]);
    assert.deepStrictEqual(closes, []);
  });

  it("closes only the acknowledged tab and preview token on disposal", () => {
    client.refresh();
    ready(connections[0], 71, "preview-original");
    client.dispose();
    client.dispose();
    client.refresh();
    assert.deepStrictEqual(closes, [
      {
        tabId: 71,
        message: closePopup("preview-original"),
        options: { frameId: 0 },
      },
    ]);
    assert.strictEqual(connections[0].disconnects, 1);
    assert.strictEqual(connections.length, 1);
    assert.strictEqual(connections[0].messages.length, 1);
  });

  it("disconnects without an untargeted close if no preview was acknowledged", () => {
    client.refresh();
    client.dispose();
    assert.deepStrictEqual(closes, []);
    assert.strictEqual(connections[0].disconnects, 1);
  });

  it("releases a disconnected preview and reconnects on the next explicit refresh", () => {
    client.refresh();
    const first = connections[0];
    ready(first, 71, "preview-first");
    first.disconnectListeners.forEach((listener) => listener());
    assert.strictEqual(closes.length, 1);
    assert.strictEqual(first.disconnects, 1);
    client.refresh();
    assert.strictEqual(connections.length, 2);
    ready(connections[1], 72, "preview-second");
    client.dispose();
    assert.deepStrictEqual(
      closes.map(({ tabId }) => tabId),
      [71, 72]
    );
  });

  it("ignores stale messages and disconnect callbacks from a replaced port", () => {
    client.refresh();
    const first = connections[0];
    ready(first, 71, "preview-first");
    first.disconnectListeners.forEach((listener) => listener());
    client.refresh();
    ready(connections[1], 72, "preview-current");
    ready(first, 73, "preview-stale");
    first.disconnectListeners.forEach((listener) => listener());
    assert.strictEqual(closes.length, 1);
    assert.strictEqual(connections[1].disconnects, 0);
    client.dispose();
    assert.deepStrictEqual(
      closes.map(({ message }) => message),
      [closePopup("preview-first"), closePopup("preview-current")]
    );
  });

  it("safely releases the owned preview when posting to its port throws", () => {
    client.refresh();
    ready(connections[0], 71, "preview-first");
    connections[0].failPost = true;
    assert.doesNotThrow(() => client.refresh());
    assert.strictEqual(connections[0].disconnects, 1);
    assert.deepStrictEqual(
      closes.map(({ message }) => message),
      [closePopup("preview-first")]
    );
    client.refresh();
    assert.strictEqual(connections.length, 2);
  });
});
