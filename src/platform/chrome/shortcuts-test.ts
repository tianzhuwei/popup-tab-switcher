import assert from "assert";
import areShortcutsSet from "./shortcuts";

describe("Switcher shortcut availability", () => {
  let originalChrome: PropertyDescriptor | undefined;
  let commands: chrome.commands.Command[];

  beforeEach(() => {
    originalChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    commands = [];
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: { commands: { getAll: async () => commands } },
    });
  });

  afterEach(() => {
    if (originalChrome)
      Object.defineProperty(globalThis, "chrome", originalChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  it("accepts the switching command without a reverse shortcut", async () => {
    commands = [{ name: "next", shortcut: "Alt+Space" }];
    assert.strictEqual(await areShortcutsSet(), true);
  });

  it("ignores toolbar bindings when checking the switching shortcut", async () => {
    commands = [
      { name: "next", shortcut: "Alt+Space" },
      { name: "_execute_action", shortcut: "Alt+Y" },
    ];
    assert.strictEqual(await areShortcutsSet(), true);
    commands[0].shortcut = "";
    assert.strictEqual(await areShortcutsSet(), false);
  });

  it("rejects missing, blank and unrelated commands", async () => {
    for (const list of [
      [],
      [{ name: "_execute_action", shortcut: "Alt+Space" }],
      [{ name: "previous", shortcut: "Alt+Y" }],
      [{ name: "next" }],
      [{ name: "next", shortcut: " " }],
    ]) {
      commands = list;
      assert.strictEqual(await areShortcutsSet(), false);
    }
  });
});
