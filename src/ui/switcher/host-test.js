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
      define: (name, element) => definitions.set(name, element),
    },
    require(name) {
      if (name === "solid-js/web")
        return {
          render: () => {
            renders += 1;
            return () => disposals++;
          },
        };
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
  };
}

describe("Popup document attachment", () => {
  it("mounts before body exists and watches only root attachment boundaries", () => {
    const env = createHostEnvironment();
    env.initialize();
    assert.strictEqual(env.root.children.length, 1);
    assert.strictEqual(env.root.children[0].parentNode, env.root);
    assert.deepStrictEqual(env.observed, [env.document, env.root]);
  });

  it("does not depend on the page body for mounting or observation", () => {
    const env = createHostEnvironment();
    Object.defineProperty(env.document, "body", {
      get() {
        throw new Error("Page body must not own the popup host");
      },
    });
    env.initialize();
    assert.strictEqual(env.root.children[0].id, "popup-tab-switcher");
  });

  it("cleans up the old host on reinjection and creates only one live root", () => {
    const env = createHostEnvironment();
    env.initialize();
    const first = env.root.children[0];
    env.initialize();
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

  it("disposes once on removal and remounts a reconnected element", () => {
    const env = createHostEnvironment();
    env.initialize();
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

  it("allows a fresh initialization when the document root becomes available", () => {
    const env = createHostEnvironment();
    env.document.documentElement = null;
    assert.throws(env.initialize, /document root is not ready/);
    env.document.documentElement = env.root;
    env.initialize();
    assert.strictEqual(env.root.children.length, 1);
  });
});
