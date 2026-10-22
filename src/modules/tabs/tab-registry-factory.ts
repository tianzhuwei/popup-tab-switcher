import type { ITab } from './contracts'
import TabRegistry from './tab-registry'

interface ITabRegistryFactoryParams {
  openTabs: ITab[]
  savedTabs: ITab[]
  activeTabId?: number
  numberOfTabsToShow: number
  pinnedTabIds?: number[]
  onTabsUpdate?: (tabs: ITab[]) => void
  onPinnedUpdate?: (pinnedTabIds: number[]) => void
}

export class TabRegistryFactory {
  static create({
    numberOfTabsToShow,
    openTabs,
    savedTabs,
    activeTabId,
    pinnedTabIds = [],
    onTabsUpdate,
    onPinnedUpdate,
  }: ITabRegistryFactoryParams): TabRegistry {
    const tabs = TabRegistryFactory.sortTabs(openTabs, savedTabs, activeTabId)
    return new TabRegistry({
      tabs,
      numberOfTabsToShow,
      pinnedTabIds,
      onUpdate: onTabsUpdate,
      onPinnedUpdate,
    })
  }

  static sortTabs(
    openTabs: ITab[],
    savedTabs: ITab[],
    activeTabId?: number
  ): ITab[] {
    const openKeys = this.getCreationKeys(openTabs)
    const savedKeys = this.getCreationKeys(savedTabs)
    const unmatched = new Map(
      openTabs.map((tab) => [openKeys.get(tab.id)!, tab])
    )
    const restored: ITab[] = []
    for (const savedTab of savedTabs) {
      const key = savedKeys.get(savedTab.id)!
      const tab = unmatched.get(key)
      if (tab) {
        restored.push(tab)
        unmatched.delete(key)
      }
    }
    // Unmatched tabs retain their strip order; restored tabs retain saved MRU order.
    const tabs = [...unmatched.values(), ...restored]
    for (let i = tabs.length - 1; i >= 0; i -= 1) {
      if (
        activeTabId === undefined ? tabs[i].active : tabs[i].id === activeTabId
      ) {
        tabs.push(...tabs.splice(i, 1))
        break
      }
    }
    return tabs
  }

  /** Match duplicate URLs by creation order without rescanning/moving the array. */
  private static getCreationKeys(tabs: ITab[]): Map<number, string> {
    const keys = new Map<number, string>()
    const counts = new Map<string, number>()
    for (const tab of tabs.slice().sort((a, b) => a.id - b.id)) {
      const order = counts.get(tab.url) || 0
      keys.set(tab.id, `${order}:${tab.url}`)
      counts.set(tab.url, order + 1)
    }
    return keys
  }
}
