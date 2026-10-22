import type { ITab } from "./contracts";

type Tab = chrome.tabs.Tab

export function checkTab(tab: Tab): ITab {
  if (!tab.id) {
    console.warn('The tab.id is empty', tab)
  }
  if (!tab.windowId) {
    console.warn('The tab.windowId is empty', tab)
  }
  if (!tab.url) {
    console.warn('The tab.url is empty', tab)
  }

  return tab as ITab
}
