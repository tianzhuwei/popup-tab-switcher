const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ts = require("typescript");
const solid = require("solid-js/dist/solid.cjs");

function load(name, dependencies, globals = {}) {
  const exports = {};
  const code = ts.transpileModule(
    fs.readFileSync(path.join(__dirname, name), "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
        jsx: ts.JsxEmit.React,
        jsxFactory: "jsx",
        jsxFragmentFactory: "fragment",
      },
    }
  ).outputText;
  vm.runInNewContext(code, {
    exports,
    fragment: Symbol("fragment"),
    ...globals,
    require(name) {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  });
  return exports;
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("settings entry and permission lifecycle", () => {
  it("drops permission callbacks after reset or disposal and accepts a fresh request", async () => {
    const reset = load("settings-reset.ts", { "solid-js": solid });
    const callbacks = [],
      switches = [],
      writes = [];
    const request = (callback) => callbacks.push(callback);
    const controls = load(
      "settings-controls.tsx",
      {
        "solid-js": solid,
        "solid-js/web": { For() {}, Show() {} },
        "../api/previews": { requestTabPreviewPermission: request },
        "../api/switcher": { requestPinchPermission: request },
        "../components/m-switch": { MSwitch: "switch" },
        "./settings-reset": reset,
        "./settings.module.scss": {},
      },
      {
        document: { getElementById: () => null },
        HTMLInputElement: class {},
        jsx(type, props) {
          if (type === "switch") switches.push(props);
          else if (typeof type === "function") type(props);
          return {};
        },
      }
    );
    const settings = {
      isPinchGestureEnabled: false,
      isHoldGestureEnabled: false,
      isTabPreviewEnabled: false,
    };
    let dispose;
    solid.createRoot((cleanup) => {
      dispose = cleanup;
      for (const name of [
        "PinchGestureControl",
        "HoldGestureControl",
        "TabPreviewControl",
      ])
        controls[name]({
          store: { settings },
          setSettingsOptions: async (change) => {
            writes.push(change);
            Object.assign(settings, change);
          },
        });
    });
    await flush();
    switches.forEach((control) => control.onToggle());
    assert.strictEqual(callbacks.length, 3);
    await reset.resetSettings(async () => {});
    callbacks.forEach((callback) => callback(true));
    await flush();
    assert.deepStrictEqual(writes, []);
    switches[0].onToggle();
    callbacks[3](true);
    await flush();
    assert.strictEqual(settings.isPinchGestureEnabled, true);
    assert.strictEqual(writes.length, 1);
    switches[1].onToggle();
    dispose();
    callbacks[4](true);
    await flush();
    assert.strictEqual(writes.length, 1);
  });

  for (const failure of ["shortcuts", "banner", "settings", null]) {
    it(`keeps auxiliary startup failures separate from required settings (${failure})`, async () => {
      const screens = [],
        stores = [],
        seen = [];
      const page = load(
        "settings.tsx",
        {
          "solid-js": solid,
          "solid-js/web": { render: (view) => screens.push(view()) },
          "./settings.module.scss": {},
          "./settings-store": {
            createSettingsStore: (props) => {
              stores.push(props);
              return {};
            },
          },
          "./settings-form": {},
          "./quick-settings": {},
          "../api/settings": {
            areShortcutsSet: async () => {
              if (failure === "shortcuts") throw Error("unavailable");
              return false;
            },
            getShortcutsBannerSeen: async () => {
              if (failure === "banner") throw Error("unavailable");
              return false;
            },
            markShortcutsBannerSeen: async () => seen.push(true),
          },
          "../theme/use-theme-mode": {},
          "../theme/apply-theme": {},
          "./page-host": {},
        },
        {
          document: { body: {} },
          jsx: (type, props, ...children) => ({ type, props, children }),
        }
      );
      await page.renderSettingsPage(
        {
          getSettingsObject: async () => {
            if (failure === "settings") throw Error("unavailable");
            return { themeMode: "light" };
          },
        },
        true
      );
      if (failure === "settings") {
        assert.strictEqual(stores.length, 0);
        assert.strictEqual(
          screens[0].children[0].children[0],
          "Settings unavailable"
        );
      } else {
        assert.strictEqual(stores.length, 1);
        assert.strictEqual(typeof screens[0].type, "function");
        assert.strictEqual(
          stores[0].areShortcutsEnabled,
          failure === "shortcuts" ? undefined : false
        );
        assert.strictEqual(
          stores[0].isShortcutsBannerVisible,
          failure === null
        );
        assert.strictEqual(seen.length, failure === null ? 1 : 0);
      }
    });
  }
});
