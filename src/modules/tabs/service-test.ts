import assert from 'assert'
import { TabService } from './service'
import { SettingsService } from '../settings/service'
import { handleTabRemove } from './lifecycle'
import type { ITab } from './contracts'

describe('Tab service registry startup', () => {
  const globalNames = ['chrome', 'PRODUCTION'] as const
  let originalGlobals: (PropertyDescriptor | undefined)[]
  let windowsCalls: number
  let getWindows: () => Promise<chrome.windows.Window[]>
  let setStorage: (values: Record<string, unknown>) => Promise<void>
  let getTab: (tabId: number) => Promise<chrome.tabs.Tab>
  const tab = {
    id: 1,
    windowId: 1,
    url: 'https://example.com',
    active: true,
  } as ITab
  const windows = [{ tabs: [tab] }] as chrome.windows.Window[]

  beforeEach(() => {
    originalGlobals = globalNames.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    )
    Object.assign(SettingsService, {
      settingsCache: undefined,
      settingsInitialization: undefined,
    })
    Object.assign(TabService, {
      registryCache: undefined,
      registryInitialization: undefined,
      pinRecovery: undefined,
      saveRequested: false,
      saving: undefined,
      refreshTimeout: undefined,
      refreshRevision: 0,
    })
    windowsCalls = 0
    getWindows = async () => windows
    setStorage = async () => {}
    getTab = async (tabId) => ({ ...tab, id: tabId })
    Object.defineProperties(globalThis, {
      PRODUCTION: { configurable: true, writable: true, value: true },
      chrome: {
        configurable: true,
        writable: true,
        value: {
          storage: {
            local: {
              get: async () => ({}),
              set: (values: Record<string, unknown>) => setStorage(values),
            },
          },
          windows: {
            getAll: () => {
              windowsCalls += 1
              return getWindows()
            },
          },
          tabs: { get: (tabId: number) => getTab(tabId) },
        },
      },
    })
  })

  afterEach(() => {
    const { refreshTimeout } = TabService as unknown as {
      refreshTimeout: ReturnType<typeof setTimeout> | undefined
    }
    if (refreshTimeout !== undefined) clearTimeout(refreshTimeout)
    Object.assign(SettingsService, {
      settingsCache: undefined,
      settingsInitialization: undefined,
    })
    Object.assign(TabService, {
      registryCache: undefined,
      registryInitialization: undefined,
      pinRecovery: undefined,
      saveRequested: false,
      saving: undefined,
      refreshTimeout: undefined,
      refreshRevision: 0,
    })
    globalNames.forEach((name, index) => {
      const descriptor = originalGlobals[index]
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    })
  })

  it('shares one registry between concurrent cold-start callers and later callers', async () => {
    let resolveWindows!: (value: chrome.windows.Window[]) => void
    const windowsPromise = new Promise<chrome.windows.Window[]>((resolve) => {
      resolveWindows = resolve
    })
    getWindows = () => windowsPromise
    const first = TabService.getTabRegistry()
    const second = TabService.getTabRegistry()
    // Both callers must already be waiting while the browser response is pending.
    resolveWindows(windows)
    const [firstRegistry, secondRegistry] = await Promise.all([first, second])
    assert.strictEqual(firstRegistry, secondRegistry)
    assert.strictEqual(await TabService.getTabRegistry(), firstRegistry)
    assert.strictEqual(windowsCalls, 1)
  })

  it('shares live registry updates across concurrent callers', async () => {
    const [commandRegistry, messageRegistry] = await Promise.all([
      TabService.getTabRegistry(),
      TabService.getTabRegistry(),
    ])
    commandRegistry.togglePin(tab.id)
    assert.deepStrictEqual(messageRegistry.getPinnedTabIds(), [tab.id])
  })

  it('removes closed-window tabs without activating another tab', async () => {
    const registry = await TabService.getTabRegistry()
    registry.pushUnderTop({ ...tab, id: 2, windowId: 2, active: false })
    registry.togglePin(tab.id)
    let activations = 0
    chrome.tabs.update = (async () => {
      activations++
      return tab
    }) as typeof chrome.tabs.update
    await handleTabRemove(tab.id, {
      windowId: tab.windowId,
      isWindowClosing: true,
    })
    assert.strictEqual(activations, 0)
    assert.deepStrictEqual(registry.getTabs().map((item) => item.id), [2])
    assert.deepStrictEqual(registry.getPinnedTabIds(), [])
  })

  it('keeps the previous-tab activation when closing an individual tab', async () => {
    const registry = await TabService.getTabRegistry()
    registry.pushUnderTop({ ...tab, id: 2, active: false })
    const activations: number[] = []
    chrome.tabs.update = (async (id: number) => {
      activations.push(id)
      return { ...tab, id }
    }) as typeof chrome.tabs.update
    chrome.windows.getLastFocused = (async () => ({
      focused: false,
    })) as typeof chrome.windows.getLastFocused
    await handleTabRemove(tab.id, {
      windowId: tab.windowId,
      isWindowClosing: false,
    })
    assert.deepStrictEqual(activations, [2])
  })

  it('uses the focused window active tab when multiple windows have active tabs', async () => {
    const other = { ...tab, id: 2, windowId: 2, url: 'https://example.org' }
    getWindows = async () =>
      [
        { id: 1, focused: true, tabs: [tab] },
        { id: 2, focused: false, tabs: [other] },
      ] as chrome.windows.Window[]
    const registry = await TabService.getTabRegistry()
    assert.strictEqual(registry.getActive()?.id, tab.id)
    assert.strictEqual(registry.getPreviouslyActive()?.id, other.id)
    assert.strictEqual(windowsCalls, 1)
  })

  it('preserves pins and MRU order while replacing a tab identity', async () => {
    const registry = await TabService.getTabRegistry()
    const other = { ...tab, id: 3, active: false, url: 'https://example.org' }
    registry.pushUnderTop(other)
    registry.togglePin(tab.id)
    registry.togglePin(other.id)
    let resolveTab!: (value: chrome.tabs.Tab) => void
    getTab = () =>
      new Promise((resolve) => {
        resolveTab = resolve
      })
    const replacing = TabService.replaceTab(2, tab.id)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepStrictEqual(
      registry.getTabs().map((item) => item.id),
      [3, 2]
    )
    assert.deepStrictEqual(registry.getPinnedTabIds(), [2, 3])
    resolveTab({ ...tab, id: 2, title: 'Replacement' })
    await replacing
    assert.deepStrictEqual(
      registry.getTabs().map((item) => item.id),
      [3, 2]
    )
    assert.strictEqual(registry.getActive()?.title, 'Replacement')
    assert.deepStrictEqual(registry.getPinnedTabIds(), [2, 3])
  })

  it('removes the old identity when a replacement closes before its lookup fails', async () => {
    const registry = await TabService.getTabRegistry()
    const settings = await SettingsService.getSettings()
    settings.isSwitchingToPreviouslyUsedTab = false
    const other = { ...tab, id: 3, active: true, url: 'https://example.org' }
    registry.pushUnderTop(other)
    registry.togglePin(tab.id)
    registry.togglePin(other.id)
    let rejectTab!: (reason: Error) => void
    getTab = () =>
      new Promise((_resolve, reject) => {
        rejectTab = reject
      })
    const replacing = TabService.replaceTab(2, tab.id)
    const error = new Error('No tab with id: 2')
    const rejected = assert.rejects(replacing, error)
    await new Promise<void>((resolve) => setImmediate(resolve))
    getWindows = async () => [{ tabs: [other] }] as chrome.windows.Window[]
    await handleTabRemove(2)
    rejectTab(error)
    await rejected
    await new Promise<void>((resolve) => setTimeout(resolve, 275))
    assert.deepStrictEqual(
      registry.getTabs().map((item) => item.id),
      [3]
    )
    assert.deepStrictEqual(registry.getPinnedTabIds(), [3])
  })

  it('does not resurrect a closed replacement when a stale lookup succeeds', async () => {
    const registry = await TabService.getTabRegistry()
    const settings = await SettingsService.getSettings()
    settings.isSwitchingToPreviouslyUsedTab = false
    registry.togglePin(tab.id)
    let resolveTab!: (value: chrome.tabs.Tab) => void
    getTab = () =>
      new Promise((resolve) => {
        resolveTab = resolve
      })
    const replacing = TabService.replaceTab(2, tab.id)
    await new Promise<void>((resolve) => setImmediate(resolve))
    await handleTabRemove(2)
    resolveTab({ ...tab, id: 2 })
    await replacing
    assert.deepStrictEqual(registry.getTabs(), [])
    assert.deepStrictEqual(registry.getPinnedTabIds(), [])
  })

  it('rejects all concurrent waiters on bootstrap failure and retries on the next call', async () => {
    const error = new Error('Browser tab query failed')
    let rejectWindows!: (reason: Error) => void
    const windowsPromise = new Promise<chrome.windows.Window[]>(
      (_resolve, reject) => {
        rejectWindows = reject
      }
    )
    getWindows = () => windowsPromise
    const first = TabService.getTabRegistry()
    const second = TabService.getTabRegistry()
    const resultsPromise = Promise.allSettled([first, second])
    rejectWindows(error)
    const results = await resultsPromise
    results.forEach((result) => {
      assert.strictEqual(result.status, 'rejected')
      if (result.status === 'rejected') {
        assert.strictEqual(result.reason, error)
      }
    })
    assert.strictEqual(windowsCalls, 1)

    getWindows = async () => windows
    const registry = await TabService.getTabRegistry()
    assert.strictEqual(registry.getActive()?.id, tab.id)
    assert.strictEqual(await TabService.getTabRegistry(), registry)
    assert.strictEqual(windowsCalls, 2)
  })

  it('serializes pending writes and captures the latest tabs and pins together', async () => {
    const writes: Record<string, unknown>[] = []
    let finishFirstWrite!: () => void
    setStorage = async (values) => {
      writes.push(JSON.parse(JSON.stringify(values)))
      if (writes.length === 1) {
        await new Promise<void>((resolve) => {
          finishFirstWrite = resolve
        })
      }
    }
    const registry = await TabService.getTabRegistry()
    assert.strictEqual(writes.length, 1)
    try {
      registry.togglePin(tab.id)
      registry.push({ ...tab, id: 2, url: 'https://example.org' })
      registry.togglePin(2)
      assert.strictEqual(writes.length, 1)
    } finally {
      finishFirstWrite()
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.strictEqual(writes.length, 2)
    assert.deepStrictEqual(Object.keys(writes[1]).sort(), [
      'pinRecovery',
      'pinnedTabIds',
      'tabs',
    ])
    assert.deepStrictEqual(writes[1].pinnedTabIds, [1, 2])
    assert.deepStrictEqual(
      (writes[1].tabs as ITab[]).map((item) => item.id),
      [1, 2]
    )
  })
})
