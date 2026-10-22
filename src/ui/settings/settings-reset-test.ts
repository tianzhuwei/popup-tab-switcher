import assert from "assert";
import { resetSettings } from "./settings-reset";

describe("settings reset coordination", () => {
  it("waits for a dispatched ranking save before resetting and reloading", async () => {
    const events: string[] = [];
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => (finishSave = resolve));
    let stored = "defaults";
    const pendingSave = saving.then(() => {
      stored = "old draft";
      events.push("save finished");
    });
    let visible = "old draft";
    const reset = resetSettings(
      async () => {
        stored = "defaults";
        events.push("reset finished");
      },
      {
        prepare: async () => {
          events.push("draft invalidated");
          await pendingSave;
        },
        reload: () => {
          visible = stored;
          events.push("reloaded");
        },
      }
    );
    await Promise.resolve();
    assert.deepStrictEqual(events, ["draft invalidated"]);
    finishSave();
    await reset;
    assert.strictEqual(stored, "defaults");
    assert.strictEqual(visible, "defaults");
    assert.deepStrictEqual(events, [
      "draft invalidated",
      "save finished",
      "reset finished",
      "reloaded",
    ]);
  });

  it("reloads actual values after a partially completed reset fails", async () => {
    let stored = "old draft";
    let visible = stored;
    const failure = new Error("reset interrupted");
    await assert.rejects(
      resetSettings(
        async () => {
          stored = "defaults";
          throw failure;
        },
        {
          prepare: async () => {},
          reload: () => (visible = stored),
        }
      ),
      (error) => error === failure
    );
    assert.strictEqual(visible, "defaults");
  });

  it("resets when the ranking section has never been opened", async () => {
    let resets = 0;
    await resetSettings(async () => {
      resets++;
    });
    assert.strictEqual(resets, 1);
  });
});
