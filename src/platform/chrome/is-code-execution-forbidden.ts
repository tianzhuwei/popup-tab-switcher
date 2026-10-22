import type {ITab} from '../../modules/tabs/contracts'

export default function isCodeExecutionForbidden(tab: ITab) {
  return /^(chrome|view-source:|https?:\/\/chrome.google.com)/.test(tab.url)
}
