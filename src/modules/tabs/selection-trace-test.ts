import assert from "assert";
import type { ISelectionTrace } from "../activity/trace-contracts";
import { switchTab, TabsMessage } from "./contracts";

describe("Selection trace integration", () => {
  const names = ["chrome", "PRODUCTION"] as const;
  let originals: (PropertyDescriptor | undefined)[];
  let recorder: typeof import("../activity/decision-recorder");
  let originalArm: typeof recorder.armDecisionSelection;
  let originalComplete: typeof recorder.completeDecisionSelection;
  let handle: typeof import("./handlers").tabHandlers;
  let calls: string[];
  let execute: boolean;
  let failUpdate: boolean;
  let results: { success: boolean; alreadyCurrent: boolean }[];
  const tab = { id: 12, windowId: 2 } as chrome.tabs.Tab;
  const sender = {
    id: "extension-test",
    frameId: 0,
    documentId: "document-test",
    tab: { id: 10, active: true },
  } as chrome.runtime.MessageSender;
  const trace = { actionId: "action-test", targetTabId: 12 } as ISelectionTrace;

  beforeEach(() => {
    originals = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    calls = [];
    results = [];
    execute = true;
    failUpdate = false;
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, value: true },
      chrome: {
        configurable: true,
        value: {
          tabs: {
            update: async () => {
              calls.push("activate");
              if (failUpdate) throw new Error("synthetic failure");
              return tab;
            },
          },
          windows: {
            getLastFocused: async () => ({ focused: true }),
            update: async () => calls.push("focus"),
          },
        },
      },
    });
    recorder = require("../activity/decision-recorder");
    originalArm = recorder.armDecisionSelection;
    originalComplete = recorder.completeDecisionSelection;
    const arm: typeof originalArm = () => {
      calls.push("arm");
      return { actionId: "action-test", execute };
    };
    const complete: typeof originalComplete = (_id, result) => {
      calls.push("complete");
      results.push(result);
    };
    Object.assign(recorder, {
      armDecisionSelection: arm,
      completeDecisionSelection: complete,
    });
    handle = require("./handlers").tabHandlers;
  });

  afterEach(() => {
    Object.assign(recorder, {
      armDecisionSelection: originalArm,
      completeDecisionSelection: originalComplete,
    });
    names.forEach((name, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  it("arms before the Chrome action and reports API success without claiming activation", async () => {
    await handle[TabsMessage.SWITCH_TAB]!(switchTab(tab, trace), sender);
    assert.deepStrictEqual(calls, ["arm", "activate", "focus", "complete"]);
    assert.deepStrictEqual(results, [{ success: true, alreadyCurrent: false }]);
    calls.length = 0;
    execute = false;
    await handle[TabsMessage.SWITCH_TAB]!(switchTab(tab, trace), sender);
    assert.deepStrictEqual(calls, ["arm"]);
  });

  it("keeps an untraced action immediate and reports activation failure to telemetry", async () => {
    await handle[TabsMessage.SWITCH_TAB]!(switchTab(tab), sender);
    assert.deepStrictEqual(calls, ["activate", "focus"]);
    calls.length = 0;
    failUpdate = true;
    const originalError = console.error;
    console.error = () => {};
    try {
      await handle[TabsMessage.SWITCH_TAB]!(switchTab(tab, trace), sender);
    } finally {
      console.error = originalError;
    }
    assert.deepStrictEqual(calls, ["arm", "activate", "complete"]);
    assert.deepStrictEqual(results, [
      { success: false, alreadyCurrent: false },
    ]);
  });
});
