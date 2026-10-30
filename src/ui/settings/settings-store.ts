import { createStore } from "solid-js/store"
import type {
  ISettings,
  ISettingsClient,
} from "../../modules/settings/contracts"

interface ISettingsStoreProps {
  areShortcutsEnabled: boolean | undefined
  isShortcutsBannerVisible: boolean
  initialSettings: ISettings
  settingsService: ISettingsClient
}

export interface ISettingsStore {
  dispose: () => void
  restoreDefaultSettings: () => Promise<void>
  setKeyboardShortcutsEnabled: (enabled: boolean) => void
  setShortcutsBannerVisible: (visible: boolean) => void
  setSettingsOptions: (options: Partial<ISettings>) => Promise<void>
  store: ISettingsStoreObject
}

export interface ISettingsStoreObject {
  settings: ISettings
  isSaving: boolean
  error: string | null
  isKeyboardShortcutsEnabled: boolean | undefined
  isShortcutsBannerVisible: boolean
}

export function createSettingsStore({
  settingsService,
  initialSettings,
  areShortcutsEnabled,
  isShortcutsBannerVisible,
}: ISettingsStoreProps): ISettingsStore {
  const [store, setStore] = createStore<ISettingsStoreObject>({
    isSaving: false,
    error: null,
    settings: initialSettings, // Store can work only with plain objects.
    isKeyboardShortcutsEnabled: areShortcutsEnabled,
    isShortcutsBannerVisible,
  })
  let settingsQueue = Promise.resolve()
  let settingsRevision = 0
  let readRevision = 0
  let pendingChanges = 0
  let refreshPending = false
  let disposed = false
  const unsubscribe = settingsService.subscribe?.(() => {
    readRevision++
    if (pendingChanges) refreshPending = true
    else void refreshExternalSettings(true)
  })

  return {
    dispose() {
      disposed = true
      readRevision++
      unsubscribe?.()
    },
    restoreDefaultSettings,
    setKeyboardShortcutsEnabled,
    setShortcutsBannerVisible,
    setSettingsOptions,
    store,
  }

  function setKeyboardShortcutsEnabled(enabled: boolean) {
    setStore({ isKeyboardShortcutsEnabled: enabled })
  }

  function setShortcutsBannerVisible(visible: boolean) {
    setStore({ isShortcutsBannerVisible: visible })
  }

  function setSettingsOptions(options: Partial<ISettings>) {
    return enqueueSettingsChange(() => settingsService.update(options))
  }

  function restoreDefaultSettings() {
    return enqueueSettingsChange(() => settingsService.reset())
  }

  async function readSettings(
    revision: number,
    preview = false
  ): Promise<void> {
    if (disposed || revision !== settingsRevision) return
    const read = ++readRevision
    const settings = await settingsService.getSettingsObject()
    if (!disposed && revision === settingsRevision && read === readRevision) {
      setStore("settings", settings)
      if (preview) settingsService.preview?.()
    }
  }

  async function refreshExternalSettings(clearError = false): Promise<void> {
    const revision = settingsRevision
    const read = readRevision
    try {
      await readSettings(revision)
      if (
        clearError &&
        !disposed &&
        revision === settingsRevision &&
        read + 1 === readRevision
      ) {
        setStore("error", null)
      }
    } catch (error) {
      if (
        !disposed &&
        revision === settingsRevision &&
        read + 1 === readRevision
      ) {
        setStore(
          "error",
          error instanceof Error ? error.message : "Could not load settings."
        )
      }
    }
  }

  function enqueueSettingsChange(change: () => Promise<void>): Promise<void> {
    const revision = ++settingsRevision
    readRevision++
    pendingChanges++
    if (!disposed) setStore({ isSaving: true, error: null })
    const next = settingsQueue.then(async () => {
      try {
        await change()
        await readSettings(revision, true)
      } catch (error) {
        // Permission failures may have persisted a rollback in the background.
        await readSettings(revision).catch(() => {})
        if (!disposed && revision === settingsRevision) {
          setStore(
            "error",
            error instanceof Error ? error.message : "Could not save settings."
          )
        }
        throw error
      } finally {
        pendingChanges--
        if (!pendingChanges) {
          if (refreshPending) {
            refreshPending = false
            await refreshExternalSettings()
          }
          if (!disposed && !pendingChanges) setStore("isSaving", false)
        }
      }
    })
    settingsQueue = next.catch(() => {})
    const settled = next.then(async () => {
      // A newer queued change owns the final readback.
      let pending: Promise<void>
      do {
        pending = settingsQueue
        await pending
      } while (pending !== settingsQueue)
    })
    void settled.catch(() => {})
    return settled
  }
}
