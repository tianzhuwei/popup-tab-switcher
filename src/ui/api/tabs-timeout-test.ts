import assert from "assert";
import {
  getWebsiteGroupingState,
  groupTabsByWebsite,
  undoWebsiteGrouping,
  getTabContext,
  performTabContextAction,
} from "./tabs";

describe("Tab operation reply deadlines", () => {
  const names = ["chrome", "setTimeout", "clearTimeout"] as const;
  let descriptors: (PropertyDescriptor | undefined)[];
  let originalWarn: typeof console.warn;
  let sequence: number;
  let timers: Map<number, { callback: () => void; delay: number }>;
  let responses: ((result: unknown) => void)[];
  let messages: { type: string }[];
  let warnings: unknown[][];

  beforeEach(() => {
    descriptors = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    originalWarn = console.warn;
    sequence = 0;
    timers = new Map();
    responses = [];
    messages = [];
    warnings = [];
    console.warn = (...values) => {
      warnings.push(values);
    };
    Object.defineProperties(globalThis, {
      setTimeout: {
        configurable: true,
        value: (callback: () => void, delay: number) => {
          timers.set(++sequence, { callback, delay });
          return sequence;
        },
      },
      clearTimeout: {
        configurable: true,
        value: (id: number) => timers.delete(id),
      },
      chrome: {
        configurable: true,
        value: {
          runtime: {
            sendMessage: (
              message: { type: string },
              callback: (result: unknown) => void
            ) => {
              messages.push(message);
              responses.push(callback);
            },
          },
        },
      },
    });
  });

  afterEach(() => {
    console.warn = originalWarn;
    names.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  });

  it("bounds ordinary metadata reads and emits only message-type warnings", async () => {
    const rejected = [getWebsiteGroupingState(), getTabContext(10)].map(
      (reply) => assert.rejects(reply, /timed out/)
    );
    assert.strictEqual(messages.length, 2);
    for (const timer of [...timers.values()]) {
      assert.strictEqual(timer.delay, 5000);
      timer.callback();
    }
    await Promise.all(rejected);
    assert.strictEqual(timers.size, 0);
    assert.deepStrictEqual(
      warnings.map((warning) => warning[1]),
      ["GetWebsiteGroupingState", "GetTabContext"]
    );
  });

  it("gives explicit permission and grouping actions longer bounded waits without replay", async () => {
    const rejected = [
      getTabContext(10, true),
      groupTabsByWebsite(),
      undoWebsiteGrouping(),
      performTabContextAction(10, "add-to-group", 3),
    ].map((reply) => assert.rejects(reply, /timed out/));
    assert.strictEqual(messages.length, 4);
    for (const timer of [...timers.values()]) {
      assert.strictEqual(timer.delay, 60000);
      timer.callback();
    }
    await Promise.all(rejected);
    responses.forEach((reply) => reply({ status: "done" }));
    assert.strictEqual(messages.length, 4);
    assert.strictEqual(timers.size, 0);
  });

  it("clears normal reply timers without warning or changing results", async () => {
    const pending = getTabContext(10);
    const result = { status: "ready", hasGroupPermission: true, groups: [] };
    responses[0](result);
    assert.strictEqual(await pending, result);
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(warnings.length, 0);
  });
});
