import assert from "assert";
import { webcrypto } from "crypto";
import * as collection from "./collection";
import {
  startRankingInference,
  finishRankingInference,
  interruptPendingInferences,
} from "./inference-recorder";
import { parseRankingResponse } from "../ranking/model-client";
import type { IRankingPlan } from "../ranking/policy";
import type { IInferenceRecord } from "./contracts";

type ActivityTask = Parameters<typeof collection.queueActivity>[0];
type ActivityContext = Parameters<ActivityTask>[0];

describe("ranking inference recording", () => {
  const originalQueue = collection.queueActivity;
  let originalChrome: PropertyDescriptor | undefined;
  let originalCrypto: PropertyDescriptor | undefined;
  let tasks: ActivityTask[];
  let writes: IInferenceRecord[];
  let completions: Record<string, unknown>[];
  let context: ActivityContext;

  beforeEach(() => {
    originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperties(globalThis, {
      chrome: {
        configurable: true,
        value: { runtime: { getManifest: () => ({ version: "20261022.3" }) } },
      },
      crypto: { configurable: true, value: webcrypto },
    });
    tasks = [];
    writes = [];
    completions = [];
    Object.assign(collection, {
      queueActivity: (task: ActivityTask) => tasks.push(task),
    });
    context = {
      control: { dataEpoch: "epoch", collectionRevision: 2 },
      configRevision: 3,
      services: {
        runtime: { getTabKey: async (id: number) => `instance_${id}` },
        repository: {
          write: async (
            _token: unknown,
            batch: { predictions: IInferenceRecord[] }
          ) => {
            writes.push(...batch.predictions);
          },
          completeInference: async (
            _token: unknown,
            id: string,
            patch: Record<string, unknown>
          ) => {
            completions.push({ id, ...patch });
          },
        },
      },
    } as unknown as ActivityContext;
  });

  afterEach(() => {
    Object.assign(collection, { queueActivity: originalQueue });
    if (originalChrome)
      Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
    if (originalCrypto)
      Object.defineProperty(globalThis, "crypto", originalCrypto);
    else Reflect.deleteProperty(globalThis, "crypto");
  });

  it("freezes actual request inputs and completes the same inference without waiting for storage", async () => {
    const plan: IRankingPlan = {
      key: "all:1",
      signature: "public-signature",
      candidates: [
        {
          id: 2,
          url: "https://example.com/private-path",
        } as IRankingPlan["candidates"][number],
      ],
      state: {
        current: { title: "Current", domain: "example.com" },
        localTime: { hour: 10, weekday: 2 },
        recentVisits: [],
        candidates: [
          {
            id: "tab_2",
            title: "Original",
            domain: "example.com",
            recentRank: 1,
          },
        ],
      },
      criteria: { tab_2: "Original (example.com)" },
    };
    const id = startRankingInference({
      plan,
      provider: "jev",
      trigger: "popup_miss",
      startedAt: 100,
    });
    assert(id);
    assert.strictEqual(writes.length, 0);
    plan.criteria.tab_2 = "Changed";
    (plan.state as { candidates: { title: string }[] }).candidates[0].title =
      "Changed";
    const result = parseRankingResponse(
      { answers: { next_tab: { probabilities: { tab_2: 1 } } } },
      ["tab_2"]
    );
    finishRankingInference(id, {
      status: "succeeded",
      finishedAt: 120,
      elapsedMs: 20,
      result,
    });
    result.probabilities.tab_2 = 0;
    for (const task of tasks) await task(context);
    assert.strictEqual(writes[0].inferenceId, id);
    assert.strictEqual(writes[0].configRevision, 3);
    assert.deepStrictEqual(writes[0].criteriaSnapshot, {
      choices: { tab_2: "Original (example.com)" },
      tabKeys: { tab_2: "instance_2" },
    });
    assert.strictEqual(writes[0].stateSnapshot.candidates[0].title, "Original");
    assert(!JSON.stringify(writes).includes("private-path"));
    assert.strictEqual(completions[0].id, id);
    assert.deepStrictEqual(completions[0].acceptedProbabilities, { tab_2: 1 });
    assert.strictEqual(completions[0].resolvedModel, null);
  });

  it("contains synchronous telemetry failure and records only safe failure categories", async () => {
    finishRankingInference("inference", {
      status: "failed",
      finishedAt: 3,
      elapsedMs: 2,
      errorCode: "network",
      httpStatus: null,
    });
    await tasks[0](context);
    assert.strictEqual(completions[0].errorCode, "network");
    assert.strictEqual(completions[0].rawProbabilities, null);
    Object.assign(collection, {
      queueActivity: () => {
        throw new Error("storage unavailable");
      },
    });
    assert.strictEqual(
      startRankingInference({
        plan: {} as IRankingPlan,
        provider: "jev",
        trigger: "prefetch",
        startedAt: 1,
      }),
      null
    );
    assert.doesNotThrow(() =>
      finishRankingInference("inference", {
        status: "aborted",
        finishedAt: 3,
        elapsedMs: 2,
      })
    );
  });

  it("interrupts pending inferences through empty checkpoint pages without replaying requests", async () => {
    const after: (string | undefined)[] = [];
    const interrupted: unknown[] = [];
    Object.assign(context.services.repository, {
      getPendingPage: async (options: { predictionAfter?: string }) => {
        after.push(options.predictionAfter);
        return options.predictionAfter === undefined
          ? { predictions: [], nextPrediction: "checkpoint" }
          : {
              predictions: [{ inferenceId: "old-request" }],
              nextPrediction: null,
            };
      },
      interruptPending: async (_token: unknown, options: unknown) => {
        interrupted.push(options);
        return true;
      },
    });
    await interruptPendingInferences(context, "runtime_replaced");
    assert.deepStrictEqual(after, [undefined, "checkpoint"]);
    assert.deepStrictEqual(interrupted, [
      { inferenceIds: ["old-request"], reason: "runtime_replaced" },
    ]);
    assert.deepStrictEqual(writes, []);
    assert.deepStrictEqual(tasks, []);
  });
});
