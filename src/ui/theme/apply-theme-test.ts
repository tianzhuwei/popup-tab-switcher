import assert from "assert";
import { applyTheme, getThemeClasses, resolveThemeMode } from "./apply-theme";

describe("Theme roots", () => {
  it("keeps manual choices independent from the system theme", () => {
    assert.strictEqual(resolveThemeMode("light", true), false);
    assert.strictEqual(resolveThemeMode("dark", false), true);
    assert.strictEqual(resolveThemeMode("auto", true), true);
    assert.strictEqual(resolveThemeMode("auto", false), false);
  });

  it("applies the same existing classes to DOM and reactive hosts", () => {
    const classes = new Set(["card", "card_dark"]);
    const root = {
      classList: {
        toggle(name: string, enabled: boolean) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
      },
    } as HTMLElement;
    const names = { dark: "card_dark", enhanced: "card_enhanced" };
    const next = getThemeClasses(false, names, true);
    applyTheme(root, false, names, true);
    assert.deepStrictEqual(next, { card_dark: false, card_enhanced: true });
    assert.deepStrictEqual([...classes], ["card", "card_enhanced"]);
    assert.deepStrictEqual(getThemeClasses(true, { dark: "theme-dark" }), {
      "theme-dark": true,
    });
  });
});
