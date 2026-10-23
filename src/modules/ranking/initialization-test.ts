import assert from "assert";
import {
  defaultSmartRankingConfig,
  defaultSmartRankingProviders,
} from "./config";
import type { IRankingInput } from "./policy";

describe("smart ranking initialization recovery", () => {
  const originalChrome = globalThis.chrome;
  let collection: typeof import("../activity/collection");
  let originalEnabled: typeof collection.setActivityCollectionEnabled;
  let originalSuspended: typeof collection.setActivityCollectionSuspended;
  let ranking: typeof import("./service");
  let failAt: "access" | "local" | "session" | undefined;
  let reads: number;
  let writes: number;
  let local: Record<string, unknown>;

  beforeEach(() => {
    collection = require("../activity/collection");
    originalEnabled = collection.setActivityCollectionEnabled;
    originalSuspended = collection.setActivityCollectionSuspended;
    Object.assign(collection, {
      setActivityCollectionEnabled: () => {},
      setActivityCollectionSuspended: () => {},
    });
    reads = writes = 0;
    failAt = undefined;
    local = {
      smartRankingConfig: {
        ...defaultSmartRankingConfig,
        provider: "jev",
        ...defaultSmartRankingProviders.jev,
        apiKey: "synthetic-active-key",
      },
      smartRankingProviders: {
        bailian: {
          ...defaultSmartRankingProviders.bailian,
          apiKey: "synthetic-other-key",
        },
        jev: {
          ...defaultSmartRankingProviders.jev,
          apiKey: "synthetic-active-key",
        },
      },
    };
    globalThis.chrome = {
      storage: {
        local: {
          setAccessLevel: async () => {
            if (failAt === "access")
              throw new Error("synthetic access failure");
          },
          get: async () => {
            reads++;
            if (failAt === "local") throw new Error("synthetic local failure");
            return { ...local };
          },
          set: async (values: Record<string, unknown>) => {
            writes++;
            Object.assign(local, values);
          },
        },
        session: {
          get: async () => {
            if (failAt === "session")
              throw new Error("synthetic session failure");
            return {};
          },
          remove: async () => {},
        },
      },
    } as unknown as typeof chrome;
    delete require.cache[require.resolve("./service")];
    ranking = require("./service");
  });

  afterEach(() => {
    globalThis.chrome = originalChrome;
    Object.assign(collection, {
      setActivityCollectionEnabled: originalEnabled,
      setActivityCollectionSuspended: originalSuspended,
    });
    delete require.cache[require.resolve("./service")];
  });

  for (const step of ["access", "local", "session"] as const) {
    it(`retries a failed ${step} read without exposing saved defaults`, async () => {
      failAt = step;
      await assert.rejects(
        ranking.getSmartRankingSettings(),
        /^Error: Could not load smart ranking settings\.$/
      );
      failAt = undefined;
      const recovered = await ranking.getSmartRankingSettings();
      assert.strictEqual(recovered.config.provider, "jev");
      assert.strictEqual(recovered.config.apiKey, "synthetic-active-key");
      assert.strictEqual(
        recovered.providers.bailian.apiKey,
        "synthetic-other-key"
      );
      assert.strictEqual(writes, 0);
    });
  }

  it("rejects saving while storage is unreadable and preserves both saved profiles", async () => {
    const saved = JSON.stringify(local);
    failAt = "local";
    await assert.rejects(ranking.getSmartRankingSettings());
    await assert.rejects(
      ranking.saveSmartRankingConfig(
        defaultSmartRankingConfig,
        defaultSmartRankingProviders
      )
    );
    assert.strictEqual(writes, 0);
    assert.strictEqual(JSON.stringify(local), saved);
    failAt = undefined;
    await assert.rejects(
      ranking.saveSmartRankingConfig(
        defaultSmartRankingConfig,
        defaultSmartRankingProviders
      ),
      /Reload smart ranking settings before saving/
    );
    assert.strictEqual(writes, 0);
    assert.strictEqual(JSON.stringify(local), saved);
    assert.strictEqual(
      (await ranking.getSmartRankingSettings()).config.apiKey,
      "synthetic-active-key"
    );
  });

  it("shares a failed attempt, then allows a later call to recover", async () => {
    failAt = "local";
    const attempts = await Promise.allSettled([
      ranking.getSmartRankingSettings(),
      ranking.getSmartRankingSettings(),
    ]);
    assert(attempts.every((attempt) => attempt.status === "rejected"));
    assert.strictEqual(reads, 1);
    failAt = undefined;
    await ranking.getSmartRankingSettings();
    assert.strictEqual(reads, 2);
  });

  it("preserves popup fallback when storage cannot initialize", async () => {
    failAt = "local";
    const input: IRankingInput = {
      recentTabs: [],
      visibleTabs: [],
      pinnedTabIds: [],
      scope: "all",
    };
    assert.deepStrictEqual(await ranking.getSmartRankingSnapshot(input), {
      tabs: input.visibleTabs,
      tabProbabilities: {},
      pending: false,
    });
    assert.strictEqual(
      await ranking.requestSmartRankingSnapshot(input),
      undefined
    );
    assert.strictEqual(writes, 0);
  });
});
