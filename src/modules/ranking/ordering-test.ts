import assert from "assert";
import { applyRanking, orderPopupTabs } from "./ordering";
import type { ITab } from "../tabs/contracts";
import TabRegistry from "../tabs/tab-registry";
import { createRankingInput } from "./policy";

const tabs = (ids: number[]) =>
  ids.map(
    (id) => ({ id, windowId: 1, url: `https://example.com/${id}` } as ITab)
  );
const ids = (items: ITab[]) => items.map((tab) => tab.id);

describe("shared popup ordering", () => {
  it("keeps pins first in pinning order across visits, predictions and repinning", () => {
    const registry = new TabRegistry({ tabs: tabs([1, 2, 3, 4, 5, 6]) });
    registry.togglePin(3);
    registry.togglePin(1);
    registry.togglePin(4);
    const predictions: Record<string, number>[] = [
      {},
      { tab_5: 0.9, tab_6: 0.1 },
    ];
    for (const activeId of [6, 1, 4, 3, 2]) {
      registry.setActive(activeId);
      const input = createRankingInput(registry, true);
      for (const probabilities of predictions) {
        const result = orderPopupTabs(
          applyRanking(input, probabilities),
          new Set(input.pinnedTabIds),
          input.activeTabId,
          input.previousTabId,
          Object.fromEntries(
            Object.entries(probabilities).map(([key, value]) => [
              key.slice(4),
              value,
            ])
          ),
          Object.fromEntries(
            input.recentTabs.map((tab, index) => [tab.id, index])
          )
        );
        assert.deepStrictEqual(ids(result).slice(0, 3), [3, 1, 4]);
        assert.strictEqual(
          result.filter((tab) => tab.id === activeId).length,
          1
        );
      }
    }
    registry.togglePin(1);
    registry.togglePin(1);
    assert.deepStrictEqual(
      ids(registry.getTabsToShow()).slice(0, 3),
      [3, 4, 1]
    );
  });

  it("keeps protected order and unknown slots while sorting ties and zeros by visits", () => {
    const original = tabs([1, 2, 3, 4, 5, 6, 7]);
    const probabilities = { 1: 0.99, 2: 0.01, 4: 0, 5: 0.2, 6: 0.2, 7: 0 };
    const before = JSON.stringify({ original, probabilities });
    const result = orderPopupTabs(
      original,
      new Set([2, 1]),
      1,
      2,
      probabilities,
      { 1: 0, 2: 1, 3: 2, 6: 3, 5: 4, 7: 5, 4: 6 }
    );
    assert.deepStrictEqual(ids(result), [2, 1, 3, 6, 5, 7, 4]);
    assert.strictEqual(JSON.stringify({ original, probabilities }), before);
  });

  it("promotes a hidden prediction without displacing an unknown or protected candidate", () => {
    const recent = tabs([1, 2, 3, 4, 5, 6]);
    const result = applyRanking(
      {
        recentTabs: recent,
        visibleTabs: recent.slice(0, 5),
        pinnedTabIds: [2],
        activeTabId: 1,
        previousTabId: 2,
        scope: "all",
      },
      { tab_2: 0.99, tab_4: 0.1, tab_5: 0.2, tab_6: 0.7 }
    );
    const displayed = orderPopupTabs(
      result,
      new Set([2]),
      1,
      2,
      { 2: 0.99, 5: 0.2, 6: 0.7 },
      { 1: 0, 2: 1, 3: 2, 5: 4, 6: 5 }
    );
    assert.deepStrictEqual(ids(displayed), [2, 1, 3, 6, 5]);
  });

  it("restores the same opening order after pinning and unpinning", () => {
    const opening = tabs([1, 2, 3, 5, 4]);
    const ranks = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4 };
    const probabilities = { 4: 0.1, 5: 0.9 };
    assert.deepStrictEqual(
      ids(orderPopupTabs(opening, new Set([4]), 1, 2, probabilities, ranks)),
      [4, 1, 2, 3, 5]
    );
    assert.deepStrictEqual(
      ids(orderPopupTabs(opening, new Set(), 1, 2, probabilities, ranks)),
      [1, 2, 3, 5, 4]
    );
  });

  it("uses MRU without predictions and does not manufacture missing probabilities", () => {
    const probabilities = {};
    const result = orderPopupTabs(
      tabs([3, 5, 4, 2, 1]),
      new Set(),
      1,
      2,
      probabilities,
      { 3: 2, 4: 3, 5: 4 }
    );
    assert.deepStrictEqual(ids(result), [1, 2, 3, 4, 5]);
    assert.deepStrictEqual(probabilities, {});
  });
});
