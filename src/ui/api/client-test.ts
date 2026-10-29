import assert from "assert";
import * as switcher from "./switcher";
import * as tabs from "./tabs";
import * as ranking from "./ranking";
import * as previews from "./previews";
import * as settings from "./settings";
import * as statistics from "./statistics";
import { defaultSmartRankingConfig } from "../../modules/ranking/config";

type MessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  respond: (response: unknown) => void
) => unknown;
type StorageListener = (
  changes: { [key: string]: chrome.storage.StorageChange },
  areaName: string
) => void;

describe("Feature API compatibility", () => {
  let descriptors: (PropertyDescriptor | undefined)[];
  let sent: unknown[];
  let messageListeners: Set<MessageListener>;
  let storageListeners: Set<StorageListener>;
  let response: unknown;
  let runtime: { lastError?: { message?: string } };
  let requestPermission: (
    permissions: chrome.permissions.Permissions,
    callback: (granted: boolean) => void
  ) => void;

  beforeEach(() => {
    descriptors = ["chrome", "PRODUCTION"].map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    sent = [];
    messageListeners = new Set();
    storageListeners = new Set();
    runtime = {};
    response = undefined;
    requestPermission = (_permissions, callback) => callback(true);
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, value: true },
      chrome: {
        configurable: true,
        value: {
          runtime: {
            get lastError() {
              return runtime.lastError;
            },
            sendMessage(message: unknown, callback?: (value: unknown) => void) {
              sent.push(message);
              callback?.(response);
              return Promise.resolve(response);
            },
            onMessage: {
              addListener: (listener: MessageListener) =>
                messageListeners.add(listener),
              removeListener: (listener: MessageListener) =>
                messageListeners.delete(listener),
            },
          },
          storage: {
            onChanged: {
              addListener: (listener: StorageListener) =>
                storageListeners.add(listener),
              removeListener: (listener: StorageListener) =>
                storageListeners.delete(listener),
            },
          },
          permissions: {
            request: (
              permissions: chrome.permissions.Permissions,
              callback: (granted: boolean) => void
            ) => requestPermission(permissions, callback),
          },
        },
      },
    });
  });

  afterEach(() => {
    ["chrome", "PRODUCTION"].forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  it("opens only supported options routes in an extension tab", async () => {
    const opened: unknown[] = [];
    Object.assign(chrome.runtime, {
      getURL: (path: string) => `chrome-extension://test/${path}`,
    });
    Object.assign(chrome, {
      tabs: {
        create: (options: unknown) => {
          opened.push(options);
          return Promise.resolve({});
        },
      },
    });
    await settings.openOptionsPage();
    await settings.openOptionsPage("smart-ranking");
    await settings.openOptionsPage("data");
    await settings.openOptionsPage("overview");
    await settings.openOptionsPage("../other" as settings.OptionsSection);
    assert.deepStrictEqual(
      opened,
      ["preferences", "smart-ranking", "data", "overview", "preferences"].map(
        (section) => ({
          active: true,
          url: `chrome-extension://test/options/index.html#${section}`,
        })
      )
    );
  });

  it("subscribes only to local settings and removes its listener", () => {
    let calls = 0;
    const dispose = settings.settingsClient.subscribe!(() => calls++);
    const changed = [...storageListeners][0];
    changed({ settings: {} }, "session");
    changed({ smartRankingConfig: {} }, "local");
    changed({ settings: {} }, "local");
    assert.strictEqual(calls, 1);
    dispose();
    assert.strictEqual(storageListeners.size, 0);
  });

  it("requests read-only statistics and maps known failures without raw data", async () => {
    const request = { days: 7 as const, timeZone: "Asia/Singapore" };
    const data = { sites: [], totals: {} };
    response = { ok: true, value: data };
    assert.strictEqual(await statistics.getBrowsingStatistics(request), data);
    assert.deepStrictEqual(sent, [{ type: "GetBrowsingStatistics", request }]);
    for (const [code, message] of [
      ["denied", /Open browsing overview/],
      ["invalid_request", /supported time range/],
      ["stale", /Learning data changed/],
      ["unavailable", /unavailable/],
    ] as const) {
      response = { ok: false, code };
      await assert.rejects(statistics.getBrowsingStatistics(request), message);
    }
    response = undefined;
    await assert.rejects(
      statistics.getBrowsingStatistics(request),
      /unavailable/
    );
    runtime.lastError = { message: "private failure detail" };
    await assert.rejects(
      statistics.getBrowsingStatistics(request),
      /Browsing statistics are unavailable/
    );
  });

  it("preserves popup, prediction-update and preview request identities", async () => {
    await switcher.getPopupModel("opening-1");
    await ranking.getSmartRankingUpdate("opening-1");
    await previews.getTabPreview("preview-token", 12);
    assert.deepStrictEqual(sent, [
      { type: "GET_MODEL", popupId: "opening-1" },
      { type: "GetSmartRankingUpdate", popupId: "opening-1" },
      { type: "GetTabPreview", token: "preview-token", tabId: 12 },
    ]);
  });

  it("keeps the gesture source and request identity on the popup API", async () => {
    response = true;
    assert.strictEqual(
      await switcher.openPopupFromGesture({ x: 20, y: 30 }, "request", "hold"),
      true
    );
    response = {
      isPinchGestureEnabled: true,
      isHoldGestureEnabled: false,
      holdGestureDelay: 650,
    };
    assert.strictEqual(await switcher.getPageGestureSettings(), response);
    assert.deepStrictEqual(sent, [
      {
        type: "OpenPopupFromGesture",
        point: { x: 20, y: 30 },
        requestId: "request",
        gesture: "hold",
      },
      { type: "GetPageGestureSettings" },
    ]);
  });

  it("sends tab actions and lifecycle notifications immediately", () => {
    const tab = { id: 12, windowId: 2 } as chrome.tabs.Tab;
    tabs.switchTab(tab);
    tabs.togglePinTab(12);
    tabs.closeTab(12);
    tabs.createTab();
    switcher.notifyContentScriptStarted();
    previews.closeTabPreview();
    assert.deepStrictEqual(sent, [
      { type: "SWITCH_TAB", selectedTab: tab },
      { type: "TogglePinTab", tabId: 12 },
      { type: "CloseTab", tabId: 12 },
      { type: "CreateTab" },
      { type: "ContentScriptStarted" },
      { type: "CloseTabPreview" },
    ]);
  });

  it("passes provider drafts and grouping results through without extra requests", async () => {
    const config = { ...defaultSmartRankingConfig, apiKey: "test-value" };
    response = { ok: true, message: "Connected" };
    assert.strictEqual(await ranking.testSmartRankingConfig(config), response);
    response = { canUndo: true };
    assert.strictEqual(await tabs.getWebsiteGroupingState(), response);
    assert.deepStrictEqual(sent, [
      { type: "TestSmartRankingConfig", config },
      { type: "GetWebsiteGroupingState" },
    ]);
  });

  it("sends the immediate ranking switch separately without an API draft", async () => {
    response = { config: { enabled: false } };
    assert.strictEqual(await ranking.setSmartRankingEnabled(false), response);
    assert.deepStrictEqual(sent, [
      { type: "SetSmartRankingEnabled", enabled: false },
    ]);
  });

  it("requests all permissions in the native call stack and forwards lastError", () => {
    let inClick = true;
    const permissions: chrome.permissions.Permissions[] = [];
    const error = { message: "Access denied" };
    requestPermission = (value, callback) => {
      assert.strictEqual(inClick, true);
      permissions.push(value);
      runtime.lastError = error;
      callback(false);
      runtime.lastError = undefined;
    };
    let callbacks = 0;
    const onPermission = (granted: boolean, reason?: { message?: string }) => {
      assert.strictEqual(inClick, true);
      assert.strictEqual(granted, false);
      assert.strictEqual(reason, error);
      callbacks += 1;
    };
    previews.requestTabPreviewPermission(onPermission);
    switcher.requestPinchPermission(onPermission);
    ranking.requestRankingPermission("https://api.typesafe.ai/*", onPermission);
    inClick = false;
    assert.strictEqual(callbacks, 3);
    assert.deepStrictEqual(permissions, [
      { origins: ["<all_urls>"] },
      { origins: ["http://*/*", "https://*/*"] },
      { origins: ["https://api.typesafe.ai/*"] },
    ]);
  });

  it("owns and releases command/settings subscriptions without removing others", async () => {
    const other: MessageListener = () => {};
    messageListeners.add(other);
    let increment = 0;
    let receivedTrace: string | undefined;
    let opened = true;
    const disposeCommands = switcher.subscribePopupCommands({
      probe: async () => true,
      demo: () => {},
      close: () => {},
      select: async (value, traceId) => {
        increment = value;
        receivedTrace = traceId;
        return opened;
      },
      showGesture: async () => false,
    });
    const command = [...messageListeners].find(
      (listener) => listener !== other
    )!;
    const select = () =>
      new Promise((resolve) =>
        command(
          { type: "SELECT_TAB", increment: 2, traceId: "debug-trace" },
          {},
          resolve
        )
      );
    assert.strictEqual(await select(), true);
    assert.strictEqual(increment, 2);
    assert.strictEqual(receivedTrace, "debug-trace");
    // The dedicated debug listener owns state broadcasts; popup dispatch stays quiet.
    assert.strictEqual(
      command({ type: "RuntimeDebugStateChanged", enabled: true }, {}, () => {
        throw new Error("Unexpected popup reply");
      }),
      undefined
    );
    opened = false;
    assert.strictEqual(await select(), false);
    let changes = 0;
    const disposeSettings = ranking.subscribeRankingSettingsChanged(
      () => changes++
    );
    const changed = [...storageListeners][0];
    changed({ unrelated: {} }, "local");
    changed({ smartRankingConfig: {} }, "session");
    changed({ smartRankingConfig: {} }, "local");
    assert.strictEqual(changes, 1);
    disposeCommands();
    disposeSettings();
    assert.deepStrictEqual([...messageListeners], [other]);
    assert.strictEqual(storageListeners.size, 0);
  });
});
