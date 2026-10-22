import assert from "assert";
import { LearningCoordinator } from "./learning-service";
import type { IActivityServices } from "./service";
import type { ILearningOptions } from "./learning-contracts";

describe("Local learning coordination", () => {
  function fixture(
    saved: ILearningOptions = { localCollection: false, historyImport: false }
  ) {
    let options = { ...saved };
    let epoch = "epoch";
    let permission = false;
    let pending = false;
    let enabled = false;
    let importEnabled = false;
    let resumes = 0;
    let clears = 0;
    let cleanupFails = false;
    const coordinator = new LearningCoordinator({
      read: async () => ({ options: { ...options }, clearPending: pending }),
      save: async (next) => {
        options = { ...next };
      },
      hasPermission: async () => permission,
      setLocal: (value) => {
        enabled = value;
      },
      idle: async () => {},
      load: async () =>
        ({
          repository: {
            getControl: async () => ({
              dataEpoch: epoch,
              collectionEnabled: enabled,
            }),
            getHistoryStatus: async () => ({
              visits: 0,
              summaries: 0,
              state: null,
            }),
            getHistorySummaries: async () => [],
          },
        } as unknown as IActivityServices),
      importer: {
        initialize: () => {},
        setEnabled: (value) => {
          importEnabled = value;
        },
        resume: async () => {
          if (importEnabled) resumes++;
          return null;
        },
        clear: async () => {
          importEnabled = false;
          clears++;
          if (cleanupFails) throw new Error("cleanup failed");
        },
      },
    });
    return {
      coordinator,
      grant: () => {
        permission = true;
      },
      pending: () => {
        pending = true;
      },
      replaceEpoch: () => {
        epoch = "new-epoch";
      },
      failCleanup: () => {
        cleanupFails = true;
      },
      current: () => ({ options, enabled, importEnabled, resumes, clears }),
    };
  }

  it("defaults to no collection/import and supports local collection without permission", async () => {
    const f = fixture();
    await f.coordinator.initialize();
    assert.strictEqual(f.current().resumes, 0);
    assert.strictEqual(f.current().enabled, false);
    const status = await f.coordinator.update("epoch", {
      localCollection: true,
      historyImport: false,
    });
    assert.strictEqual(status.collectionEnabled, true);
    assert.strictEqual(f.current().resumes, 0);
  });

  it("requires permission before enabling history and stops copied evidence on disable", async () => {
    const f = fixture();
    await assert.rejects(
      f.coordinator.update("epoch", {
        localCollection: false,
        historyImport: true,
      })
    );
    assert.strictEqual(f.current().options.historyImport, false);
    f.grant();
    await f.coordinator.update("epoch", {
      localCollection: false,
      historyImport: true,
    });
    assert.strictEqual(f.current().enabled, true);
    assert.strictEqual(f.current().importEnabled, true);
    await f.coordinator.update("epoch", {
      localCollection: false,
      historyImport: false,
    });
    assert.strictEqual(f.current().enabled, false);
    assert.strictEqual(f.current().importEnabled, false);
    assert.strictEqual(f.current().clears, 1);
  });

  it("preserves local preference but disables reimport across explicit clear", async () => {
    const f = fixture();
    f.grant();
    await f.coordinator.update("epoch", {
      localCollection: true,
      historyImport: true,
    });
    await f.coordinator.prepareClear();
    assert.deepStrictEqual(f.current().options, {
      localCollection: true,
      historyImport: false,
    });
    f.replaceEpoch();
    await assert.rejects(
      f.coordinator.update("epoch", {
        localCollection: false,
        historyImport: true,
      }),
      /conflict/
    );
    assert.strictEqual(f.current().importEnabled, false);
  });

  it("stops collection and persists disable even when copied-history cleanup fails", async () => {
    for (const action of ["disable", "clear"] as const) {
      const f = fixture();
      f.grant();
      await f.coordinator.update("epoch", {
        localCollection: false,
        historyImport: true,
      });
      f.failCleanup();
      await assert.rejects(
        action === "clear"
          ? f.coordinator.prepareClear()
          : f.coordinator.update("epoch", {
              localCollection: false,
              historyImport: false,
            }),
        /cleanup failed/
      );
      assert.strictEqual(f.current().options.historyImport, false);
      assert.strictEqual(f.current().importEnabled, false);
      assert.strictEqual(f.current().enabled, false);
    }
  });

  it("recovers pending clear without starting history, and rejects reenable until recovery", async () => {
    const f = fixture({ localCollection: false, historyImport: true });
    f.grant();
    f.pending();
    await f.coordinator.initialize();
    assert.strictEqual(f.current().options.historyImport, false);
    assert.strictEqual(f.current().resumes, 0);
    await assert.rejects(
      f.coordinator.update("epoch", {
        localCollection: true,
        historyImport: true,
      }),
      /unavailable/
    );
  });

  it("forgets copied history after permission revocation without changing local collection preference", async () => {
    const f = fixture({ localCollection: true, historyImport: true });
    await f.coordinator.initialize();
    assert.strictEqual(f.current().importEnabled, false);
    assert.strictEqual(f.current().clears, 1);
    assert.strictEqual(f.current().options.localCollection, true);
    assert.strictEqual(f.current().options.historyImport, false);
  });

  it("rejects malformed options without persisting them", async () => {
    const f = fixture();
    await assert.rejects(
      f.coordinator.update("epoch", {
        localCollection: "yes",
        historyImport: true,
      } as unknown as ILearningOptions),
      /invalid_record/
    );
    assert.deepStrictEqual(f.current().options, {
      localCollection: false,
      historyImport: false,
    });
  });
});
