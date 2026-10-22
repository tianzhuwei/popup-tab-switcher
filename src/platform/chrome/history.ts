/** Chrome navigation history. This adapter never requests permissions or writes history. */
export interface IChromeHistoryVisit extends chrome.history.VisitItem {
  // Added in Chrome 115; the pinned Chrome declarations predate this field.
  isLocal?: boolean;
}

export interface IChromeHistoryAdapter {
  hasPermission(): Promise<boolean>;
  search(
    query: chrome.history.HistoryQuery
  ): Promise<chrome.history.HistoryItem[]>;
  getVisits(url: string): Promise<IChromeHistoryVisit[]>;
  onVisited(listener: (item: chrome.history.HistoryItem) => void): () => void;
  onRemoved(
    listener: (result: chrome.history.RemovedResult) => void
  ): () => void;
  onPermissionRemoved(listener: () => void): () => void;
}

export function createChromeHistoryAdapter(): IChromeHistoryAdapter {
  return {
    hasPermission: () =>
      chrome.permissions.contains({ permissions: ["history"] }),
    search: (query) => chrome.history.search(query),
    getVisits: (url) => chrome.history.getVisits({ url }),
    onVisited: (listener) => {
      chrome.history.onVisited.addListener(listener);
      return () => chrome.history.onVisited.removeListener(listener);
    },
    onRemoved: (listener) => {
      chrome.history.onVisitRemoved.addListener(listener);
      return () => chrome.history.onVisitRemoved.removeListener(listener);
    },
    onPermissionRemoved: (listener) => {
      const removed = (permissions: chrome.permissions.Permissions) => {
        if (permissions.permissions?.includes("history")) listener();
      };
      // Older Chrome typings omit removeListener on this standard event.
      const event = chrome.permissions.onRemoved as chrome.events.Event<
        typeof removed
      >;
      event.addListener(removed);
      return () => event.removeListener(removed);
    },
  };
}
