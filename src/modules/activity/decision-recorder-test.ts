import assert from "assert";
import { webcrypto } from "crypto";
import "fake-indexeddb/auto";
import { DecisionRecorder } from "./decision-recorder";
import { ActivityRepository } from "./repository";
import { ActivityRuntime } from "./runtime";
import { ActivityIdentity } from "./identity";
import type { IActivityContext } from "./collection";
import type { IActivityControl, IInferenceRecord } from "./contracts";
import type { ITab } from "../tabs/contracts";
import { createRankingPlan } from "../ranking/policy";
import type {
  IDecisionContext,
  IDecisionReceipt,
  ISelectionTrace,
  ITraceAttempt,
} from "./trace-contracts";

let databaseSequence = 0;
const NOW = 1_100_000_000_000;
const versions = {
  extensionVersion: "20261022.3",
  featureVersion: "legacy-v1",
  policyVersion: "probability-mru-v1",
  questionVersion: "next-tab-v1",
  identityVersion: "1",
};

describe("Decision recording and action boundaries", () => {
  let repository: ActivityRepository;
  let context: IActivityContext;
  let control: IActivityControl;
  let recorder: DecisionRecorder;
  let enabled: boolean;
  let generation: number;
  let pending: Promise<unknown>;
  let journal: unknown;
  let cryptoDescriptor: PropertyDescriptor | undefined;
  let now: number;
  const sender = {
    id: "extension",
    frameId: 0,
    documentId: "document",
    tab: {
      id: 1,
      windowId: 2,
      active: true,
      incognito: false,
      url: "https://owner.example/topic",
    },
  } as chrome.runtime.MessageSender;

  before(() => {
    cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
  });
  after(() => {
    if (cryptoDescriptor)
      Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
    else Reflect.deleteProperty(globalThis, "crypto");
  });
  afterEach(async () => {
    await pending;
    recorder.invalidateBoundary();
    repository.close();
  });

  function request<T>(
    task: (ctx: IActivityContext) => Promise<T>
  ): Promise<T | null> {
    if (!enabled) return Promise.resolve(null);
    const operation = pending.then(async () =>
      task({ ...context, control: await repository.getControl() })
    );
    pending = operation.catch(() => {});
    return operation;
  }
  function create(
    options: Partial<ConstructorParameters<typeof DecisionRecorder>[0]> = {}
  ) {
    return new DecisionRecorder({
      request,
      queue: (task) => {
        void request(task);
      },
      generation: () => generation,
      token: () => (enabled ? control : null),
      enabled: () => enabled,
      extensionId: () => "extension",
      now: () => now,
      versions: () => versions,
      getJournal: async () => journal,
      setJournal: async (entries) => {
        journal = JSON.parse(JSON.stringify({ recordVersion: 1, entries }));
      },
      probe: async () => ({
        decisionId: "decision",
        producerId: "producer",
        isOpen: true,
        displayRevision: 0,
        token: control,
      }),
      ...options,
    });
  }
  beforeEach(async () => {
    enabled = true;
    now = NOW;
    generation = 1;
    pending = Promise.resolve();
    journal = undefined;
    repository = new ActivityRepository({
      name: `decision-test-${databaseSequence++}`,
      now: () => NOW,
    });
    control = await repository.setCollectionEnabled(true);
    const state: Record<string, unknown> = {};
    const runtime = new ActivityRuntime(repository, {
      get: async (key) => ({ [key]: state[key] }),
      set: async (value) => {
        Object.assign(state, value);
      },
    });
    const session = await runtime.initialize(control);
    assert(session);
    context = {
      services: {
        repository,
        runtime,
        identity: new ActivityIdentity(repository),
      },
      control,
      session,
      generation,
      configRevision: 0,
    };
    recorder = create();
  });
  const attempt = (decisionId = "decision"): ITraceAttempt => ({
    decisionId,
    producerId: "producer",
    eventId: `attempt-${decisionId}`,
    producerSeq: 0,
    occurredAt: NOW,
    trigger: "shortcut",
  });
  function snapshot(): IDecisionContext {
    const first = {
      id: 1,
      windowId: 2,
      url: "https://owner.example/topic",
      title: "Owner",
    } as ITab;
    const second = {
      id: 2,
      windowId: 2,
      url: "https://candidate.example/topic?private=not-persisted",
      title: "Candidate",
    } as ITab;
    return {
      input: {
        recentTabs: [first, second],
        visibleTabs: [first, second],
        pinnedTabIds: [],
        activeTabId: 1,
        previousTabId: 2,
        scope: "all",
      },
      rankingTrace: { inferenceId: null, source: "none", cacheAgeMs: null },
      tabProbabilities: {},
      tabVisitRanks: { "1": 0, "2": 1 },
      allWindows: true,
      windowId: 2,
    };
  }
  async function open(decisionId = "decision") {
    const binding = await recorder.beginDecision(attempt(decisionId), sender);
    assert(binding);
    assert.deepStrictEqual(Object.keys(binding).sort(), [
      "collectionRevision",
      "dataEpoch",
      "decisionId",
    ]);
    recorder.captureDecisionContext(decisionId, sender, snapshot());
    await pending;
    return binding;
  }
  function presentation(decisionId = "decision"): IDecisionReceipt {
    return {
      decisionId,
      producerId: "producer",
      eventId: `presentation-${decisionId}`,
      producerSeq: 1,
      occurredAt: NOW + 1,
      elapsedMs: 1,
      token: control,
      kind: "presentation",
      displayRevision: 0,
      reason: "initial",
      orderedTabIds: [1, 2],
      selectedTabId: 2,
      protectedReasonsByTab: { "1": ["current"], "2": ["previous"] },
      displayProbabilities: {},
      rankingTrace: { inferenceId: null, source: "none", cacheAgeMs: null },
      renderedCount: 2,
      listTruncated: false,
    };
  }
  function selection(): ISelectionTrace {
    return {
      decisionId: "decision",
      producerId: "producer",
      eventId: "selection",
      producerSeq: 3,
      occurredAt: NOW + 3,
      elapsedMs: 3,
      token: control,
      actionId: "action",
      targetTabId: 2,
      confirmationMethod: "space",
      displayRevision: 0,
      displayedIndex: 1,
      keyboardSteps: 1,
      pointerSelections: 0,
      scrollEvents: 0,
    };
  }

  it("accepts the hold trigger without recording it as a pinch", async () => {
    const binding = await recorder.beginDecision(
      { ...attempt(), trigger: "hold" },
      sender
    );
    assert(binding);
    await pending;
    const record = await repository.get("decisions", "decision");
    assert.strictEqual(record?.trigger, "hold");
  });

  it("validates owner/frame/token while allowing same-document address changes", async () => {
    assert.strictEqual(
      await recorder.beginDecision(attempt(), { ...sender, id: "other" }),
      null
    );
    assert.strictEqual(
      await recorder.beginDecision(attempt(), { ...sender, frameId: 1 }),
      null
    );
    await open();
    assert.strictEqual(
      await recorder.receiveDecisionEvent(presentation(), {
        ...sender,
        documentId: "other-document",
      }),
      false
    );
    assert.strictEqual(
      await recorder.receiveDecisionEvent(
        { ...presentation(), token: { ...control, dataEpoch: "old" } },
        sender
      ),
      false
    );
    assert.strictEqual(
      await recorder.receiveDecisionEvent(presentation(), {
        ...sender,
        url: "https://owner.example/new-spa-address",
      }),
      true
    );
    const record = await repository.get("presentations", ["decision", 0]);
    assert.strictEqual(record?.orderedTabKeys.length, 2);
    assert(
      !JSON.stringify(await repository.get("decisions", "decision")).includes(
        "?private="
      )
    );
  });

  it("records telemetry before SWITCH_TAB without suppressing its first external action", async () => {
    await open();
    assert(await recorder.receiveDecisionEvent(presentation(), sender));
    const trace = selection();
    assert(
      await recorder.receiveDecisionEvent(
        { ...trace, kind: "selection" },
        sender
      )
    );
    assert.deepStrictEqual(recorder.armDecisionSelection(trace, sender, 2), {
      actionId: "action",
      execute: true,
    });
    assert.deepStrictEqual(recorder.armDecisionSelection(trace, sender, 2), {
      actionId: "action",
      execute: false,
    });
    assert.strictEqual(
      recorder.armDecisionSelection(
        { ...trace, actionId: "changed" },
        sender,
        2
      ),
      null
    );
    assert.strictEqual(
      recorder.armDecisionSelection({ ...trace, targetTabId: 1 }, sender, 1),
      null
    );
    assert.deepStrictEqual(recorder.observeDecisionActivation(2, NOW + 4), {
      decisionId: "decision",
      actionId: "action",
    });
    recorder.completeDecisionSelection("action", {
      success: true,
      alreadyCurrent: false,
    });
    await pending;
    const outcome = await repository.get("outcomes", "decision");
    assert.strictEqual(outcome?.kind, "selection");
    assert.strictEqual(outcome?.activationStatus, "observed");
    assert(
      await recorder.receiveDecisionEvent(
        {
          decisionId: "decision",
          producerId: "producer",
          eventId: "late-blur",
          producerSeq: 4,
          occurredAt: NOW + 5,
          elapsedMs: 5,
          token: control,
          kind: "ended",
          outcome: "cancelled",
          reason: "blur",
          displayRevision: 0,
          keyboardSteps: 1,
          pointerSelections: 0,
          scrollEvents: 0,
        },
        sender
      )
    );
    assert.strictEqual(
      (await repository.get("outcomes", "decision"))?.kind,
      "selection"
    );
  });

  it("keeps API success pending until observed activation", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    const trace = selection();
    recorder.armDecisionSelection(trace, sender, 2);
    recorder.completeDecisionSelection("action", {
      success: true,
      alreadyCurrent: false,
    });
    await pending;
    assert.strictEqual(
      (await repository.get("outcomes", "decision"))?.activationStatus,
      "pending"
    );
    recorder.observeDecisionActivation(2, NOW + 10);
    await pending;
    assert.strictEqual(
      (await repository.get("outcomes", "decision"))?.activationStatus,
      "observed"
    );
  });

  it("observes a confirmation after a long idle and preserves that fact if the API later fails", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    now += 60_000;
    const trace = { ...selection(), occurredAt: now, elapsedMs: 60_000 };
    assert.deepStrictEqual(recorder.armDecisionSelection(trace, sender, 2), {
      actionId: "action",
      execute: true,
    });
    assert(recorder.observeDecisionActivation(2, now + 1));
    await pending;
    assert.strictEqual(
      (await repository.get("outcomes", "decision"))?.activationStatus,
      "observed"
    );
    recorder.completeDecisionSelection("action", {
      success: false,
      alreadyCurrent: false,
    });
    await pending;
    const outcome = await repository.get("outcomes", "decision");
    assert.strictEqual(outcome?.activationStatus, "observed");
    assert.strictEqual(outcome?.trainingEligibility, "excluded");
    assert(outcome?.exclusionReasons.includes("api_failed_after_observation"));
  });

  it("keeps already-current confirmation as a fact without labeling a switch", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    const trace = { ...selection(), targetTabId: 1, displayedIndex: 0 };
    recorder.armDecisionSelection(trace, sender, 1);
    recorder.completeDecisionSelection("action", {
      success: true,
      alreadyCurrent: true,
    });
    await pending;
    const outcome = await repository.get("outcomes", "decision");
    assert.strictEqual(outcome?.activationStatus, "already_current");
    assert.strictEqual(outcome?.trainingEligibility, "excluded");
    assert(outcome?.exclusionReasons.includes("already_current"));
  });

  it("excludes private targets and hides their metadata while retaining explicit selection", async () => {
    await recorder.beginDecision(attempt(), sender);
    const input = snapshot();
    input.input.recentTabs[1].url = "http://intranet.local/private";
    input.input.recentTabs[1].title = "PRIVATE TITLE";
    recorder.captureDecisionContext("decision", sender, input);
    await pending;
    await recorder.receiveDecisionEvent(presentation(), sender);
    recorder.armDecisionSelection(selection(), sender, 2);
    recorder.observeDecisionActivation(2, NOW + 4);
    recorder.completeDecisionSelection("action", {
      success: true,
      alreadyCurrent: false,
    });
    await pending;
    const outcome = await repository.get("outcomes", "decision");
    assert.strictEqual(outcome?.kind, "selection");
    assert.strictEqual(outcome?.trainingEligibility, "excluded");
    assert(outcome?.exclusionReasons.includes("ineligible_target"));
    assert(
      !JSON.stringify(await repository.get("decisions", "decision")).includes(
        "PRIVATE TITLE"
      )
    );
  });

  it("persists locks and grouping without ending the opening", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    assert(
      await recorder.receiveDecisionEvent(
        {
          decisionId: "decision",
          producerId: "producer",
          eventId: "lock",
          producerSeq: 2,
          occurredAt: NOW + 2,
          elapsedMs: 2,
          token: control,
          kind: "lock",
          displayRevision: 0,
          reason: "keyboard",
        },
        sender
      )
    );
    assert.strictEqual(
      (await repository.get("presentations", ["decision", 0]))?.lockReason,
      "keyboard"
    );
    assert(
      await recorder.receiveDecisionEvent(
        {
          decisionId: "decision",
          producerId: "producer",
          eventId: "group",
          producerSeq: 3,
          occurredAt: NOW + 3,
          elapsedMs: 3,
          token: control,
          kind: "action",
          action: "grouping",
          succeeded: true,
        },
        sender
      )
    );
    assert.strictEqual(await repository.get("outcomes", "decision"), undefined);
    assert.strictEqual(
      (await repository.get("decisions", "decision"))?.state,
      "open"
    );
  });

  it("retains early request links through context freeze and never downgrades applied evidence", async () => {
    const prediction: IInferenceRecord = {
      recordVersion: 1,
      dataEpoch: control.dataEpoch,
      collectionRevision: control.collectionRevision,
      createdAt: NOW,
      inferenceId: "inference",
      source: "remote",
      trigger: "popup_miss",
      provider: "jev",
      requestedModel: "jev-latest",
      resolvedModel: null,
      providerRequestId: null,
      configRevision: 0,
      contextKey: "all-1",
      signature: "signature",
      versions,
      startedAt: NOW,
      finishedAt: null,
      elapsedMs: null,
      stateSnapshot: {
        current: { title: "Owner", domain: "owner.example" },
        localTime: { hour: 1, weekday: 1 },
        recentVisits: [],
        candidates: [],
      },
      criteriaSnapshot: { choices: {}, tabKeys: {} },
      status: "pending",
      errorCode: null,
      httpStatus: null,
      rawProbabilities: null,
      acceptedProbabilities: null,
      probabilityTransform: "none",
      confidence: null,
      inputTokens: null,
      providerLatencyMs: null,
    };
    await repository.write(control, { predictions: [prediction] });
    const trace = {
      inferenceId: "inference",
      source: "remote" as const,
      cacheAgeMs: 0,
    };
    recorder.recordDecisionInference("decision", trace, "requested");
    await open();
    assert.strictEqual(
      (await repository.get("decisions", "decision"))?.inferenceLinks[0]
        ?.status,
      "requested"
    );
    const shown = presentation();
    assert(shown.kind === "presentation");
    shown.rankingTrace = trace;
    assert(await recorder.receiveDecisionEvent(shown, sender));
    recorder.recordDecisionInference(
      "decision",
      trace,
      "not_applied",
      "locked"
    );
    recorder.recordDecisionInference("decision", trace, "requested");
    await pending;
    assert.strictEqual(
      (await repository.get("decisions", "decision"))?.inferenceLinks[0]
        ?.status,
      "applied"
    );
  });

  it("records the fixed section as excluded while retaining its real decision candidates", async () => {
    await recorder.beginDecision(attempt(), sender);
    const value = snapshot();
    const ordinary = { ...value.input.recentTabs[1], id: 3, title: "Ordinary" };
    const pinned = { ...ordinary, id: 4, title: "Pinned" };
    value.input.recentTabs.push(ordinary, pinned);
    value.input.visibleTabs.push(ordinary, pinned);
    value.input.pinnedTabIds = [4];
    value.plan = createRankingPlan(value.input, new Map(), NOW);
    recorder.captureDecisionContext("decision", sender, value);
    await pending;
    const candidates = (await repository.get("decisions", "decision"))!
      .candidates;
    assert.strictEqual(candidates.length, 4);
    for (const candidate of candidates) {
      const isOrdinary = candidate.title === "Ordinary";
      assert.strictEqual(candidate.eligibleForPrediction, isOrdinary);
      assert.strictEqual(
        candidate.eligibilityReason,
        isOrdinary ? "eligible" : "excluded"
      );
      assert.strictEqual(candidate.includedInModel, isOrdinary);
      assert.strictEqual(candidate.criterionId, isOrdinary ? "tab_3" : null);
    }
  });

  it("freezes only needed tab fields before queued work and ignores favicon payloads", async () => {
    await recorder.beginDecision(attempt(), sender);
    const input = snapshot();
    Object.defineProperty(input.input.recentTabs[1], "favIconUrl", {
      enumerable: true,
      get: () => {
        throw new Error("unused favicon payload");
      },
    });
    recorder.captureDecisionContext("decision", sender, input);
    input.input.recentTabs[1].title = "Changed later";
    await pending;
    const record = await repository.get("decisions", "decision");
    assert(
      record?.candidates.some((candidate) => candidate.title === "Candidate")
    );
    assert(
      !record?.candidates.some(
        (candidate) => candidate.title === "Changed later"
      )
    );
  });

  it("does not retain disabled attempts and strips unknown journal payload fields", async () => {
    enabled = false;
    for (let index = 0; index < 80; index++) {
      assert.strictEqual(
        await recorder.beginDecision(attempt(`disabled-${index}`), sender),
        null
      );
      recorder.captureDecisionContext(`disabled-${index}`, sender, snapshot());
    }
    enabled = true;
    await recorder.beginDecision(
      Object.assign(attempt(), {
        apiKey: "DO_NOT_KEEP",
        url: "https://secret.example/path",
      }),
      sender
    );
    recorder.captureDecisionContext("decision", sender, snapshot());
    await pending;
    recorder.armDecisionSelection(
      Object.assign(selection(), {
        rawTab: { url: "https://secret.example/path" },
      }),
      sender,
      2
    );
    await pending;
    assert(!JSON.stringify(journal).includes("DO_NOT_KEEP"));
    assert(!JSON.stringify(journal).includes("secret.example"));
    assert(!JSON.stringify(journal).includes("rawTab"));
  });

  it("recovers the exact live opening and marks a missing owner interrupted", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    const recovered = create();
    await recovered.recoverDecisionRecords(context);
    assert.strictEqual(
      (await repository.get("decisions", "decision"))?.state,
      "open"
    );
    assert(
      await recovered.receiveDecisionEvent(
        {
          decisionId: "decision",
          producerId: "producer",
          eventId: "after-recovery-lock",
          producerSeq: 2,
          occurredAt: NOW + 3,
          elapsedMs: 3,
          token: control,
          kind: "lock",
          displayRevision: 0,
          reason: "scroll",
        },
        sender
      )
    );
    const missing = create({
      probe: async () => ({
        decisionId: null,
        producerId: "producer",
        isOpen: false,
        displayRevision: null,
        token: control,
      }),
    });
    await missing.recoverDecisionRecords(context);
    assert.strictEqual(
      (await repository.get("decisions", "decision"))?.state,
      "interrupted"
    );
    assert.strictEqual(
      (await repository.get("outcomes", "decision"))?.kind,
      "interrupted"
    );
    recovered.invalidateBoundary();
    missing.invalidateBoundary();
  });

  it("pause pages persisted decisions and changes pending selections to unknown", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    recorder.armDecisionSelection(selection(), sender, 2);
    await pending;
    enabled = false;
    generation++;
    control = await repository.setCollectionEnabled(false);
    await recorder.interruptDecisionRecords({
      ...context,
      control,
      generation,
    });
    const outcome = await repository.get("outcomes", "decision");
    assert.strictEqual(outcome?.kind, "selection");
    assert.strictEqual(outcome?.activationStatus, "unknown");
    assert.strictEqual(outcome?.trainingEligibility, "excluded");
    assert.strictEqual(
      (await repository.get("decisions", "decision"))?.state,
      "ended"
    );
  });

  it("closing an owner interrupts an unconfirmed opening without replacing a confirmed intent", async () => {
    await open();
    await recorder.receiveDecisionEvent(presentation(), sender);
    recorder.interruptDecisionOwner(1);
    await pending;
    assert.strictEqual(
      (await repository.get("outcomes", "decision"))?.kind,
      "interrupted"
    );
  });
});
