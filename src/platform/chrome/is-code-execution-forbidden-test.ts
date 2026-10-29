import assert from "assert";
import isCodeExecutionForbidden from "./is-code-execution-forbidden";

describe("Restricted popup pages", () => {
  it("recognizes browser and extension protocols after URL parsing", () => {
    for (const url of [
      "chrome://settings/",
      "CHROME://extensions/",
      "brave://settings/",
      "edge://extensions/",
      "chrome-extension://example/options.html",
      "chrome-search://local-ntp/local-ntp.html",
      "chrome-untrusted://new-tab-page/",
      "chrome-native://newtab/",
      "about:blank",
      "devtools://devtools/bundled/inspector.html",
      "view-source:https://example.test/",
    ])
      assert.strictEqual(isCodeExecutionForbidden({ url }), true, url);
  });

  it("recognizes current and legacy store hosts with normalized hostnames", () => {
    for (const url of [
      "https://chromewebstore.google.com/detail/example",
      "http://chromewebstore.google.com/",
      "https://chrome.google.com/webstore/detail/example",
      "https://CHROME.GOOGLE.COM/webstore/",
      "https://chromewebstore.google.com./",
      "https://user:password@chromewebstore.google.com/",
    ])
      assert.strictEqual(isCodeExecutionForbidden({ url }), true, url);
  });

  it("does not mistake hostname prefixes, credentials or paths for a store host", () => {
    for (const url of [
      "https://chrome.google.com.example.test/",
      "https://chromeXgoogle.com/",
      "https://chromewebstore.google.com.example.test/",
      "https://chrome.google.com@example.test/",
      "https://example.test/chrome.google.com/webstore/",
    ])
      assert.strictEqual(isCodeExecutionForbidden({ url }), false, url);
  });

  it("keeps ordinary web and file pages eligible", () => {
    for (const url of [
      "https://example.test/",
      "http://localhost:8080/",
      "file:///Users/example/document.html",
    ])
      assert.strictEqual(isCodeExecutionForbidden({ url }), false, url);
  });

  it("preserves existing handling of data and blob documents", () => {
    for (const url of [
      "data:text/html,example",
      "blob:https://example.test/11111111-2222-4333-8444-555555555555",
    ])
      assert.strictEqual(isCodeExecutionForbidden({ url }), false, url);
  });

  it("rejects empty, relative and malformed addresses safely", () => {
    for (const url of ["", "/relative", "not a URL", "https://"])
      assert.strictEqual(isCodeExecutionForbidden({ url }), true, url);
  });
});
