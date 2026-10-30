const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ts = require("typescript");

// Exercise the actual host lifecycle without loading a browser or the UI tree.
const code = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, "host.tsx"), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }
).outputText;

function createHostEnvironment() {
  const definitions = new Map();
  const observed = [];
  let renders = 0;
  let disposals = 0;
  let disconnections = 0;
  let nextId = 0;
  let debugUsers = 0;
  let epoch = "runtime-a";
  class Element {
    attachShadow() {
      this.shadowRoot = {};
    }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children.splice(
        this.parentNode.children.indexOf(this),
        1
      );
      this.parentNode = undefined;
      this.isConnected = false;
      this.disconnectedCallback();
    }
  }
  const root = {
    children: [],
    append(element) {
      this.children.push(element);
      element.parentNode = this;
      element.isConnected = true;
      element.connectedCallback();
      element.checkReady = () => true;
    },
  };
  const document = {
    documentElement: root,
    body: undefined,
    getElementById: (id) => root.children.find((element) => element.id === id),
    createElement: (name) => new (definitions.get(name))(),
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    document,
    chrome: { runtime: { id: "synthetic-extension" } },
    HTMLElement: Element,
    MutationObserver: class {
      observe(target) {
        observed.push(target);
      }
      disconnect() {
        disconnections += 1;
      }
    },
    customElements: {
      define: (name, element) => {
        assert.ok(
          ![...definitions.values()].includes(element),
          "constructor already registered"
        );
        definitions.set(name, element);
      },
    },
    require(name) {
      if (name === "solid-js/web")
        return {
          render: () => {
            renders += 1;
            return () => disposals++;
          },
        };
      if (name === "../api/switcher")
        return { getPopupRuntimeEpoch: async () => epoch };
      if (name === "./popup") return { Popup: () => {} };
      if (name === "../../platform/uuid") return () => `test-${++nextId}`;
      if (name === "../../platform/logging/logger") return { log: () => {} };
      if (name === "../../platform/logging/runtime-debug")
        return {
          initializeRuntimeDebug: () => {
            debugUsers++;
            return () => debugUsers--;
          },
          recordRuntimeDebug() {},
          recordRuntimeError() {},
        };
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return {
    document,
    root,
    observed,
    initialize: exports.initPopupTabSwitcher,
    counts: () => ({ renders, disposals, disconnections }),
    debugUsers: () => debugUsers,
    changeEpoch: () => (epoch = "runtime-b"),
  };
}

describe("Popup document attachment", () => {
  it("mounts before body exists and watches only root attachment boundaries", async () => {
    const env = createHostEnvironment();
    await env.initialize();
    assert.strictEqual(env.root.children.length, 1);
    assert.strictEqual(env.root.children[0].parentNode, env.root);
    assert.deepStrictEqual(env.observed, [env.document, env.root]);
  });

  it("does not depend on the page body for mounting or observation", async () => {
    const env = createHostEnvironment();
    Object.defineProperty(env.document, "body", {
      get() {
        throw new Error("Page body must not own the popup host");
      },
    });
    await env.initialize();
    assert.strictEqual(env.root.children[0].id, "popup-tab-switcher");
  });

  it("reuses a healthy singleton for simultaneous and repeated initialization", async () => {
    const env = createHostEnvironment();
    await Promise.all([env.initialize(), env.initialize()]);
    const host = env.root.children[0];
    await env.initialize();
    assert.strictEqual(env.root.children[0], host);
    assert.strictEqual(env.root.children.length, 1);
    assert.strictEqual(env.counts().renders, 1);
  });

  it("replaces an older runtime host and creates only one live root", async () => {
    const env = createHostEnvironment();
    await env.initialize();
    const first = env.root.children[0];
    env.changeEpoch();
    await env.initialize();
    assert.strictEqual(first.isConnected, false);
    assert.strictEqual(env.debugUsers(), 1);
    assert.strictEqual(env.root.children.length, 1);
    assert.notStrictEqual(env.root.children[0], first);
    assert.deepStrictEqual(env.counts(), {
      renders: 2,
      disposals: 1,
      disconnections: 1,
    });
  });

  it("disposes once on removal and remounts a reconnected element", async () => {
    const env = createHostEnvironment();
    await env.initialize();
    const host = env.root.children[0];
    host.remove();
    host.disconnectedCallback();
    assert.strictEqual(env.debugUsers(), 0);
    env.root.append(host);
    assert.strictEqual(env.debugUsers(), 1);
    assert.deepStrictEqual(env.counts(), {
      renders: 2,
      disposals: 1,
      disconnections: 1,
    });
  });

  it("allows a fresh initialization when the document root becomes available", async () => {
    const env = createHostEnvironment();
    env.document.documentElement = null;
    await assert.rejects(env.initialize, /document root is not ready/);
    env.document.documentElement = env.root;
    await env.initialize();
    assert.strictEqual(env.root.children.length, 1);
  });
});
