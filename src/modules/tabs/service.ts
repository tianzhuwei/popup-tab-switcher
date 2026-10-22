import { SettingsService } from '../settings/service'
import TabRegistry from './tab-registry'
import { checkTab } from './check-tab'
import type { ITab } from './contracts'
import { TabRegistryFactory } from './tab-registry-factory'
import { IPinRecoveryState, PinRecovery } from './pin-recovery'
import { log } from '../../platform/logging/logger'

export class TabService {
  private static registryCache: TabRegistry | undefined

  private static registryInitialization: Promise<TabRegistry> | undefined

  private static pinRecovery: PinRecovery | undefined

  private static refreshTimeout: ReturnType<typeof setTimeout> | undefined

  private static refreshRevision = 0

  private static saveRequested = false

  private static saving: Promise<void> | undefined

  static async getTabRegistry(): Promise<TabRegistry> {
    if (TabService.registryCache) {
      return TabService.registryCache
    }
    if (!TabService.registryInitialization) {
      TabService.registryInitialization = Promise.all([
        SettingsService.getSettings(),
        getOpenTabState(),
        chrome.storage.local.get(['tabs', 'pinnedTabIds', 'pinRecovery']),
        getSessionInfo(),
      ])
        .then(([settings, { tabs: openTabs, activeTabId }, saved, session]) => {
          const savedTabs: ITab[] = saved.tabs || []
          const savedPins: number[] = saved.pinnedTabIds || []
          const savedRecovery: IPinRecoveryState | undefined = saved.pinRecovery
          const recovery = new PinRecovery(
            savedRecovery,
            savedTabs,
            savedPins,
            session.id,
            session.legacySameSession
          )
          const openIds = new Set(openTabs.map((tab) => tab.id))
          const pins = recovery.isSameSession()
            ? savedPins.filter((id) => openIds.has(id))
            : []
          const registry = TabRegistryFactory.create({
            numberOfTabsToShow: settings.numberOfTabsToShow,
            openTabs,
            savedTabs,
            activeTabId,
            pinnedTabIds: pins,
            onTabsUpdate: () => TabService.saveRegistry(),
            onPinnedUpdate: () => TabService.saveRegistry(),
          })
          TabService.pinRecovery = recovery
          TabService.registryCache = registry
          registry.restorePins(recovery.recover(openTabs, pins), true)
          TabService.saveRegistry()
          log(`[Registry initialized]`)
          return registry
        })
        .finally(() => {
          TabService.registryInitialization = undefined
        })
    }
    return TabService.registryInitialization
  }

  /** Layout reads are coalesced; this does not delay commands or initial opening. */
  static scheduleRegistryRefresh(): void {
    TabService.refreshRevision += 1
    if (TabService.refreshTimeout !== undefined)
      clearTimeout(TabService.refreshTimeout)
    TabService.refreshTimeout = setTimeout(() => {
      TabService.refreshTimeout = undefined
      TabService.refreshRegistry().catch((error) =>
        log('[Registry refresh failed]', error)
      )
    }, 250)
  }

  static cancelPinRecovery(tabId: number, closing = false): void {
    const tab = TabService.registryCache
      ?.getTabs()
      .find((item) => item.id === tabId)
    if (tab) {
      TabService.pinRecovery?.cancel(
        tab,
        TabService.registryCache!.getTabs(),
        closing
      )
      TabService.saveRegistry()
    }
    TabService.scheduleRegistryRefresh()
  }

  static async replaceTab(addedId: number, removedId: number): Promise<void> {
    TabService.refreshRevision += 1
    const registry = await TabService.getTabRegistry()
    const removed = registry.getTabs().find((tab) => tab.id === removedId)
    // Replace identity before the lookup so a concurrent removal targets this row.
    TabService.pinRecovery?.replace(removedId, addedId)
    if (removed) registry.replaceTab(removedId, { ...removed, id: addedId })
    try {
      registry.update(checkTab(await chrome.tabs.get(addedId)))
    } catch (error) {
      TabService.cancelPinRecovery(addedId, true)
      registry.remove(addedId)
      throw error
    } finally {
      TabService.scheduleRegistryRefresh()
    }
  }

  private static async refreshRegistry(): Promise<void> {
    const registry = await TabService.getTabRegistry()
    const revision = TabService.refreshRevision
    const { tabs } = await getOpenTabState()
    if (revision !== TabService.refreshRevision) {
      return
    }
    registry.refreshTabs(tabs)
    const availableIds = new Set(registry.getTabs().map((tab) => tab.id))
    const recovered =
      TabService.pinRecovery?.recover(
        tabs,
        registry.getPinnedTabIds(),
        availableIds
      ) || []
    registry.restorePins(recovered, true)
    TabService.saveRegistry()
  }

  /** Every write captures the latest live state and pending cohorts together. */
  private static saveRegistry(): void {
    TabService.saveRequested = true
    if (TabService.saving) {
      return
    }
    TabService.saving = Promise.resolve()
      .then(async () => {
        while (TabService.saveRequested) {
          TabService.saveRequested = false
          const registry = TabService.registryCache
          const recovery = TabService.pinRecovery
          if (!registry || !recovery) {
            continue
          }
          recovery.syncPinOrder(registry.getPinnedTabIds())
          try {
            await chrome.storage.local.set({
              tabs: registry.getTabs(),
              pinnedTabIds: registry.getPinnedTabIds(),
              pinRecovery: JSON.parse(
                JSON.stringify(recovery.state)
              ) as IPinRecoveryState,
            })
          } catch (error) {
            log('[Registry persistence failed]', error)
          }
        }
      })
      .finally(() => {
        TabService.saving = undefined
        if (TabService.saveRequested) {
          TabService.saveRegistry()
        }
      })
  }
}

async function getSessionInfo(): Promise<{
  id: string
  legacySameSession: boolean
}> {
  const fallback = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  try {
    const saved = await chrome.storage.session?.get([
      'tabRegistrySessionId',
      'tabRegistryInitialized',
    ])
    if (typeof saved?.tabRegistrySessionId === 'string') {
      return {
        id: saved.tabRegistrySessionId,
        legacySameSession: saved.tabRegistryInitialized === true,
      }
    }
    await chrome.storage.session?.set({ tabRegistrySessionId: fallback })
    return {
      id: fallback,
      legacySameSession: saved?.tabRegistryInitialized === true,
    }
  } catch (error) {
    log('[Registry session storage unavailable]', error)
  }
  return { id: fallback, legacySameSession: false }
}

async function getOpenTabState(): Promise<{
  tabs: ITab[]
  activeTabId: number | undefined
}> {
  const windows = await chrome.windows.getAll({ populate: true })
  return {
    tabs: windows.flatMap((window) => window.tabs || []).map(checkTab),
    activeTabId: windows
      .find((window) => window.focused)
      ?.tabs?.find((tab) => tab.active)?.id,
  }
}
