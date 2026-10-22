import assert from "assert";
import { subscribeTabPreviewInvalidation } from "./previews";

function createEvent<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>();
  return {
    listeners,
    addListener: (listener: (...args: Args) => void) => listeners.add(listener),
    removeListener: (listener: (...args: Args) => void) =>
      listeners.delete(listener),
    fire: (...args: Args) => listeners.forEach((listener) => listener(...args)),
  };
}

describe("Preview invalidation subscription", () => {
  it("keeps original invalidation filters and releases only its own listeners", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    const settings =
      createEvent<[{ [key: string]: chrome.storage.StorageChange }, string]>();
    const permissions = createEvent<[chrome.permissions.Permissions]>();
    const removed = createEvent<[number]>();
    const updated = createEvent<[number, chrome.tabs.TabChangeInfo]>();
    const other = () => {};
    settings.addListener(other);
    const seen: unknown[] = [];
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        storage: { onChanged: settings },
        permissions: { onRemoved: permissions },
        tabs: { onRemoved: removed, onUpdated: updated },
      },
    });
    try {
      const dispose = subscribeTabPreviewInvalidation({
        onEnabledChanged: (enabled) => seen.push(["enabled", enabled]),
        onPermissionRemoved: () => seen.push("permission"),
        onTabRemoved: (id) => seen.push(["removed", id]),
        onTabNavigated: (id) => seen.push(["navigation", id]),
      });
      settings.fire({ settings: {} }, "session");
      settings.fire({ unrelated: {} }, "local");
      settings.fire({ settings: {} }, "local");
      settings.fire(
        { settings: { newValue: { isTabPreviewEnabled: true } } },
        "local"
      );
      permissions.fire({ permissions: ["tabs"] });
      permissions.fire({ origins: ["https://example.com/*"] });
      updated.fire(2, { title: "New title" });
      updated.fire(2, { url: "https://example.com/new" });
      updated.fire(3, { status: "loading" });
      removed.fire(4);
      assert.deepStrictEqual(seen, [
        ["enabled", false],
        ["enabled", true],
        "permission",
        ["navigation", 2],
        ["navigation", 3],
        ["removed", 4],
      ]);
      dispose();
      assert.deepStrictEqual([...settings.listeners], [other]);
      assert.strictEqual(permissions.listeners.size, 0);
      assert.strictEqual(removed.listeners.size, 0);
      assert.strictEqual(updated.listeners.size, 0);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "chrome", descriptor);
      else Reflect.deleteProperty(globalThis, "chrome");
    }
  });
});
