import assert from "assert";
import { Command } from "../../platform/chrome/constants";
import { TabService } from "../tabs/service";
import type { ITab } from "../tabs/contracts";
import * as previews from "../previews/service";
import * as debug from "../../platform/logging/runtime-debug";
import * as runtime from "./runtime";
import { popupHost, probePopupHost } from "./popup-host";
import {
  deliverPopupRequest,
  handleCommand,
  popupDocumentRevisions,
  invalidatePopupOnUpdate,
} from "./service";

describe("Bounded popup delivery recovery", () => {
  const tab = {
    id: 99601,
    windowId: 99602,
    active: true,
    url: "https://example.test",
  } as ITab;
  let globals: (PropertyDescriptor | undefined)[];
  let originals: unknown[];
  let probes: (boolean | undefined | Error)[];
  let injections: number;
  let sends: number;
  let previousLookups: number;
  let selectionReply: unknown;
  let beforeInjection: () => void;
  let saved: Record<string, unknown>;
  let hostPresent: boolean;
  let presenceChecks: number;
  let presenceError: Error | undefined;
  let presenceDocumentId: string;
  let debugEvents: {
    event: string;
    fields: { reason?: string; traceId?: string };
  }[];

  beforeEach(() => {
    globals = [
      "chrome",
      "self",
      "PRODUCTION",
      "document",
      "__tabpopPopupHost",
    ].map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
    originals = [
      TabService.getTabRegistry,
      previews.notifyPreviewPopupShown,
      previews.notifyPreviewPopupHidden,
      debug.recordRuntimeDebug,
      debug.recordRuntimeError,
      runtime.getPopupRuntimeEpoch,
    ];
    probes = [];
    injections = sends = previousLookups = 0;
    selectionReply = true;
    beforeInjection = () => {};
    saved = {};
    hostPresent = true;
    presenceChecks = 0;
    presenceError = undefined;
    presenceDocumentId = "current-document";
    const hostElement = {};
    Object.defineProperty(globalThis, "__tabpopPopupHost", {
      configurable: true,
      writable: true,
      value: { epoch: "runtime", element: hostElement, state: "ready" },
    });
    Object.assign(runtime, { getPopupRuntimeEpoch: async () => "runtime" });
    debugEvents = [];
    Object.assign(debug, {
      recordRuntimeDebug: (
        event: string,
        fields: { reason?: string; traceId?: string }
      ) => debugEvents.push({ event, fields }),
      recordRuntimeError: (
        event: string,
        _error: unknown,
        fields: { reason?: string; traceId?: string }
      ) => debugEvents.push({ event, fields }),
    });
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, value: true },
      self: { configurable: true, value: { setTimeout } },
      document: {
        configurable: true,
        value: {
          getElementById: (id: string) => {
            assert.strictEqual(id, "popup-tab-switcher");
            return hostPresent ? hostElement : null;
          },
        },
      },
      chrome: {
        configurable: true,
        value: {
          runtime: { id: "extension", lastError: undefined },
          storage: {
            session: {
              get: async () => saved,
              set: async (value: Record<string, unknown>) => {
                saved = value;
              },
            },
          },
          windows: {
            getLastFocused: async () => ({ focused: true }),
            update: async () => ({}),
          },
          tabs: {
            query: async () => [tab],
            update: async () => tab,
            sendMessage(
              _id: number,
              message: { type: string },
              _target: unknown,
              reply: (value: unknown) => void
            ) {
              const response =
                message.type === "ProbePopup" ? probes.shift() : selectionReply;
              if (message.type !== "ProbePopup") sends++;
              if (response instanceof Error) {
                chrome.runtime.lastError = { message: response.message };
                reply(undefined);
                chrome.runtime.lastError = undefined;
              } else reply(response);
            },
          },
          scripting: {
            executeScript: async (options: {
              func?: (...args: unknown[]) => unknown;
              args?: unknown[];
              world?: string;
              target: {
                tabId: number;
                frameIds?: number[];
                documentIds?: string[];
              };
            }) => {
              if (options.func) {
                presenceChecks++;
                assert.strictEqual(options.world, "ISOLATED");
                assert.strictEqual(options.target.tabId, tab.id);
                assert.deepStrictEqual(
                  options.target.documentIds || options.target.frameIds,
                  options.target.documentIds ? ["current-document"] : [0]
                );
                if (presenceError) throw presenceError;
                return [
                  {
                    frameId: 0,
                    documentId: presenceDocumentId,
                    result: options.func(...(options.args || [])),
                  },
                ];
              }
              injections++;
              beforeInjection();
              hostPresent = true;
              popupHost.addToInitialized(tab);
              return [];
            },
          },
        },
      },
    });
    Object.assign(TabService, {
      getTabRegistry: async () => ({
        getPreviouslyActive: () => {
          previousLookups++;
          return undefined;
        },
      }),
    });
    Object.assign(previews, {
      notifyPreviewPopupShown: () => {},
      notifyPreviewPopupHidden: () => {},
    });
  });

  afterEach(async () => {
    popupDocumentRevisions.delete(tab.id);
    popupHost.tabInitializations.delete(tab.id);
    Object.assign(TabService, { getTabRegistry: originals[0] });
    Object.assign(previews, {
      notifyPreviewPopupShown: originals[1],
      notifyPreviewPopupHidden: originals[2],
    });
    Object.assign(debug, {
      recordRuntimeDebug: originals[3],
      recordRuntimeError: originals[4],
    });
    Object.assign(runtime, { getPopupRuntimeEpoch: originals[5] });
    ["chrome", "self", "PRODUCTION", "document", "__tabpopPopupHost"].forEach(
      (key, index) => {
        const descriptor = globals[index];
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    );
  });

  it("distinguishes explicit missing/unhealthy hosts from uncertain replies", async () => {
    probes = [
      true,
      false,
      undefined,
      new Error("Receiving end does not exist."),
      new Error("Extension message timed out."),
    ];
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await probePopupHost(tab.id));
    assert.deepStrictEqual(results, [true, false, undefined, false, undefined]);
  });

  it("preserves uncertain initial hosts and allows a later request to succeed", async () => {
    for (const uncertain of [
      undefined,
      new Error("Extension message timed out."),
    ]) {
      probes = [uncertain];
      assert.strictEqual(
        await deliverPopupRequest(tab, async () => {
          sends++;
          return true;
        }),
        false
      );
      assert.strictEqual(injections, 0);
      assert.strictEqual(sends, 0);
    }
    probes = [true];
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        sends++;
        return true;
      }),
      true
    );
    assert.strictEqual(injections, 0);
    assert.strictEqual(sends, 1);
  });

  it("repairs explicitly missing or unhealthy hosts before sending the action", async () => {
    for (const missing of [false, new Error("Receiving end does not exist.")]) {
      probes = [missing, true];
      assert.strictEqual(
        await deliverPopupRequest(tab, async () => {
          sends++;
          return true;
        }),
        true
      );
    }
    assert.strictEqual(injections, 2);
    assert.strictEqual(sends, 2);
  });

  it("preserves lazy cold start when lightweight listeners close the probe channel", async () => {
    for (const message of [
      "The message port closed before a response was received.",
      "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received",
    ]) {
      hostPresent = false;
      probes = [new Error(message), true];
      assert.strictEqual(
        await deliverPopupRequest(tab, async () => {
          sends++;
          return true;
        }),
        true
      );
    }
    assert.strictEqual(presenceChecks, 2);
    assert.strictEqual(injections, 2);
    assert.strictEqual(sends, 2);
    assert.deepStrictEqual(
      debugEvents
        .filter((entry) => entry.event === "host_presence_checked")
        .map((entry) => entry.fields.reason),
      ["missing", "missing"]
    );
  });

  it("replaces a legacy orphan before delivery, but never treats it as missing after an action", async () => {
    Reflect.deleteProperty(globalThis, "__tabpopPopupHost");
    const closed = new Error(
      "The message port closed before a response was received."
    );
    probes = [closed];
    assert.strictEqual(await probePopupHost(tab.id), undefined);
    probes = [closed, true];
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        sends++;
        return true;
      }),
      true
    );
    assert.strictEqual(injections, 1);
    assert.strictEqual(sends, 1);
  });

  it("replaces a stale runtime once and shares initialization between simultaneous triggers", async () => {
    (
      globalThis as unknown as { __tabpopPopupHost: { epoch: string } }
    ).__tabpopPopupHost.epoch = "old-runtime";
    probes = [
      new Error("The message port closed before a response was received."),
      true,
    ];
    const send = async () => {
      sends++;
      return true;
    };
    assert.deepStrictEqual(
      await Promise.all([
        deliverPopupRequest(tab, send),
        deliverPopupRequest(tab, send),
      ]),
      [true, true]
    );
    assert.strictEqual(injections, 1);
    assert.strictEqual(
      sends,
      2,
      "deliberate shortcut repeats still select the next tab"
    );
  });

  it("does not retry an explicitly cancelled opening", async () => {
    probes = [true];
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        sends++;
        return null;
      }),
      false
    );
    assert.strictEqual(injections, 0);
    assert.strictEqual(sends, 1);
  });

  it("does not replace a present host or replay an action after an ambiguous channel closure", async () => {
    const closed = new Error(
      "The message port closed before a response was received."
    );
    probes = [closed];
    assert.strictEqual(await deliverPopupRequest(tab, async () => true), false);
    probes = [true, closed];
    let deliveries = 0;
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        deliveries++;
        throw closed;
      }),
      false
    );
    assert.strictEqual(deliveries, 1);
    assert.strictEqual(presenceChecks, 2);
    assert.strictEqual(injections, 0);
    assert.deepStrictEqual(
      debugEvents
        .filter((entry) => entry.event === "host_presence_checked")
        .map((entry) => entry.fields.reason),
      ["present", "present"]
    );
  });

  it("keeps failed or mismatched presence checks uncertain", async () => {
    hostPresent = false;
    const closed = new Error(
      "The message channel closed before a response was received."
    );
    presenceError = new Error("Cannot access contents of this page.");
    probes = [closed];
    assert.strictEqual(await probePopupHost(tab.id), undefined);
    presenceError = undefined;
    presenceDocumentId = "another-document";
    probes = [closed];
    assert.strictEqual(
      await probePopupHost(tab.id, {
        frameId: 0,
        documentId: "current-document",
      }),
      undefined
    );
    presenceDocumentId = "current-document";
    probes = [closed];
    assert.strictEqual(
      await probePopupHost(tab.id, {
        frameId: 0,
        documentId: "current-document",
      }),
      false
    );
    assert.strictEqual(injections, 0);
    assert.deepStrictEqual(
      debugEvents
        .filter((entry) => entry.event === "host_presence_checked")
        .map((entry) => entry.fields.reason),
      ["failed", "mismatch", "missing"]
    );
  });

  it("records when a differently worded port error skips the presence check", async () => {
    probes = [new Error("The message port closed unexpectedly.")];
    assert.strictEqual(
      await probePopupHost(tab.id, { frameId: 0 }, "trace"),
      undefined
    );
    assert.strictEqual(presenceChecks, 0);
    assert.deepStrictEqual(
      debugEvents.find((entry) => entry.event === "host_presence_checked")
        ?.fields.reason,
      "not_checked"
    );
    assert.strictEqual(
      debugEvents.find((entry) => entry.event === "host_presence_checked")
        ?.fields.traceId,
      "trace"
    );
  });

  it("bounds a presence check that never responds", async function () {
    this.timeout(3000);
    const executeScript = chrome.scripting.executeScript;
    Object.assign(chrome.scripting, {
      executeScript: () => new Promise(() => {}),
    });
    try {
      probes = [
        new Error("The message port closed before a response was received."),
      ];
      assert.strictEqual(await probePopupHost(tab.id), undefined);
      assert.strictEqual(injections, 0);
      assert.strictEqual(
        debugEvents.find((entry) => entry.event === "host_presence_checked")
          ?.fields.reason,
        "timeout"
      );
    } finally {
      Object.assign(chrome.scripting, { executeScript });
    }
  });

  it("preserves an uncertain host after waiting for an existing initialization", async () => {
    let finishInitialization: (status: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      finishInitialization = resolve;
    });
    popupHost.tabInitializations.set(tab.id, {
      promise,
      resolver: (status) => {
        popupHost.tabInitializations.delete(tab.id);
        finishInitialization(status);
      },
      timeout: 0,
    });
    probes = [false, new Error("Extension message timed out.")];
    const delivery = deliverPopupRequest(tab, async () => {
      sends++;
      return true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    popupHost.tabInitializations.get(tab.id)!.resolver(false);
    assert.strictEqual(await delivery, false);
    assert.strictEqual(injections, 0);
    assert.strictEqual(sends, 0);
  });

  it("does not loop when a confirmed missing host stays uncertain after injection", async () => {
    probes = [false, undefined];
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        sends++;
        return true;
      }),
      false
    );
    assert.strictEqual(injections, 1);
    assert.strictEqual(sends, 0);
  });

  it("does not replay a timed-out action while the host responds or is uncertain", async () => {
    for (const postSend of [true, undefined]) {
      probes = [true, postSend];
      let deliveries = 0;
      assert.strictEqual(
        await deliverPopupRequest(tab, async () => {
          deliveries++;
          throw new Error("Extension message timed out.");
        }),
        false
      );
      assert.strictEqual(deliveries, 1);
    }
    assert.strictEqual(injections, 0);
  });

  it("retries once when the post-send probe explicitly reports a missing host", async () => {
    probes = [true, false, false, true];
    let deliveries = 0;
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => ++deliveries === 2),
      true
    );
    assert.strictEqual(deliveries, 2);
    assert.strictEqual(injections, 1);
  });

  it("retains document ownership when navigation occurs during recovery", async () => {
    probes = [false, true];
    beforeInjection = () =>
      invalidatePopupOnUpdate(tab.id, { status: "loading" });
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        sends++;
        return true;
      }),
      false
    );
    assert.strictEqual(injections, 1);
    assert.strictEqual(sends, 0);
  });

  it("stops after the second delivery fails instead of replaying indefinitely", async () => {
    probes = [true, false, false, true, false];
    let deliveries = 0;
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        deliveries++;
        return false;
      }),
      false
    );
    assert.strictEqual(deliveries, 2);
    assert.strictEqual(injections, 1);
  });

  it("requires an explicit visible SELECT_TAB acknowledgement", async () => {
    for (const reply of [false, undefined]) {
      probes = [true, true];
      selectionReply = reply;
      await handleCommand(Command.NEXT);
    }
    assert.strictEqual(sends, 2);
    assert.strictEqual(previousLookups, 0);
    assert.strictEqual(injections, 0);
  });

  it("does not switch tabs after an uncertain probe or delayed opening response", async () => {
    probes = [new Error("Extension message timed out.")];
    await handleCommand(Command.NEXT);
    probes = [true, true];
    selectionReply = new Error("Extension message timed out.");
    await handleCommand(Command.NEXT);
    assert.strictEqual(previousLookups, 0);
    assert.strictEqual(injections, 0);
    assert.strictEqual(sends, 1);
  });

  it("preserves the previous-tab fallback for explicitly restricted pages", async () => {
    const originalUrl = tab.url;
    try {
      tab.url = "chrome://extensions";
      await handleCommand(Command.NEXT);
      assert.strictEqual(previousLookups, 1);
      assert.strictEqual(injections, 0);
      assert.strictEqual(sends, 0);
    } finally {
      tab.url = originalUrl;
    }
  });

  it("does not write diagnostics for an ordinary successful opening", async () => {
    probes = [true];
    selectionReply = true;
    await handleCommand(Command.NEXT);
    assert.deepStrictEqual(saved, {});
    assert.strictEqual(sends, 1);
  });
});
