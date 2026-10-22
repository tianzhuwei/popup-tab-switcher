import type { ITab } from "../tabs/contracts";
import type { IRankingInput } from "./policy";

interface IOrderingTab {
  id?: number;
}

/** Fill only predicted slots; unknown candidates keep their existing positions. */
function rankSlots<T extends IOrderingTab>(
  tabs: T[],
  candidates: T[],
  isRanked: (tab: T) => boolean,
  probability: (tab: T) => number,
  compareVisits: (left: T, right: T) => number,
  sortFallback = false
): T[] {
  const slots = tabs.flatMap((tab, index) => (isRanked(tab) ? [index] : []));
  if (!slots.length)
    return sortFallback ? tabs.slice().sort(compareVisits) : tabs;
  const ranked = candidates
    .filter(isRanked)
    .sort(
      (left, right) =>
        probability(right) - probability(left) || compareVisits(left, right)
    );
  const result = tabs.slice();
  slots.forEach((slot, index) => {
    result[slot] = ranked[index];
  });
  return result;
}

/** Backend projection can promote candidates beyond the current visible limit. */
export function applyRanking(
  input: IRankingInput,
  probabilities: Record<string, number>
): ITab[] {
  const protectedIds = new Set([
    ...input.pinnedTabIds,
    input.activeTabId,
    input.previousTabId,
  ]);
  const probability = (tab: ITab) => probabilities[`tab_${tab.id}`];
  return rankSlots(
    input.visibleTabs,
    input.recentTabs,
    (tab) => !protectedIds.has(tab.id) && typeof probability(tab) === "number",
    probability,
    // Candidates already arrive in MRU order; stable sorting preserves ties.
    () => 0
  );
}

/** Local projection also restores the opening's slots after an optimistic unpin. */
export function orderPopupTabs<T extends IOrderingTab>(
  tabs: T[],
  pinnedTabIds: Set<number>,
  activeTabId: number | undefined,
  previousTabId: number | undefined,
  probabilities: Record<string, number>,
  visitRanks: Record<string, number>
): T[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const leading: T[] = [];
  const protectedIds = new Set<number>();
  for (const id of [...pinnedTabIds, activeTabId, previousTabId]) {
    const tab = id !== undefined ? byId.get(id) : undefined;
    if (tab && id !== undefined && !protectedIds.has(id)) {
      leading.push(tab);
      protectedIds.add(id);
    }
  }
  const ordinary = tabs.filter(
    (tab) => tab.id === undefined || !protectedIds.has(tab.id)
  );
  return [
    ...leading,
    ...rankSlots(
      ordinary,
      ordinary,
      (tab) => typeof probabilities[String(tab.id)] === "number",
      (tab) => probabilities[String(tab.id)],
      (left, right) =>
        (visitRanks[String(left.id)] ?? Number.MAX_SAFE_INTEGER) -
        (visitRanks[String(right.id)] ?? Number.MAX_SAFE_INTEGER),
      true
    ),
  ];
}
