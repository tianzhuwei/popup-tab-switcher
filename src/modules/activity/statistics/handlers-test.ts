import assert from "assert";
import { createStatisticsHandlers } from "./handlers";
import {
  IBrowsingStatistics,
  IBrowsingStatisticsRequest,
  StatisticsMessage,
} from "./contracts";
import { ActivityStorageError } from "../database";

const value = {
  dataEpoch: "epoch",
  sites: [],
} as unknown as IBrowsingStatistics;

describe("Browsing statistics capability", () => {
  let previousChrome: PropertyDescriptor | undefined;
  const sender = {
    id: "extension",
    url: "chrome-extension://extension/options/index.html#overview",
    frameId: 0,
  };
  let loads: number;
  let statusReads: number;
  let epoch: string;
  let enabled: boolean;
  let permission: boolean;
  let received: unknown[];
  let repository: {
    getBrowsingStatistics: (
      request: IBrowsingStatisticsRequest,
      history: { enabled: boolean; permission: boolean },
      focus?: import("./contracts").IStatisticsFocusContext | null
    ) => Promise<IBrowsingStatistics>;
    getControl: () => Promise<{ dataEpoch: string }>;
  };
  let handlers: ReturnType<typeof createStatisticsHandlers>;
  const request = (
    input: unknown = { days: 7, timeZone: "Asia/Singapore" },
    source = sender
  ) =>
    handlers[StatisticsMessage.GetBrowsingStatistics]!(
      {
        type: StatisticsMessage.GetBrowsingStatistics,
        request: input as IBrowsingStatisticsRequest,
      },
      source
    );

  before(() => {
    previousChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        runtime: {
          id: "extension",
          getURL: (path: string) => `chrome-extension://extension/${path}`,
        },
      } as typeof chrome,
    });
  });
  after(() => {
    if (previousChrome)
      Object.defineProperty(globalThis, "chrome", previousChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  beforeEach(() => {
    loads = statusReads = 0;
    epoch = "epoch";
    enabled = permission = true;
    received = [];
    repository = {
      getBrowsingStatistics: async (query, history) => {
        received.push([query, history]);
        return value;
      },
      getControl: async () => ({ dataEpoch: epoch }),
    };
    handlers = createStatisticsHandlers({
      load: async () => {
        loads++;
        return { repository };
      },
      learningStatus: async () => {
        statusReads++;
        return {
          dataEpoch: epoch,
          options: { localCollection: false, historyImport: enabled },
          historyPermission: permission,
        };
      },
    });
  });

  it("prepares actual foreground ownership before querying and passes only backend context", async () => {
    const context = {
      dataEpoch: "epoch",
      collectionRevision: 1,
      runtimeSessionId: "session",
    };
    const calls: string[] = [];
    repository.getBrowsingStatistics = async (_request, _history, focus) => {
      calls.push("read");
      assert.deepStrictEqual(focus, context);
      return value;
    };
    handlers = createStatisticsHandlers({
      load: async () => ({ repository }),
      learningStatus: async () => ({
        dataEpoch: "epoch",
        options: { localCollection: false, historyImport: false },
        historyPermission: false,
      }),
      prepareFocus: async () => {
        calls.push("prepare");
        return context;
      },
    });
    assert.deepStrictEqual(await request(), { ok: true, value });
    assert.deepStrictEqual(calls, ["prepare", "read"]);
  });

  it("reads completed evidence when foreground reconciliation is unavailable", async () => {
    repository.getBrowsingStatistics = async (_request, _history, focus) => {
      assert.strictEqual(focus, null);
      return value;
    };
    handlers = createStatisticsHandlers({
      load: async () => ({ repository }),
      learningStatus: async () => ({
        dataEpoch: "epoch",
        options: { localCollection: false, historyImport: false },
        historyPermission: false,
      }),
      prepareFocus: async () => {
        throw new Error("foreground unavailable");
      },
    });
    assert.deepStrictEqual(await request(), { ok: true, value });
  });

  it("allows only exact own top-level options routes", async () => {
    for (const hash of [
      "",
      "#overview",
      "#preferences",
      "#smart-ranking",
      "#data",
    ]) {
      assert.deepStrictEqual(
        await request(
          { days: 1 },
          {
            ...sender,
            url: `chrome-extension://extension/options/index.html${hash}`,
          }
        ),
        { ok: true, value }
      );
    }
    assert.strictEqual(loads, 5);
  });

  it("denies other pages, forged prefixes, queries and frames before storage", async () => {
    for (const source of [
      { ...sender, frameId: 1 },
      { ...sender, id: "other" },
      ...[
        "settings/index.html",
        "diagnostics/index.html",
        "options/index.html?x=1",
        "options/index.html?x=1#overview",
        "options/index.html#other",
        "options/index.html#overview/extra",
        "options/index.html.evil#overview",
      ].map((path) => ({
        ...sender,
        url: `chrome-extension://extension/${path}`,
      })),
      { ...sender, url: "https://example.com/options/index.html#overview" },
    ])
      assert.deepStrictEqual(await request({ days: 7 }, source), {
        ok: false,
        code: "denied",
      });
    assert.strictEqual(loads, 0);
    assert.strictEqual(statusReads, 0);
  });

  it("rejects malformed ranges, caller clocks and invalid zones before storage", async () => {
    for (const input of [
      null,
      [],
      {},
      { days: "7" },
      { days: NaN },
      { days: Infinity },
      { days: 0 },
      { days: 31 },
      { days: 7, timeZone: "" },
      { days: 7, timeZone: "bad/time-zone" },
      { days: 7, timeZone: "x".repeat(101) },
      { days: 7, timeZone: 42 },
      { days: 1, asOf: 100 },
    ]) {
      assert.deepStrictEqual(await request(input), {
        ok: false,
        code: "invalid_request",
      });
    }
    assert.strictEqual(loads, 0);
    assert.strictEqual(statusReads, 0);
  });

  it("forwards saved history preference and live permission independently", async () => {
    for (const pair of [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ]) {
      [enabled, permission] = pair;
      assert.deepStrictEqual(await request(), { ok: true, value });
      assert.deepStrictEqual(received.pop(), [
        { days: 7, timeZone: "Asia/Singapore" },
        { enabled, permission },
      ]);
    }
  });

  it("returns stale if a clear races the read", async () => {
    repository.getBrowsingStatistics = async () => {
      epoch = "new-epoch";
      return value;
    };
    assert.deepStrictEqual(await request(), { ok: false, code: "stale" });
  });

  it("returns stale when the snapshot belongs to a different epoch", async () => {
    repository.getBrowsingStatistics = async () => ({
      ...value,
      dataEpoch: "earlier",
    });
    assert.deepStrictEqual(await request(), { ok: false, code: "stale" });
  });

  it("returns stale if history access is disabled during the read", async () => {
    repository.getBrowsingStatistics = async () => {
      permission = false;
      return value;
    };
    assert.deepStrictEqual(await request(), { ok: false, code: "stale" });
  });

  it("maps storage failures without leaking exception details", async () => {
    for (const [error, code] of [
      [new ActivityStorageError("conflict"), "stale"],
      [new ActivityStorageError("invalid_record"), "invalid_request"],
      [new Error("sensitive details"), "unavailable"],
    ] as const) {
      repository.getBrowsingStatistics = async () => {
        throw error;
      };
      assert.deepStrictEqual(await request(), { ok: false, code });
    }
  });

  it("handles unavailable storage", async () => {
    handlers = createStatisticsHandlers({
      load: async () => null,
      learningStatus: async () => ({
        dataEpoch: "epoch",
        options: { localCollection: false, historyImport: false },
        historyPermission: false,
      }),
    });
    assert.deepStrictEqual(await request(), { ok: false, code: "unavailable" });
  });
});
