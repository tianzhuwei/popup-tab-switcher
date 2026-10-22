import assert from 'assert'
import { TabService } from './service'
import { SettingsService } from '../settings/service'
import type { ITab } from './contracts'

describe('Tab service registry startup', () => {
  const globalNames = ['chrome', 'PRODUCTION'] as const
  let originalGlobals: (PropertyDescriptor | undefined)[]
  let windowsCalls: number
  let getWindows: () => Promise<chrome.windows.Window[]>
  let setStorage: (values: Record<string, unknown>) => Promise<void>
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
    })
    windowsCalls = 0
    getWindows = async () => windows
    setStorage = async () => {}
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
        },
      },
    })
  })

  afterEach(() => {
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
