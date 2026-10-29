const path = process.argv[2];
const Module = require("module");
const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === "solid-js")
    return originalLoad(
      path + "/node_modules/solid-js/dist/solid.cjs",
      parent,
      isMain
    );
  if (id === "solid-js/store")
    return originalLoad(
      path + "/node_modules/solid-js/store/dist/store.cjs",
      parent,
      isMain
    );
  return originalLoad(id, parent, isMain);
};
require(path + "/node_modules/ts-node/register");
const assert = require("assert");
const listeners = new Set();
const win = new EventTarget();
const doc = new EventTarget();
Object.assign(win, {
  innerWidth: 1400,
  innerHeight: 1000,
  matchMedia: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }),
  setTimeout,
  clearTimeout,
  getComputedStyle: () => ({ visibility: "visible" }),
});
Object.assign(doc, {
  hidden: false,
  hasFocus: () => !doc.hidden,
  activeElement: null,
  contentType: "text/html",
  pointerLockElement: null,
});
Object.assign(global, {
  window: win,
  document: doc,
  PRODUCTION: true,
  HTMLElement: class {},
  HTMLIFrameElement: class {},
  HTMLEmbedElement: class {},
  HTMLObjectElement: class {},
  HTMLButtonElement: class {},
  Node: class {},
  requestAnimationFrame: (cb) => setTimeout(cb, 0),
  cancelAnimationFrame: clearTimeout,
});
win.document = doc;
const style = { setProperty() {}, display: "none", pointerEvents: "none" };
let mounted = true;
let layoutWidth = 400;
const card = {
  isConnected: true,
  ownerDocument: { defaultView: win },
  style: {},
  offsetWidth: 400,
  offsetHeight: 300,
  offsetLeft: 0,
  querySelector: () => null,
  querySelectorAll: () => [],
  getBoundingClientRect: () => ({ width: layoutWidth, height: 300 }),
  animate: () => ({ cancel() {} }),
};
const element = new EventTarget();
Object.assign(element, {
  isConnected: true,
  style,
  shadowRoot: {
    querySelector: (selector) =>
      selector === ".card" && mounted && style.display === "block"
        ? card
        : null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  },
});
let model;
let failModel = false;
let deferModel;
global.chrome = {
  runtime: {
    id: "synthetic",
    onMessage: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    },
    sendMessage: (m, cb) => {
      let response;
      if (m.type === "GET_MODEL") {
        if (failModel) throw Error("synthetic model failure");
        response = model;
        if (deferModel) {
          deferModel(() => cb(response));
          return;
        }
      } else if (m.type === "BeginDecision") response = null;
      if (cb) {
        cb(response);
        return;
      }
      return Promise.resolve(response);
    },
  },
};
const { defaultSettings } = require(path + "/src/modules/settings/config");
const { createPopupController } = require(path + "/src/ui/switcher/controller");
const { createRoot } = require("" +
  path +
  "/node_modules/solid-js/dist/solid.cjs");
model = {
  settings: {
    ...defaultSettings,
    isStayingOpen: true,
    isVisualEffectsEnabled: false,
    isPinchGestureEnabled: true,
  },
  tabs: [
    { id: 1, windowId: 1, title: "Current", url: "https://example.test" },
    { id: 2, windowId: 1, title: "Other", url: "https://other.test" },
  ],
  zoomFactor: 1,
  activeTabId: 1,
  previousTabId: 2,
  pinnedTabIds: [],
  tabProbabilities: {},
  tabPreviewIds: [],
  rankingPending: false,
};
let api, dispose;
createRoot((d) => {
  dispose = d;
  api = createPopupController(element);
});
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function send(message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("No reply " + message.type)),
      1000
    );
    for (const listener of [...listeners])
      listener(message, { id: "synthetic" }, (r) => {
        clearTimeout(timer);
        if (r && r.__popupTabSwitcherError)
          reject(Error(r.__popupTabSwitcherError));
        else resolve(r);
      });
  });
}
function show() {
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("focus"));
}
function hide() {
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("blur"));
}
(async () => {
  await flush();
  assert.equal(await send({ type: "ProbePopup" }), true);
  for (const enhanced of [false, true]) {
    model.settings.isVisualEffectsEnabled = enhanced;
    for (let i = 0; i < 10; i++) {
      assert.equal(await send({ type: "SELECT_TAB", increment: 1 }), true);
      assert.equal(api.store.isOpen, true);
      assert.equal(api.isVisible(), true);
      assert.equal(style.display, "block");
      hide();
      await flush();
      assert.equal(api.store.isOpen, false);
      assert.equal(api.isVisible(), false);
      assert.equal(style.display, "none");
      show();
      await flush();
      assert.equal(await send({ type: "ProbePopup" }), true);
      win.__popupTabSwitcherPinchRequest = "gesture";
      assert.equal(
        await send({
          type: "ShowPopupFromGesture",
          point: { x: 200, y: 200 },
          requestId: "gesture",
          gesture: "pinch",
        }),
        true
      );
      assert.equal(api.store.isOpen, true);
      assert.equal(api.isVisible(), true);
      hide();
      await flush();
      show();
      await flush();
    }
  }
  failModel = true;
  await assert.rejects(send({ type: "SELECT_TAB", increment: 1 }), /synthetic/);
  failModel = false;
  await send({ type: "SELECT_TAB", increment: 1 });
  assert.equal(api.store.isOpen, true);
  hide();
  await flush();
  show();
  await flush();
  let release;
  deferModel = (done) => {
    release = done;
  };
  const inFlight = send({ type: "SELECT_TAB", increment: 1 });
  await flush();
  hide();
  await flush();
  show();
  await flush();
  deferModel = undefined;
  release();
  await inFlight;
  await send({ type: "SELECT_TAB", increment: 1 });
  assert.equal(api.store.isOpen, true);
  assert.equal(api.isVisible(), true);
  // A live listener must not claim that a missing or suppressed popup opened.
  mounted = false;
  assert.equal(await send({ type: "ProbePopup" }), false);
  assert.equal(await send({ type: "SELECT_TAB", increment: 1 }), false);
  win.__popupTabSwitcherPinchRequest = "gesture";
  assert.equal(
    await send({
      type: "ShowPopupFromGesture",
      point: { x: 200, y: 200 },
      requestId: "gesture",
      gesture: "pinch",
    }),
    false
  );
  mounted = true;
  layoutWidth = 0;
  assert.equal(await send({ type: "ProbePopup" }), false);
  layoutWidth = 400;
  assert.equal(await send({ type: "ProbePopup" }), true);
  hide();
  await flush();
  show();
  await flush();
  assert.equal(await send({ type: "SELECT_TAB", increment: 1 }), true);
  dispose();
  assert.equal(listeners.size, 0);
  console.log(
    "PASS: repeated tab returns and actual mounted-popup acknowledgements. Synthetic DOM, real Solid controller/store; no browser."
  );
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    setTimeout(() => process.exit(process.exitCode || 0), 20);
  });
