import assert from "assert";
import { defaultSettings } from "../settings/config";
import { SettingsService } from "../settings/service";
import { TabService } from "../tabs/service";
import * as previews from "../previews/service";
import { openGesturePopup, popupDocumentRevisions } from "./service";
import { pageGestureSettings } from "./gesture-settings";
import type { PopupGesture } from "./contracts";

describe("Page gesture opening authorization", () => {
  let globals: (PropertyDescriptor | undefined)[];
  let originals: unknown[];
  let settings: typeof defaultSettings;
  let allowed: boolean;
  let focused: boolean;
  let messages: { type: string; gesture?: PopupGesture }[];
  let beforeProbeReply: () => void;
  const owner = {
    id: 9901,
    windowId: 9902,
    active: true,
    url: "https://example.com/next",
  } as chrome.tabs.Tab;
  const sender = {
    id: "extension",
    frameId: 0,
    documentId: "same-document",
    url: "https://example.com/before",
    tab: owner,
  } as chrome.runtime.MessageSender;

  beforeEach(() => {
    globals = ["chrome", "PRODUCTION"].map((key) =>
      Object.getOwnPropertyDescriptor(globalThis, key)
    );
    originals = [
      SettingsService.getSettings,
      TabService.getTabRegistry,
      previews.notifyPreviewPopupShown,
      previews.notifyPreviewPopupHidden,
    ];
    settings = { ...defaultSettings, isHoldGestureEnabled: true };
    allowed = focused = true;
    messages = [];
    beforeProbeReply = () => {};
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, value: true },
      chrome: {
        configurable: true,
        value: {
          runtime: { id: "extension" },
          permissions: { contains: async () => allowed },
          windows: { getLastFocused: async () => ({ focused }) },
          tabs: {
            query: async () => [owner],
            sendMessage: (
              _id: number,
              message: typeof messages[number],
              options: { documentId?: string },
              reply: (result: boolean) => void
            ) => {
              messages.push(message);
              assert.strictEqual(options.documentId, sender.documentId);
              if (message.type === "ProbePopup") beforeProbeReply();
              reply(true);
            },
          },
        },
      },
    });
    Object.assign(SettingsService, { getSettings: async () => settings });
    Object.assign(TabService, { getTabRegistry: async () => ({}) });
    Object.assign(previews, {
      notifyPreviewPopupShown: () => {},
      notifyPreviewPopupHidden: () => {},
    });
  });

  afterEach(() => {
    Object.assign(SettingsService, { getSettings: originals[0] });
    Object.assign(TabService, { getTabRegistry: originals[1] });
    Object.assign(previews, {
      notifyPreviewPopupShown: originals[2],
      notifyPreviewPopupHidden: originals[3],
    });
    popupDocumentRevisions.delete(owner.id!);
    ["chrome", "PRODUCTION"].forEach((key, index) => {
      const descriptor = globals[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  });

  function open(gesture: PopupGesture, from = sender) {
    return openGesturePopup(
      { x: 20, y: 30 },
      "00000000-0000-4000-8000-000000000001",
      from,
      gesture
    );
  }

  it("opens hold independently of pinch and preserves the source/document through delivery", async () => {
    assert.strictEqual(await open("hold"), true);
    assert.deepStrictEqual(
      messages.map((message) => message.type),
      ["ProbePopup", "ShowPopupFromGesture"]
    );
    assert.strictEqual(messages[1].gesture, "hold");
    assert.strictEqual(await open("pinch"), false);
    settings.isHoldGestureEnabled = false;
    settings.isPinchGestureEnabled = true;
    assert.strictEqual(await open("hold"), false);
    assert.strictEqual(await open("pinch"), true);
    assert.strictEqual(messages[messages.length - 1].gesture, "pinch");
  });

  it("rejects missing access, unknown gesture and untrusted frame before opening", async () => {
    allowed = false;
    assert.strictEqual(await open("hold"), false);
    allowed = true;
    assert.strictEqual(await open("unknown" as PopupGesture), false);
    assert.strictEqual(await open("hold", { ...sender, frameId: 1 }), false);
    assert.strictEqual(await open("hold", { ...sender, id: "other" }), false);
    assert.deepStrictEqual(messages, []);
  });

  it("rechecks the chosen setting and browser focus after asynchronous preparation", async () => {
    beforeProbeReply = () => {
      settings.isHoldGestureEnabled = false;
    };
    assert.strictEqual(await open("hold"), false);
    assert(
      !messages.some((message) => message.type === "ShowPopupFromGesture")
    );
    settings.isHoldGestureEnabled = true;
    beforeProbeReply = () => {
      focused = false;
    };
    assert.strictEqual(await open("hold"), false);
    assert(
      !messages.some((message) => message.type === "ShowPopupFromGesture")
    );
  });

  it("sends only normalized gesture settings to webpage listeners", () => {
    assert.deepStrictEqual(
      pageGestureSettings({ ...settings, holdGestureDelay: Infinity }),
      {
        isPinchGestureEnabled: false,
        isHoldGestureEnabled: true,
        holdGestureDelay: 650,
      }
    );
    assert.strictEqual(
      pageGestureSettings({ holdGestureDelay: 1 }).holdGestureDelay,
      400
    );
    assert.strictEqual(
      pageGestureSettings({ holdGestureDelay: 2000 }).holdGestureDelay,
      1200
    );
    assert.strictEqual(pageGestureSettings().isHoldGestureEnabled, false);
  });
});
