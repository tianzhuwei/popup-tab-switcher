import assert from "assert";
import { createDiagnosticsHandlers } from "./handlers";
import { DiagnosticsMessage } from "./contracts";
import type { IActivityServices } from "../service";
import type { IActivityControl } from "../contracts";

describe("Diagnostics capability boundary", () => {
  let previousChrome: typeof chrome;
  const url = "chrome-extension://debug/diagnostics/index.html";
  const sender = { id: "debug", url, frameId: 0 };
  let loads: number;
  let clears: number;
  let epoch: string;
  let requestLimit: number | undefined;
  let services: IActivityServices;
  let handlers: ReturnType<typeof createDiagnosticsHandlers>;

  before(() => {
    previousChrome = globalThis.chrome;
    globalThis.chrome = {
      runtime: {
        id: "debug",
        getURL: (path: string) => `chrome-extension://debug/${path}`,
      },
    } as typeof chrome;
  });
  after(() => {
    globalThis.chrome = previousChrome;
  });
  beforeEach(() => {
    loads = clears = 0;
    epoch = "epoch";
    requestLimit = undefined;
    services = {
      repository: {
        getControl: async () => ({ dataEpoch: epoch }),
        queryDiagnostics: async (request: { limit?: number }) => {
          assert.deepStrictEqual(Object.keys(request).sort(), [
            "cursor",
            "limit",
            "query",
          ]);
          requestLimit = request.limit;
          return { dataEpoch: epoch, items: [], nextCursor: null, scanned: 0 };
        },
        getDiagnosticDetail: async () => null,
      },
    } as unknown as IActivityServices;
    handlers = createDiagnosticsHandlers({
      load: async () => {
        loads++;
        return services;
      },
      clearLearningData: async () => {
        clears++;
        return { dataEpoch: "new" } as IActivityControl;
      },
    });
  });

  it("denies settings, content scripts, foreign extensions and child frames before loading storage", async () => {
    for (const denied of [
      { ...sender, url: "chrome-extension://debug/settings/index.html" },
      { ...sender, url: "https://example.com/" },
      { ...sender, id: "foreign" },
      { ...sender, frameId: 1 },
    ]) {
      assert.deepStrictEqual(
        await handlers[DiagnosticsMessage.QueryDiagnostics]!(
          { type: DiagnosticsMessage.QueryDiagnostics, request: { query: {} } },
          denied
        ),
        { ok: false, code: "denied" }
      );
      assert.deepStrictEqual(
        await handlers[DiagnosticsMessage.ClearLearningData]!(
          {
            type: DiagnosticsMessage.ClearLearningData,
            dataEpoch: "epoch",
            confirmed: true,
          },
          denied
        ),
        { ok: false, code: "denied" }
      );
    }
    assert.strictEqual(loads, 0);
    assert.strictEqual(clears, 0);
  });

  it("requires explicit confirmation and rejects malformed export metadata without exposing errors", async () => {
    assert.deepStrictEqual(
      await handlers[DiagnosticsMessage.ClearLearningData]!(
        {
          type: DiagnosticsMessage.ClearLearningData,
          dataEpoch: "epoch",
          confirmed: false as unknown as true,
        },
        sender
      ),
      { ok: false, code: "invalid_request" }
    );
    assert.strictEqual(clears, 0);
    assert.deepStrictEqual(
      await handlers[DiagnosticsMessage.ExportDiagnosticsPage]!(
        {
          type: DiagnosticsMessage.ExportDiagnosticsPage,
          request: {
            query: {},
            mode: "sharing",
            dataEpoch: "epoch",
            exportId: "bad export",
          },
        },
        sender
      ),
      { ok: false, code: "invalid_request" }
    );
    assert.strictEqual(loads, 0);
  });

  it("caps export pages and rejects epochs changed before or during page generation", async () => {
    const message = {
      type: DiagnosticsMessage.ExportDiagnosticsPage as const,
      request: {
        query: {},
        mode: "sharing" as const,
        dataEpoch: "epoch",
        exportId: "export",
        limit: 5000,
      },
    };
    const first = await handlers[DiagnosticsMessage.ExportDiagnosticsPage]!(
      message,
      sender
    );
    assert.strictEqual(first.ok, true);
    assert.strictEqual(requestLimit, 3);
    epoch = "changed";
    assert.deepStrictEqual(
      await handlers[DiagnosticsMessage.ExportDiagnosticsPage]!(
        message,
        sender
      ),
      { ok: false, code: "stale" }
    );
    epoch = "epoch";
    const query = services.repository.queryDiagnostics.bind(
      services.repository
    );
    services.repository.queryDiagnostics = async (request) => {
      const page = await query(request);
      epoch = "changed";
      return page;
    };
    assert.deepStrictEqual(
      await handlers[DiagnosticsMessage.ExportDiagnosticsPage]!(
        message,
        sender
      ),
      { ok: false, code: "stale" }
    );
  });

  it("returns only the new epoch after a trusted explicit clear and contains persistence failures", async () => {
    assert.deepStrictEqual(
      await handlers[DiagnosticsMessage.ClearLearningData]!(
        {
          type: DiagnosticsMessage.ClearLearningData,
          dataEpoch: "epoch",
          confirmed: true,
        },
        sender
      ),
      { ok: true, value: { dataEpoch: "new" } }
    );
    assert.strictEqual(clears, 1);
    const failed = createDiagnosticsHandlers({
      clearLearningData: async () => {
        throw new Error("private payload");
      },
    });
    assert.deepStrictEqual(
      await failed[DiagnosticsMessage.ClearLearningData]!(
        {
          type: DiagnosticsMessage.ClearLearningData,
          dataEpoch: "epoch",
          confirmed: true,
        },
        sender
      ),
      { ok: false, code: "unavailable" }
    );
  });
});
