import { renderSettingsPage } from '../../ui/settings/settings'
import { Port } from '../../platform/chrome/constants'
import { IStoreSettingsService } from '../../ui/settings/settings-store'
import { ISettings } from '../../modules/settings/settings'
import {
  demoSettings,
  getSettings,
  sendMessageAndGetResponse,
  setSettings,
} from '../../platform/messaging/messages-legacy'

document.addEventListener('DOMContentLoaded', () => {
  // The connection is necessary for tracking settings popup closing (https://stackoverflow.com/q/15798516/3167855)
  chrome.runtime.connect({ name: Port.POPUP_SCRIPT })
  refreshPreview()
  const saveSettings = async (settings?: Partial<ISettings>) => {
    const result = await sendMessageAndGetResponse(setSettings(settings))
    if (result?.error) throw new Error(result.error)
  }
  const settingsService: IStoreSettingsService = {
    update: saveSettings,
    reset: saveSettings,
    async getSettingsObject() {
      return sendMessageAndGetResponse(getSettings())
    },
    preview: refreshPreview,
  }
  renderSettingsPage(settingsService)
})

function refreshPreview() {
  void chrome.runtime.sendMessage(demoSettings()).catch((error) => {
    console.warn('Could not refresh the settings preview', error)
  })
}
