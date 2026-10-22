import assert from "assert";
import { webcrypto } from "crypto";
import { downloadDiagnostics, queryDiagnostics } from "./diagnostics";
import { DiagnosticsMessage } from "../../modules/activity/diagnostics/contracts";
import type { IDiagnosticDetail } from "../../modules/activity/diagnostics/contracts";
import { redactDiagnosticDetail } from "../../modules/activity/diagnostics/export";

function detail(id: string): IDiagnosticDetail {
  return {
    dataEpoch: "epoch",
    decision: {
      recordVersion: 1,
      dataEpoch: "epoch",
      collectionRevision: 1,
      createdAt: 100,
      decisionId: id,
      runtimeSessionId: "session",
      ownerTabKey: null,
      ownerDocumentId: null,
      trigger: "shortcut",
      attemptedAt: 100,
      firstRenderedAt: null,
      endedAt: null,
      state: "attempted",
      scope: { allWindows: true, windowId: null },
      currentTabKey: null,
      previousTabKey: null,
      pinnedTabKeys: [],
      contextSnapshot: {
        current: null,
        recentVisits: [],
        localTime: { hour: 1, weekday: 1 },
        mruTabKeys: [],
      },
      candidates: [],
      candidateCount: 0,
      snapshotTruncated: false,
      asOfObservationSeq: 0,
      versions: {
        extensionVersion: "test",
        featureVersion: "test",
        policyVersion: "test",
        questionVersion: "test",
        identityVersion: "1",
      },
      inferenceLinks: [],
      inferenceIds: [],
      finalDisplayRevision: null,
      completeness: "partial",
      missingReasons: [],
    },
    predictions: [],
    presentations: [],
    outcome: null,
    logs: [],
    missing: [],
    truncated: false,
  };
}

describe("Diagnostics export client", () => {
  let descriptors: (PropertyDescriptor | undefined)[];
  let originalCreate: typeof URL.createObjectURL;
  let originalRevoke: typeof URL.revokeObjectURL;
  let blob: Blob | undefined;
  let clicks: number;
  let calls: Record<string, unknown>[];
  let respond: (message: Record<string, unknown>) => Promise<unknown>;

  beforeEach(() => {
    descriptors = ["chrome", "document", "crypto"].map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    originalCreate = URL.createObjectURL;
    originalRevoke = URL.revokeObjectURL;
    clicks = 0;
    calls = [];
    blob = undefined;
    URL.createObjectURL = (value) => {
      blob = value as Blob;
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    Object.defineProperties(globalThis, {
      crypto: { configurable: true, value: webcrypto },
      chrome: {
        configurable: true,
        value: {
          runtime: {
            sendMessage(
              message: Record<string, unknown>,
              callback: (value: unknown) => void
            ) {
              calls.push(message);
              void respond(message).then(callback);
            },
          },
        },
      },
      document: {
        configurable: true,
        value: {
          body: { appendChild() {} },
          createElement: () => ({
            click: () => {
              clicks++;
            },
            remove() {},
          }),
        },
      },
    });
  });
  afterEach(() => {
    ["chrome", "document", "crypto"].forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it("keeps one export identity across sparse pages and downloads valid sharing JSONL", async () => {
    let page = 0;
    respond = async (message) => {
      if (message.type === DiagnosticsMessage.GetDiagnosticsStatus)
        return { ok: true, value: { control: { dataEpoch: "epoch" } } };
      page++;
      const request = message.request as { exportId: string; mode: string };
      assert.strictEqual(request.mode, "sharing");
      const records =
        page === 1
          ? []
          : [
              await redactDiagnosticDetail(
                detail(`decision-${page}`),
                request.exportId
              ),
            ];
      return {
        ok: true,
        value: {
          dataEpoch: "epoch",
          records,
          scanned: page === 1 ? 200 : 1,
          nextCursor:
            page === 3
              ? null
              : { attemptedAt: 100 - page, decisionId: `cursor-${page}` },
        },
      };
    };
    const result = await downloadDiagnostics({
      query: {},
      dataEpoch: "epoch",
      mode: "sharing",
    });
    assert.deepStrictEqual(result, { count: 2, truncated: false });
    assert.strictEqual(clicks, 1);
    const text = await blob!.text();
    const lines = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(lines[1].manifest.batch.recordCount, 2);
    assert.strictEqual(lines[1].manifest.batch.completed, true);
    assert(!text.includes("decision-2"));
    const requests = calls
      .filter((call) => call.type === DiagnosticsMessage.ExportDiagnosticsPage)
      .map((call) => call.request as { exportId: string });
    assert.strictEqual(
      new Set(requests.map((request) => request.exportId)).size,
      1
    );
  });

  it("does not download when cleared after the last page or cancelled before the first request", async () => {
    respond = async (message) =>
      message.type === DiagnosticsMessage.GetDiagnosticsStatus
        ? { ok: true, value: { control: { dataEpoch: "changed" } } }
        : {
            ok: true,
            value: {
              dataEpoch: "epoch",
              records: [detail("selected")],
              scanned: 1,
              nextCursor: null,
            },
          };
    await assert.rejects(
      downloadDiagnostics({
        query: {},
        dataEpoch: "epoch",
        mode: "local",
        decisionId: "selected",
      }),
      /changed/
    );
    assert.strictEqual(clicks, 0);
    calls = [];
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      downloadDiagnostics({
        query: {},
        dataEpoch: "epoch",
        mode: "sharing",
        signal: controller.signal,
      }),
      /cancelled/
    );
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(clicks, 0);
  });

  it("rejects a stalled export cursor and preserves actionable server errors", async () => {
    respond = async () => ({
      ok: true,
      value: {
        dataEpoch: "epoch",
        records: [],
        scanned: 200,
        nextCursor: { attemptedAt: 100, decisionId: "same" },
      },
    });
    await assert.rejects(
      downloadDiagnostics({ query: {}, dataEpoch: "epoch", mode: "sharing" }),
      /did not advance/
    );
    assert.strictEqual(clicks, 0);
    respond = async () => ({ ok: false, code: "stale" });
    await assert.rejects(queryDiagnostics({ query: {} }), /data changed/);
  });
});
