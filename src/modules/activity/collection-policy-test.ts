import assert from "assert";
import { ActivityCollectionPolicy } from "./collection-policy";

describe("Activity collection source policy", () => {
  it("does not temporarily disable persisted local-only collection on worker startup", () => {
    const applied: boolean[] = [];
    const policy = new ActivityCollectionPolicy((enabled) =>
      applied.push(enabled)
    );
    policy.setRanking(false);
    policy.setSuspended(false);
    assert.deepStrictEqual(applied, []);
    policy.setLocal(true);
    assert.deepStrictEqual(applied, [true]);
  });

  it("waits for the local option even when ranking starts enabled", () => {
    const applied: boolean[] = [];
    const policy = new ActivityCollectionPolicy((enabled) =>
      applied.push(enabled)
    );
    policy.setRanking(true);
    assert.deepStrictEqual(applied, []);
    policy.setLocal(false);
    assert.deepStrictEqual(applied, [true]);
  });

  it("waits for ranking startup recovery before admitting local-only collection", () => {
    let enabled = false;
    const policy = new ActivityCollectionPolicy((value) => (enabled = value));
    policy.setLocal(true);
    assert.strictEqual(enabled, false);
    policy.setRanking(false);
    assert.strictEqual(enabled, true);
    policy.setRanking(true);
    policy.setLocal(false);
    assert.strictEqual(enabled, true);
    policy.setRanking(false);
    assert.strictEqual(enabled, false);
  });

  it("keeps pending learning clear closed across changes to either source", () => {
    let enabled = false;
    const policy = new ActivityCollectionPolicy((value) => (enabled = value));
    policy.setRanking(true);
    policy.setLocal(false);
    assert.strictEqual(enabled, true);
    policy.setSuspended(true);
    policy.setLocal(true);
    policy.setRanking(false);
    assert.strictEqual(enabled, false);
    policy.setSuspended(false);
    assert.strictEqual(enabled, true);
  });
});
