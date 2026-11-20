import assert from "assert";
import {
  attachSettingsPreview,
  isSettingsPreviewActive,
} from "./settings-preview";
import { Port } from "../../platform/chrome/constants";
import { SettingsService } from "../settings/service";
import { defaultSettings } from "../settings/config";
import { TabService } from "../tabs/service";
import * as lifecycle from "../tabs/lifecycle";
import * as service from "./service";
import * as host from "./popup-host";
import * as previews from "../previews/service";
import * as ranking from "../ranking/service";
import * as rankingPolicy from "../ranking/policy";
import { switcherHandlers } from "./handlers";
import { SwitcherMessage } from "./contracts";
import type { ITab } from "../tabs/contracts";

function event<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>();
  return {
    addListener: (listener: (...args: T) => void) => listeners.add(listener),
    removeListener: (listener: (...args: T) => void) =>
      listeners.delete(listener),
    emit: (...args: T) =>
      [...listeners].forEach((listener) => listener(...args)),
  };
}
function makePort() {
  return {
    name: Port.POPUP_SCRIPT,
    sender: {
      id: "extension",
      url: "chrome-extension://extension/settings/index.html",
    },
    onMessage: event<[unknown]>(),
    onDisconnect: event<[]>(),
    outgoing: [] as { type: string; previewId: string; tabId: number }[],
    postMessage(message: { type: string; previewId: string; tabId: number }) {
      this.outgoing.push(message);
    },
  };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("Settings preview port ownership", () => {
  const first = {
    id: 8801,
    windowId: 8802,
    url: "https://example.test",
    active: true,
  } as ITab;
  let active: ITab;
  let queries: number;
  let messages: { tabId: number; type: string; previewId?: string }[];
  let ports: ReturnType<typeof makePort>[];
  let globals: (PropertyDescriptor | undefined)[];
  let restore: (() => void)[];
  let settings: () => Promise<typeof defaultSettings>;
  let zoom: () => Promise<number>;
  let demoReply: ((reply: (value?: unknown) => void) => void) | undefined;
  function replace(object: object, key: string, value: unknown) {
    const original = Reflect.get(object, key);
    restore.push(() => {
      Reflect.set(object, key, original);
    });
    Object.assign(object, { [key]: value });
  }
  function connect() {
    const port = makePort();
    ports.push(port);
    attachSettingsPreview(port as unknown as chrome.runtime.Port);
    return port;
  }
  const sender = (tab = first, documentId = "doc-first") => ({
    id: "extension",
    tab,
    frameId: 0,
    documentId,
  });
  beforeEach(() => {
    globals = ["chrome", "PRODUCTION"].map((key) =>
      Object.getOwnPropertyDescriptor(globalThis, key)
    );
    restore = [];
    ports = [];
    messages = [];
    queries = 0;
    active = first;
    demoReply = undefined;
    settings = async () => ({ ...defaultSettings, isTabPreviewEnabled: false });
    zoom = async () => 1;
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, value: true },
      chrome: {
        configurable: true,
        value: {
          runtime: {
            id: "extension",
            getURL: (path: string) => `chrome-extension://extension/${path}`,
          },
          tabs: {
            query: async () => {
              queries++;
              return [active];
            },
            getZoom: () => zoom(),
            sendMessage(
              tabId: number,
              message: { type: string; previewId?: string },
              _target: unknown,
              reply: (value?: unknown) => void
            ) {
              if (message.type === SwitcherMessage.DEMO_SETTINGS)
                assert(
                  ports.some((port) =>
                    port.outgoing.some(
                      (ready) => ready.previewId === message.previewId
                    )
                  )
                );
              messages.push({ tabId, ...message });
              if (message.type === SwitcherMessage.DEMO_SETTINGS && demoReply)
                demoReply(reply);
              else reply(true);
            },
          },
        },
      },
    });
    replace(SettingsService, "getSettings", () => settings());
    replace(TabService, "getTabRegistry", async () => ({
      setNumberOfTabsToShow() {},
      getPinnedTabIds: () => [],
    }));
    replace(
      service,
      "deliverPopupRequest",
      async (
        tab: ITab,
        send: (target: object, current: () => boolean) => Promise<boolean>
      ) => send({ frameId: 0 }, () => true)
    );
    replace(rankingPolicy, "createRankingInput", () => ({
      recentTabs: [],
      visibleTabs: [],
      pinnedTabIds: [],
      activeTabId: first.id,
    }));
    replace(host, "probePopupHost", async () => true);
    replace(previews, "notifyPreviewPopupShown", () => {});
    replace(previews, "notifyPreviewPopupHidden", () => {});
    replace(ranking, "getSmartRankingSnapshot", async () => ({
      tabs: [],
      tabProbabilities: {},
      pending: false,
    }));
  });
  afterEach(async () => {
    for (const port of ports) port.onDisconnect.emit();
    await tick();
    for (const undo of restore.reverse()) undo();
    service.popupSnapshots.delete(first.id);
    ["chrome", "PRODUCTION"].forEach((key, index) => {
      if (globals[index])
        Object.defineProperty(globalThis, key, globals[index]!);
      else Reflect.deleteProperty(globalThis, key);
    });
  });

  it("captures the original tab once and announces its token before demo delivery", async () => {
    const port = connect();
    active = { ...first, id: 8803 };
    port.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
    await tick();
    assert.strictEqual(queries, 1);
    assert.deepStrictEqual(
      port.outgoing.map(({ type, tabId }) => ({ type, tabId })),
      [{ type: "SettingsPreviewReady", tabId: first.id }]
    );
    assert.strictEqual(messages[0].tabId, first.id);
    assert.strictEqual(messages[0].previewId, port.outgoing[0].previewId);
    port.onDisconnect.emit();
    await tick();
    assert.strictEqual(messages[1].type, SwitcherMessage.CLOSE_POPUP);
    assert.strictEqual(messages[1].tabId, first.id);
  });

  it("does not activate another tab or deliver a preview on protected pages", async () => {
    let activations = 0;
    replace(lifecycle, "activateTab", async () => {
      activations++;
      return true;
    });
    replace(TabService, "getTabRegistry", async () => ({
      setNumberOfTabsToShow() {},
      findBackward: () => first,
    }));
    for (const url of [
      "chrome://extensions/",
      "brave://settings/",
      "https://chromewebstore.google.com/",
    ]) {
      active = { ...first, url };
      const port = connect();
      port.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
      await tick();
    }
    assert.strictEqual(activations, 0);
    assert.deepStrictEqual(messages, []);
  });

  it("rejects ports outside the own top-level toolbar settings popup", async () => {
    for (const change of [
      { id: "foreign" },
      { frameId: 1 },
      { tab: first },
      { url: "chrome-extension://extension/options/index.html" },
    ]) {
      const port = makePort();
      Object.assign(port.sender, change);
      attachSettingsPreview(port as unknown as chrome.runtime.Port);
      port.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
    }
    await tick();
    assert.strictEqual(queries, 0);
    assert.deepStrictEqual(messages, []);
  });

  it("cannot open after disconnect while settings initialization is pending", async () => {
    let finish: (value: typeof defaultSettings) => void = () => {};
    settings = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const port = connect();
    port.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
    await tick();
    port.onDisconnect.emit();
    finish(defaultSettings);
    await tick();
    assert.deepStrictEqual(messages, []);
  });

  it("closes only its original token when disconnected during in-flight delivery", async () => {
    let finish: (value?: unknown) => void = () => {};
    demoReply = (reply) => {
      finish = reply;
    };
    const old = connect();
    old.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
    await tick();
    const oldId = old.outgoing[0].previewId;
    const next = connect();
    await tick();
    old.onDisconnect.emit();
    finish(true);
    await tick();
    assert.strictEqual(messages[1].previewId, oldId);
    assert.notStrictEqual(messages[1].previewId, next.outgoing[0].previewId);
    assert.strictEqual(isSettingsPreviewActive(oldId, sender()), false);
    assert.strictEqual(
      isSettingsPreviewActive(next.outgoing[0].previewId, sender()),
      true
    );
  });

  it("refuses inactive or mismatched model owners and pins document identity", async () => {
    const port = connect();
    await tick();
    const id = port.outgoing[0].previewId;
    assert.strictEqual(
      isSettingsPreviewActive(id, sender({ ...first, id: 8803 })),
      false
    );
    assert.strictEqual(isSettingsPreviewActive(id, sender()), true);
    assert.strictEqual(
      isSettingsPreviewActive(id, sender(first, "different-document")),
      false
    );
    const handler = switcherHandlers[SwitcherMessage.GET_MODEL]!;
    assert.strictEqual(
      await handler(
        { type: SwitcherMessage.GET_MODEL, popupId: undefined, previewId: id },
        sender({ ...first, id: 8803 })
      ),
      undefined
    );
    port.onDisconnect.emit();
    assert.strictEqual(
      await handler(
        { type: SwitcherMessage.GET_MODEL, popupId: undefined, previewId: id },
        sender()
      ),
      undefined
    );
    assert.strictEqual(
      switcherHandlers[SwitcherMessage.DEMO_SETTINGS],
      undefined
    );
  });

  it("coalesces refresh bursts while one preview delivery is pending", async () => {
    let finish: (value?: unknown) => void = () => {};
    demoReply = (reply) => {
      finish = reply;
    };
    const port = connect();
    port.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
    await tick();
    for (let i = 0; i < 4; i++)
      port.onMessage.emit({ type: SwitcherMessage.DEMO_SETTINGS });
    assert.strictEqual(messages.length, 1);
    demoReply = undefined;
    finish(true);
    await tick();
    assert.strictEqual(messages.length, 2);
    assert.strictEqual(messages[0].previewId, messages[1].previewId);
    assert.strictEqual(queries, 1);
  });

  it("retains the normal model request without a settings preview token", async () => {
    const model = await switcherHandlers[SwitcherMessage.GET_MODEL]!(
      { type: SwitcherMessage.GET_MODEL, popupId: undefined },
      sender()
    );
    assert(model);
    assert.strictEqual(model.zoomFactor, 1);
    assert.deepStrictEqual(model.tabs, []);
  });

  it("returns the pin order captured with the tabs rather than a later registry state", async () => {
    let pins = [8803, first.id];
    const tabs = [{ ...first, id: 8803 }, first];
    replace(TabService, "getTabRegistry", async () => ({
      getPinnedTabIds: () => pins.slice(),
    }));
    replace(rankingPolicy, "createRankingInput", () => ({
      recentTabs: tabs.slice().reverse(),
      visibleTabs: tabs,
      pinnedTabIds: pins.slice(),
      activeTabId: first.id,
    }));
    replace(ranking, "getSmartRankingSnapshot", async () => ({
      tabs,
      tabProbabilities: {},
      pending: false,
    }));
    zoom = async () => {
      pins = pins.slice().reverse();
      return 1;
    };
    const model = await switcherHandlers[SwitcherMessage.GET_MODEL]!(
      { type: SwitcherMessage.GET_MODEL, popupId: undefined },
      sender()
    );
    assert(model);
    assert.deepStrictEqual(pins, [first.id, 8803]);
    assert.deepStrictEqual(model.pinnedTabIds, [8803, first.id]);
    assert.deepStrictEqual(
      model.tabs.map((tab) => tab.id),
      model.pinnedTabIds
    );
  });

  it("drops a model reply when disconnect occurs during its final asynchronous read", async () => {
    const port = connect();
    await tick();
    let finish: (value: number) => void = () => {};
    zoom = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const result = switcherHandlers[SwitcherMessage.GET_MODEL]!(
      {
        type: SwitcherMessage.GET_MODEL,
        popupId: undefined,
        previewId: port.outgoing[0].previewId,
      },
      sender()
    );
    await tick();
    port.onDisconnect.emit();
    finish(1);
    assert.strictEqual(await result, undefined);
  });
});
