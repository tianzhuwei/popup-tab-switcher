const forbiddenProtocols = new Set([
  "about:",
  "brave:",
  "chrome:",
  "chrome-extension:",
  "chrome-native:",
  "chrome-search:",
  "chrome-untrusted:",
  "devtools:",
  "edge:",
  "view-source:",
]);
const forbiddenHosts = new Set([
  "chrome.google.com",
  "chromewebstore.google.com",
]);

export default function isCodeExecutionForbidden(tab: { url: string }) {
  try {
    const url = new URL(tab.url);
    return (
      forbiddenProtocols.has(url.protocol) ||
      ((url.protocol === "https:" || url.protocol === "http:") &&
        forbiddenHosts.has(url.hostname.replace(/\.$/, "")))
    );
  } catch {
    return true;
  }
}
