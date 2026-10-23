import { applyRanking } from "./ordering";
import assert from "assert";
import type { ITab } from "../tabs/contracts";
import { parseRankingResponse } from "./model-client";
import { TabRelations } from "./tab-relations";
import {
  createRankingInput,
  createRankingPlan,
  decayCount,
  IRankingInput,
  RANKING_POLICY_VERSION,
} from "./policy";

function tab(id: number, url: string, title = `Tab ${id}`): ITab {
  return { id, url, title, windowId: 1, incognito: false } as ITab;
}

function input(tabs: ITab[], pinnedTabIds: number[] = []): IRankingInput {
  return {
    recentTabs: tabs,
    visibleTabs: tabs,
    pinnedTabIds,
    activeTabId: tabs[0]?.id,
    previousTabId: tabs[1]?.id,
    scope: "all",
  };
}

const ids = (tabs: ITab[]) => tabs.map((item) => item.id);

describe("smart ranking policy", () => {
  describe("applyRanking", () => {
    it("keeps private tabs without predictions in their original slots", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "http://localhost:3000"),
        tab(4, "https://c.com"),
        tab(5, "https://d.com"),
      ];
      const result = applyRanking(input(tabs), {
        tab_4: 0.2,
        tab_5: 0.8,
      });
      assert.deepStrictEqual(ids(result), [1, 2, 3, 5, 4]);
    });

    it("sorts candidates even when every probability is below 15%", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
        tab(4, "https://d.com"),
        tab(5, "https://e.com"),
      ];
      const result = applyRanking(input(tabs), {
        tab_3: 0.1,
        tab_4: 0.12,
        tab_5: 0.14,
      });
      assert.deepStrictEqual(ids(result), [1, 2, 5, 4, 3]);
    });

    it("sorts both high and low probabilities in descending order", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
        tab(4, "https://d.com"),
        tab(5, "https://e.com"),
      ];
      const result = applyRanking(input(tabs), {
        tab_3: 0.05,
        tab_4: 0.1,
        tab_5: 0.6,
      });
      assert.deepStrictEqual(ids(result), [1, 2, 5, 4, 3]);
    });

    it("uses visit order for equal probabilities, including zero", () => {
      const tabs = Array.from({ length: 6 }, (_, index) =>
        tab(index + 1, `https://site${index + 1}.com`)
      );
      const value = {
        ...input(tabs),
        visibleTabs: [...tabs.slice(0, 2), ...tabs.slice(2).reverse()],
      };
      const result = applyRanking(value, {
        tab_3: 0.1,
        tab_4: 0.1,
        tab_5: 0,
        tab_6: 0,
      });
      assert.deepStrictEqual(ids(result), [1, 2, 3, 4, 5, 6]);
    });

    it("leaves pinned tabs in place", () => {
      const tabs = [
        tab(9, "https://pinned.com"),
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
        tab(4, "https://d.com"),
      ];
      const value = { ...input(tabs, [9]), activeTabId: 1, previousTabId: 2 };
      const result = applyRanking(value, {
        tab_9: 0.9,
        tab_3: 0.2,
        tab_4: 0.7,
      });
      assert.deepStrictEqual(ids(result), [9, 1, 2, 4, 3]);
    });

    it("can bring a likely hidden tab into the visible rows", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
        tab(4, "https://d.com"),
      ];
      const value = { ...input(tabs), visibleTabs: tabs.slice(0, 3) };
      const result = applyRanking(value, { tab_3: 0.1, tab_4: 0.9 });
      assert.deepStrictEqual(ids(result), [1, 2, 4]);
    });
  });

  describe("createRankingPlan", () => {
    it("excludes all fixed roles before applying the candidate limit, while keeping context", () => {
      const tabs = Array.from({ length: 26 }, (_, index) =>
        tab(index + 1, `https://site${index + 1}.com`)
      );
      const value = input(tabs, [1, 2, 3, 4]);
      const before = JSON.stringify(value);
      const plan = createRankingPlan(value, new Map(), 0)!;
      assert.deepStrictEqual(
        ids(plan.candidates),
        Array.from({ length: 20 }, (_, index) => index + 5)
      );
      assert.deepStrictEqual(
        Object.keys(plan.criteria),
        plan.candidates.map((tab) => `tab_${tab.id}`)
      );
      const state = plan.state as {
        current: { domain: string };
        candidates: { id: string }[];
        recentVisits: { domain: string }[];
      };
      assert.deepStrictEqual(
        state.candidates.map((candidate) => candidate.id),
        Object.keys(plan.criteria)
      );
      assert.strictEqual(state.current.domain, "site1.com");
      assert.strictEqual(state.recentVisits[1].domain, "site2.com");
      assert.strictEqual(JSON.parse(plan.signature)[0], RANKING_POLICY_VERSION);
      assert.strictEqual(JSON.stringify(value), before);
    });

    it("does not plan a request when every eligible tab is in the fixed section", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
      ];
      assert.strictEqual(
        createRankingPlan(input(tabs, [3]), new Map(), 0),
        undefined
      );
    });

    it("updates the candidate pool when a tab moves into or out of the fixed section", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
        tab(4, "https://d.com"),
      ];
      const ordinary = createRankingPlan(input(tabs), new Map(), 0)!;
      const pinned = createRankingPlan(input(tabs, [3]), new Map(), 0)!;
      assert.deepStrictEqual(Object.keys(ordinary.criteria), [
        "tab_3",
        "tab_4",
      ]);
      assert.deepStrictEqual(Object.keys(pinned.criteria), ["tab_4"]);
      assert.notStrictEqual(ordinary.signature, pinned.signature);
      assert.strictEqual(
        createRankingPlan(input(tabs), new Map(), 0)!.signature,
        ordinary.signature
      );
    });

    it("keeps the signature stable when only titles change", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com", "Inbox"),
      ];
      const before = createRankingPlan(input(tabs), new Map(), 0)!;
      tabs[2] = tab(3, "https://c.com", "(3) Inbox");
      const after = createRankingPlan(input(tabs), new Map(), 0)!;
      assert.strictEqual(before.signature, after.signature);
    });

    it("exposes tab-specific evidence for pages on the same domain without sending URLs", () => {
      const tabs = [
        tab(1, "https://example.com/current?private=one"),
        tab(4, "https://previous.com"),
        tab(2, "https://example.com/issue?private=two"),
        tab(3, "https://example.com/pull?private=three"),
      ];
      const relations = new TabRelations();
      relations.restore(undefined, [
        tabs[0],
        tabs[1],
        { ...tabs[2], openerTabId: 1 },
        tabs[3],
      ]);
      relations.recordVisit(tabs[0], 1000);
      relations.recordVisit(tabs[2], 2000);
      relations.recordVisit(tabs[0], 3000);
      const plan = createRankingPlan(input(tabs), new Map(), 3000, relations)!;
      const state = plan.state as {
        candidates: {
          id: string;
          relationshipToCurrent: string;
          tabVisits: number;
          transitionsFromCurrentTab: number;
        }[];
      };
      const child = state.candidates.find(
        (candidate) => candidate.id === "tab_2"
      )!;
      const unrelated = state.candidates.find(
        (candidate) => candidate.id === "tab_3"
      )!;
      assert.strictEqual(child.relationshipToCurrent, "child");
      assert.strictEqual(child.tabVisits, 1);
      assert.strictEqual(child.transitionsFromCurrentTab, 1);
      assert.strictEqual(unrelated.relationshipToCurrent, "unknown");
      assert.strictEqual(unrelated.tabVisits, 0);
      const payload = JSON.stringify({
        state: plan.state,
        criteria: plan.criteria,
      });
      assert.ok(!payload.includes("private="));
      assert.ok(!payload.includes("/issue"));
    });

    it("includes an older related tab in the bounded candidate shortlist", () => {
      const tabs = Array.from({ length: 30 }, (_, index) =>
        tab(index + 1, `https://example.com/${index + 1}`)
      );
      const relations = new TabRelations();
      relations.restore(
        undefined,
        tabs.map((item) =>
          item.id === 30 ? { ...item, openerTabId: 1 } : item
        )
      );
      const plan = createRankingPlan(input(tabs), new Map(), 1000, relations)!;
      assert.strictEqual(plan.candidates.length, 20);
      assert.ok(plan.candidates.some((candidate) => candidate.id === 30));
    });

    it("invalidates cached plans when tab evidence changes but ignores title-only updates", () => {
      const tabs = [
        tab(1, "https://a.com"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
      ];
      const relations = new TabRelations();
      relations.restore(undefined, tabs);
      const before = createRankingPlan(
        input(tabs),
        new Map(),
        1000,
        relations
      )!;
      relations.recordVisit(tabs[0], 1000);
      relations.recordVisit(tabs[1], 1000);
      const after = createRankingPlan(input(tabs), new Map(), 1000, relations)!;
      assert.notStrictEqual(before.signature, after.signature);
      relations.update({ ...tabs[1], title: "(3) Inbox" });
      assert.strictEqual(
        after.signature,
        createRankingPlan(input(tabs), new Map(), 1000, relations)!.signature
      );
    });

    it("still plans when the current page is private", () => {
      const tabs = [
        tab(1, "http://localhost:3000"),
        tab(2, "https://b.com"),
        tab(3, "https://c.com"),
      ];
      const plan = createRankingPlan(input(tabs), new Map(), 0);
      assert.deepStrictEqual(Object.keys(plan!.criteria), ["tab_3"]);
    });
  });

  it("decays usage counts with a two-week half-life", () => {
    const twoWeeks = 14 * 24 * 60 * 60_000;
    assert.strictEqual(decayCount(8, 0, twoWeeks), 4);
  });

  it("builds identical popup and prefetch input from the registry", () => {
    const tabs = [tab(1, "https://a.com"), tab(2, "https://b.com")];
    const registry = {
      getTabs: () => tabs.slice(),
      getTabsToShow: () => tabs.slice().reverse(),
      getPinnedTabIds: () => [],
    };
    const value = createRankingInput(registry, true, 1);
    assert.strictEqual(value.activeTabId, 2);
    assert.strictEqual(value.previousTabId, 1);
  });
});

describe("parseRankingResponse", () => {
  const response = (probabilities: Record<string, unknown>) => ({
    answers: {
      next_tab: {
        type: "choice",
        choice: "tab_1",
        confidence: 0.7,
        probabilities,
      },
    },
  });

  it("fills omitted candidates with zero and renormalizes", () => {
    const result = parseRankingResponse(response({ tab_1: 0.6, tab_2: 0.38 }), [
      "tab_1",
      "tab_2",
      "tab_3",
    ]);
    assert.strictEqual(result.probabilities.tab_3, 0);
    const sum = Object.values(result.probabilities).reduce((a, b) => a + b);
    assert.ok(Math.abs(sum - 1) < 1e-9);
  });

  it("ignores unknown keys", () => {
    const result = parseRankingResponse(
      response({ tab_1: 0.5, tab_2: 0.5, other: 0.1 }),
      ["tab_1", "tab_2"]
    );
    assert.deepStrictEqual(Object.keys(result.probabilities), [
      "tab_1",
      "tab_2",
    ]);
  });

  it("rejects far-off totals and invalid values", () => {
    assert.throws(() =>
      parseRankingResponse(response({ tab_1: 0.3 }), ["tab_1", "tab_2"])
    );
    assert.throws(() =>
      parseRankingResponse(response({ tab_1: "high" }), ["tab_1"])
    );
  });

  it("keeps supplied probabilities distinct from normalized and omitted values", () => {
    const result = parseRankingResponse(
      response({ tab_1: 0.6, tab_2: 0.38, other: 0.02 }),
      ["tab_1", "tab_2", "tab_3"]
    );
    assert.deepStrictEqual(result.diagnostics.rawProbabilities, {
      tab_1: 0.6,
      tab_2: 0.38,
    });
    assert.strictEqual(result.probabilities.tab_1, 0.6 / 0.98);
    assert.strictEqual(result.probabilities.tab_3, 0);
    assert.strictEqual(result.confidence, 0.7);
    assert.strictEqual(
      result.diagnostics.probabilityTransform,
      "rounding_normalized"
    );
  });

  it("extracts only bounded provider metadata and preserves unknowns as null", () => {
    const result = parseRankingResponse(
      {
        ...response({ tab_1: 1 }),
        model: "resolved-model-1",
        request_id: "request-1",
        usage: { input_tokens: 0, private_field: "not retained" },
        latency_ms: 12,
        secret: "not retained",
      },
      ["tab_1"]
    );
    assert.deepStrictEqual(result.diagnostics, {
      rawProbabilities: { tab_1: 1 },
      probabilityTransform: "none",
      httpStatus: null,
      providerRequestId: "request-1",
      resolvedModel: "resolved-model-1",
      inputTokens: 0,
      providerLatencyMs: 12,
    });
    const invalid = parseRankingResponse(
      {
        ...response({ tab_1: 1 }),
        model: "https://example.com/private",
        request_id: "a".repeat(129),
        usage: { input_tokens: -1 },
      },
      ["tab_1"]
    );
    assert.strictEqual(invalid.diagnostics.resolvedModel, null);
    assert.strictEqual(invalid.diagnostics.providerRequestId, null);
    assert.strictEqual(invalid.diagnostics.inputTokens, null);
    assert.strictEqual(invalid.diagnostics.providerLatencyMs, null);
  });
});
