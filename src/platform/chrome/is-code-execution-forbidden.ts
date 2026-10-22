export default function isCodeExecutionForbidden(tab: {url: string}) {
  return /^(chrome|view-source:|https?:\/\/chrome.google.com)/.test(tab.url)
}
