import assert from "assert";
import { createLearningHandlers } from "./learning-handlers";
import { LearningMessage, ILearningStatus } from "./learning-contracts";

describe("Learning controls capability", () => {
  let previousChrome: typeof chrome;
  before(() => {
    previousChrome = globalThis.chrome;
    globalThis.chrome = {
      runtime: {
        id: "test",
        getURL: (p: string) => `chrome-extension://test/${p}`,
      },
    } as typeof chrome;
  });
  after(() => {
    globalThis.chrome = previousChrome;
  });

  it("denies web pages/settings and child frames before accessing learning data", async () => {
    let loads = 0;
    const handlers = createLearningHandlers(() => {
      loads++;
      throw new Error("must_not_load");
    });
    for (const sender of [
      { id: "test", url: "https://example.com", frameId: 0 },
      {
        id: "test",
        url: "chrome-extension://test/settings/index.html",
        frameId: 0,
      },
      {
        id: "test",
        url: "chrome-extension://test/diagnostics/index.html",
        frameId: 1,
      },
    ]) {
      assert.deepStrictEqual(
        await handlers[LearningMessage.GetLearningStatus]!(
          { type: LearningMessage.GetLearningStatus },
          sender
        ),
        { ok: false, code: "denied" }
      );
    }
    assert.strictEqual(loads, 0);
  });

  it("serves bounded status only to the top-level diagnostics page", async () => {
    const handlers = createLearningHandlers(
      () => ({
        status: async () =>
          ({ dataEpoch: "epoch", readiness: {} } as ILearningStatus),
        update: async () => {
          throw new Error("unused");
        },
        continueImport: async () => {
          throw new Error("unused");
        },
      }),
      () => ({ cacheHits: 2 })
    );
    const sender = {
      id: "test",
      url: "chrome-extension://test/diagnostics/index.html",
      frameId: 0,
    };
    assert.deepStrictEqual(
      await handlers[LearningMessage.GetLearningStatus]!(
        { type: LearningMessage.GetLearningStatus },
        sender
      ),
      { ok: true, value: { dataEpoch: "epoch", readiness: { cacheHits: 2 } } }
    );
    assert.deepStrictEqual(
      await handlers[LearningMessage.ContinueHistoryImport]!(
        { type: LearningMessage.ContinueHistoryImport, dataEpoch: "" },
        sender
      ),
      { ok: false, code: "invalid_request" }
    );
  });
});
