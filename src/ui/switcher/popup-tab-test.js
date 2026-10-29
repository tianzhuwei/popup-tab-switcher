const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ts = require("typescript");

function compile(name) {
  return ts.transpileModule(
    fs.readFileSync(path.join(__dirname, name), "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
        jsxFactory: "jsx",
      },
    }
  ).outputText;
}
const effectsCode = compile("tab-selection-effects.ts");
const tabCode = compile("popup-tab.tsx");

function createTab() {
  const frames = new Map();
  const cancellations = [];
  const effects = [];
  const cleanups = [];
  let nextFrame = 0;
  let measurements = 0;
  const context = vm.createContext({
    exports: {},
    URL,
    jsx: () => ({}),
    schedule(callback) {
      frames.set(++nextFrame, callback);
      return nextFrame;
    },
    cancel(frame) {
      cancellations.push(frame);
      frames.delete(frame);
    },
  });
  // Model a native Window method: calling it as effects.cancel() is illegal.
  vm.runInContext(
    `window = globalThis;
     requestAnimationFrame = function(callback) { return schedule(callback) };
     cancelAnimationFrame = function(frame) {
       if (this !== window) throw new TypeError("Illegal invocation");
       cancel(frame);
     };`,
    context
  );
  vm.runInContext(effectsCode, context);
  const createEffects = context.exports.createTabSelectionEffects;
  context.exports = {};
  context.require = (name) => {
    if (name === "solid-js")
      return {
        createEffect: (effect) => effects.push(effect),
        createMemo: (memo) => memo,
        onCleanup: (cleanup) => cleanups.push(cleanup),
      };
    if (name === "solid-js/web") return { Show: () => {} };
    if (name === "../components/icons") return {};
    if (name === "./tab-selection-effects")
      return {
        createTabSelectionEffects(callbacks) {
          // Keep PopupTab's actual schedule/cancel wiring and the real helper.
          // JSX DOM refs are outside this code-only regression's scope.
          return createEffects({
            ...callbacks,
            focus() {},
            cancelText() {},
            startText() {
              measurements++;
            },
          });
        },
      };
    throw new Error(`Unexpected dependency: ${name}`);
  };
  vm.runInContext(tabCode, context);
  const props = {
    tab: { id: 1, title: "Example", url: "https://example.test/" },
    isSelected: true,
    isActive: true,
    isPointerSelection: true,
    isReducedMotion: false,
    textScrollSpeed: 1,
    textScrollDelay: 1000,
    onPreviewHover() {},
    onPreviewFocus() {},
  };
  context.exports.PopupTab(props);
  effects[0]();
  return {
    props,
    frames,
    cancellations,
    update: effects[0],
    dispose: cleanups[0],
    measurements: () => measurements,
  };
}

describe("Popup tab native animation cancellation", () => {
  for (const action of ["deselect", "close", "dispose"])
    it(`releases a pending frame on ${action} with the Window receiver`, () => {
      const tab = createTab();
      assert.strictEqual(tab.frames.size, 1);
      const pending = tab.frames.values().next().value;
      assert.doesNotThrow(() => {
        if (action === "dispose") tab.dispose();
        else {
          if (action === "close") tab.props.isActive = false;
          else tab.props.isSelected = false;
          tab.update();
        }
      });
      assert.deepStrictEqual(tab.cancellations, [1]);
      assert.strictEqual(tab.frames.size, 0);
      pending();
      assert.strictEqual(tab.measurements(), 0);
    });
});
