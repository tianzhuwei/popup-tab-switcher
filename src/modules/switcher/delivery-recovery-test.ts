import assert from "assert";
import { Command } from "../../platform/chrome/constants";
import { TabService } from "../tabs/service";
import type { ITab } from "../tabs/contracts";
import * as previews from "../previews/service";
import { popupHost, probePopupHost } from "./popup-host";
import {
  deliverPopupRequest,
  handleCommand,
  popupDocumentRevisions,
  invalidatePopupOnUpdate,
} from "./service";
import { recordPopupOpeningDiagnostic } from "./opening-diagnostics";
import type { PopupOpeningStage } from "./opening-diagnostics";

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
  let selectionReply: unknown;
  let beforeInjection: () => void;
  let saved: Record<string, unknown>;

  beforeEach(() => {
    globals = ["chrome", "self", "PRODUCTION"].map((key) =>
      Object.getOwnPropertyDescriptor(globalThis, key)
    );
    originals = [
      TabService.getTabRegistry,
      previews.notifyPreviewPopupShown,
      previews.notifyPreviewPopupHidden,
    ];
    probes = [];
    injections = sends = 0;
    selectionReply = true;
    beforeInjection = () => {};
    saved = {};
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, value: true },
      self: { configurable: true, value: { setTimeout } },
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
            executeScript: async () => {
              injections++;
              beforeInjection();
              popupHost.addToInitialized(tab);
              return [];
            },
          },
        },
      },
    });
    Object.assign(TabService, {
      getTabRegistry: async () => ({ getPreviouslyActive: () => undefined }),
    });
    Object.assign(previews, {
      notifyPreviewPopupShown: () => {},
      notifyPreviewPopupHidden: () => {},
    });
  });

  afterEach(async () => {
    await recordPopupOpeningDiagnostic("invalid" as PopupOpeningStage);
    popupDocumentRevisions.delete(tab.id);
    popupHost.tabInitializations.delete(tab.id);
    Object.assign(TabService, { getTabRegistry: originals[0] });
    Object.assign(previews, {
      notifyPreviewPopupShown: originals[1],
      notifyPreviewPopupHidden: originals[2],
    });
    ["chrome", "self", "PRODUCTION"].forEach((key, index) => {
      const descriptor = globals[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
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

  it("repairs one uncertain initial host before sending the action", async () => {
    probes = [new Error("Extension message timed out."), true];
    let delivered = 0;
    assert.strictEqual(
      await deliverPopupRequest(tab, async () => {
        delivered++;
        return true;
      }),
      true
    );
    assert.strictEqual(injections, 1);
    assert.strictEqual(delivered, 1);
    await recordPopupOpeningDiagnostic("invalid" as PopupOpeningStage);
    const stages = (saved.popupOpeningDiagnostics as { stage: string }[]).map(
      ({ stage }) => stage
    );
    assert(stages.includes("probe_uncertain"));
    assert(stages.includes("initialization_ready"));
  });

  it("does not loop when the reinjected host stays uncertain", async () => {
    probes = [undefined, undefined];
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
    probes = [undefined, true];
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
      await recordPopupOpeningDiagnostic("invalid" as PopupOpeningStage);
      const stages = (saved.popupOpeningDiagnostics as { stage: string }[]).map(
        ({ stage }) => stage
      );
      assert(stages.includes("delivery_rejected"));
    }
    assert.strictEqual(sends, 2);
    assert.strictEqual(injections, 0);
  });

  it("does not write diagnostics for an ordinary successful opening", async () => {
    probes = [true];
    selectionReply = true;
    await handleCommand(Command.NEXT);
    await recordPopupOpeningDiagnostic("invalid" as PopupOpeningStage);
    assert.deepStrictEqual(saved, {});
    assert.strictEqual(sends, 1);
  });
});
