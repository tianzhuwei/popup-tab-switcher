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
const debugEnabled = process.argv[3] === "debug";
const debugRecords = [];
const switchedTabs = [];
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
const activePreviews = new Set();
global.chrome = {
  runtime: {
    id: "synthetic",
    onMessage: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    },
    sendMessage: (m, cb) => {
      if (m.type === "SWITCH_TAB") switchedTabs.push(m.selectedTab.id);
      let response;
      if (m.type === "GetRuntimeDebugState") {
        queueMicrotask(() =>
          cb({
            ok: true,
            value: {
              enabled: debugEnabled,
              epoch: "11111111-2222-4333-8444-555555555555",
            },
          })
        );
        return;
      }
      if (m.type === "AppendRuntimeDebug") {
        debugRecords.push(...m.records);
        cb?.({ ok: true, value: true });
        return;
      }
      if (m.type === "GET_MODEL") {
        if (failModel) throw Error("synthetic model failure");
        response =
          m.previewId && !activePreviews.has(m.previewId) ? undefined : model;
        if (deferModel) {
          deferModel(() =>
            cb(
              m.previewId && !activePreviews.has(m.previewId)
                ? undefined
                : response
            )
          );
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
const { initializeRuntimeDebug } = require(path +
  "/src/platform/logging/runtime-debug");
const disposeDebug = initializeRuntimeDebug("content");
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
function releaseModifier() {
  const event = new Event("keyup");
  Object.defineProperty(event, "key", { value: "Alt" });
  win.dispatchEvent(event);
}
(async () => {
  await flush();
  assert.equal(await send({ type: "ProbePopup" }), true);
  if (debugEnabled) {
    const traceId = "11111111-1111-4111-8111-111111111111";
    assert.equal(
      await send({ type: "SELECT_TAB", increment: 1, traceId }),
      true
    );
    await new Promise((resolve) => setTimeout(resolve, 130));
    const received = debugRecords.find(
      (record) =>
        record.event === "select_received" && record.traceId === traceId
    );
    const ready = debugRecords.find(
      (record) => record.event === "model_ready" && record.traceId === traceId
    );
    assert.ok(received && ready && ready.popupId);
    assert.ok(
      debugRecords.some(
        (record) =>
          record.event === "position_resolved" &&
          record.position === "center" &&
          record.hasPointer === false
      )
    );
    hide();
    await flush();
    show();
    await flush();
  }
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
  activePreviews.add("preview-a");
  await send({ type: "DEMO_SETTINGS", previewId: "preview-a" });
  assert.equal(api.store.isOpen, true);
  assert.equal(api.isSettingsDemo(), true);
  win.__popupTabSwitcherPinchRequest = "gesture-over-preview";
  await send({
    type: "ShowPopupFromGesture",
    point: { x: 200, y: 200 },
    requestId: "gesture-over-preview",
    gesture: "pinch",
  });
  for (const listener of [...listeners])
    listener({ type: "CLOSE_POPUP", previewId: "preview-a" }, {}, () => {});
  assert.equal(api.store.isOpen, false);
  await send({ type: "DEMO_SETTINGS", previewId: "preview-a" });
  let finishPreviewRefresh;
  deferModel = (done) => {
    finishPreviewRefresh = done;
  };
  const refreshingPreview = send({
    type: "DEMO_SETTINGS",
    previewId: "preview-a",
  });
  await flush();
  activePreviews.delete("preview-a");
  deferModel = undefined;
  finishPreviewRefresh();
  await refreshingPreview;
  // A declined refresh must retain ownership until the delayed close arrives.
  for (const listener of [...listeners])
    listener({ type: "CLOSE_POPUP", previewId: "preview-a" }, {}, () => {});
  assert.equal(api.store.isOpen, false);
  activePreviews.add("preview-a");
  await send({ type: "DEMO_SETTINGS", previewId: "preview-a" });
  await send({ type: "SELECT_TAB", increment: 1 });
  // Closing old settings must not dismiss a newer shortcut popup.
  for (const listener of [...listeners])
    listener({ type: "CLOSE_POPUP", previewId: "preview-a" }, {}, () => {});
  assert.equal(api.store.isOpen, true);
  assert.equal(api.isSettingsDemo(), false);
  hide();
  await flush();
  show();

  // An inactive session cannot reopen after its close arrived first.
  for (const listener of [...listeners])
    listener(
      { type: "CLOSE_POPUP", previewId: "retired-preview" },
      {},
      () => {}
    );
  await send({ type: "DEMO_SETTINGS", previewId: "retired-preview" });
  assert.equal(api.store.isOpen, false);
  await send({ type: "SELECT_TAB", increment: 1 });
  await send({ type: "DEMO_SETTINGS", previewId: "retired-preview" });
  for (const listener of [...listeners])
    listener(
      { type: "CLOSE_POPUP", previewId: "retired-preview" },
      {},
      () => {}
    );
  assert.equal(api.store.isOpen, true);
  assert.equal(api.isSettingsDemo(), false);
  hide();
  await flush();
  show();

  activePreviews.add("preview-pending");
  let releasePreview;
  deferModel = (done) => {
    releasePreview = done;
  };
  const pendingPreview = send({
    type: "DEMO_SETTINGS",
    previewId: "preview-pending",
  });
  await flush();
  activePreviews.delete("preview-pending");
  for (const listener of [...listeners])
    listener(
      { type: "CLOSE_POPUP", previewId: "preview-pending" },
      {},
      () => {}
    );
  deferModel = undefined;
  releasePreview();
  await pendingPreview;
  assert.equal(api.store.isOpen, false);
  assert.equal(api.isSettingsDemo(), false);

  activePreviews.add("preview-failed-shortcut");
  await send({ type: "DEMO_SETTINGS", previewId: "preview-failed-shortcut" });
  failModel = true;
  const failureTraceId = "22222222-2222-4222-8222-222222222222";
  await assert.rejects(
    send({ type: "SELECT_TAB", increment: 1, traceId: failureTraceId }),
    /synthetic/
  );
  assert.equal(api.isSettingsDemo(), false);
  for (const listener of [...listeners])
    listener(
      { type: "CLOSE_POPUP", previewId: "preview-failed-shortcut" },
      {},
      () => {}
    );
  assert.equal(api.store.isOpen, true);
  failModel = false;
  await send({ type: "SELECT_TAB", increment: 1 });
  assert.equal(api.store.isOpen, true);
  hide();
  await flush();
  show();
  await flush();
  for (const [kind, stayOpen] of [
    ["shortcut", false],
    ["shortcut", true],
    ["pinch", false],
  ]) {
    model.settings.isStayingOpen = stayOpen;
    let release;
    deferModel = (done) => {
      release = done;
    };
    if (kind === "pinch") win.__popupTabSwitcherPinchRequest = "pending-pinch";
    const before = switchedTabs.length;
    const loading = send(
      kind === "shortcut"
        ? { type: "SELECT_TAB", increment: 1 }
        : {
            type: "ShowPopupFromGesture",
            point: { x: 200, y: 200 },
            requestId: "pending-pinch",
            gesture: "pinch",
          }
    );
    await flush();
    releaseModifier();
    assert.equal(switchedTabs.length, before);
    deferModel = undefined;
    release();
    await loading;
    await flush();
    const confirms = kind === "shortcut" && !stayOpen;
    assert.equal(api.store.isOpen, !confirms);
    assert.equal(switchedTabs.length, before + (confirms ? 1 : 0));
    if (confirms) assert.equal(switchedTabs[before], model.previousTabId);
    hide();
    await flush();
    show();
    await flush();
  }
  model.settings.isStayingOpen = false;
  for (const lateFailure of [false, true]) {
    const before = switchedTabs.length;
    let release;
    deferModel = (done) => {
      release = done;
    };
    const inFlight = send({ type: "SELECT_TAB", increment: 1 });
    await flush();
    releaseModifier();
    hide();
    await flush();
    show();
    await flush();
    deferModel = undefined;
    if (lateFailure)
      chrome.runtime.lastError = { message: "cancelled model failed" };
    release();
    chrome.runtime.lastError = undefined;
    assert.equal(await inFlight, null);
    assert.equal(
      switchedTabs.length,
      before,
      "cancelled releases cannot activate a tab"
    );
  }
  model.settings.isStayingOpen = true;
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
  if (debugEnabled) {
    await new Promise((resolve) => setTimeout(resolve, 530));
    const failures = debugRecords.filter(
      (record) => record.traceId === failureTraceId && record.error
    );
    assert.equal(failures.length, 1);
    assert.equal(failures[0].event, "handler_failed");
    assert.equal(failures[0].error.name, "Error");
    assert.equal(
      debugRecords.some((record) => record.event === "model_failed"),
      false
    );
    assert.ok(
      debugRecords.some(
        (record) =>
          record.event === "window_blur" ||
          record.event === "visibility_changed"
      )
    );
    assert.ok(
      debugRecords.every((record) => !("x" in record) && !("y" in record))
    );
    assert.equal(
      JSON.stringify(debugRecords).includes("synthetic model failure"),
      false
    );
  } else assert.equal(debugRecords.length, 0);
  disposeDebug();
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
