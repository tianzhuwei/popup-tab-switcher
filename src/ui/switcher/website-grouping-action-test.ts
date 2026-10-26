import assert from "assert";
import { createWebsiteGroupingAction } from "./website-grouping-action";
import type { IWebsiteGroupingResult } from "../../modules/tabs/contracts";

function deferred() {
  let resolve!: (result: IWebsiteGroupingResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<IWebsiteGroupingResult>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const grouped: IWebsiteGroupingResult = {
  status: "grouped",
  groupCount: 1,
  canUndo: true,
};

function fixture() {
  let isOpen = true;
  const busy: boolean[] = [];
  const requests: { undo: boolean; reply: ReturnType<typeof deferred> }[] = [];
  const results: {
    result: IWebsiteGroupingResult;
    undo: boolean;
    wasUndoFocused: boolean;
  }[] = [];
  const failures: { error: unknown; undo: boolean }[] = [];
  const action = createWebsiteGroupingAction({
    isOpen: () => isOpen,
    onBusyChange: (value) => busy.push(value),
    perform(undo) {
      const reply = deferred();
      requests.push({ undo, reply });
      return reply.promise;
    },
    onResult: (result, undo, wasUndoFocused) =>
      results.push({ result, undo, wasUndoFocused }),
    onError: (error, undo) => failures.push({ error, undo }),
  });
  return {
    action,
    busy,
    requests,
    results,
    failures,
    close() {
      isOpen = false;
      action.invalidate();
    },
    reopen() {
      isOpen = true;
      return action.invalidate();
    },
  };
}

describe("Website grouping UI action lifetime", () => {
  it("performs a live action once and preserves the original undo focus fact", async () => {
    const f = fixture();
    const pending = f.action.run(true, true);
    await f.action.run(true, false);
    assert.strictEqual(f.requests.length, 1);
    assert.strictEqual(f.requests[0].undo, true);
    f.requests[0].reply.resolve({
      status: "undone",
      groupCount: 1,
      canUndo: false,
    });
    await pending;
    assert.deepStrictEqual(f.busy, [true, false]);
    assert.strictEqual(f.results.length, 1);
    assert.strictEqual(f.results[0].wasUndoFocused, true);
    assert.strictEqual(f.failures.length, 0);
  });

  it("releases busy on close immediately and ignores a late success after reopening", async () => {
    const f = fixture();
    const old = f.action.run(false);
    f.close();
    assert.deepStrictEqual(f.busy, [true, false]);
    const query = f.reopen();
    assert.strictEqual(f.action.isCurrent(query), true);
    f.requests[0].reply.resolve(grouped);
    await old;
    assert.deepStrictEqual(f.busy, [true, false]);
    assert.strictEqual(f.results.length, 0);
    assert.strictEqual(f.action.isCurrent(query), true);
  });

  it("does not let an old failure or finally release a new opening's action", async () => {
    const f = fixture();
    const old = f.action.run(false);
    f.close();
    f.reopen();
    const current = f.action.run(true);
    f.requests[0].reply.reject(new Error("old request failed"));
    await old;
    assert.deepStrictEqual(f.busy, [true, false, true]);
    assert.strictEqual(f.failures.length, 0);
    f.requests[1].reply.resolve(grouped);
    await current;
    assert.deepStrictEqual(f.busy, [true, false, true, false]);
    assert.strictEqual(f.results.length, 1);
    assert.strictEqual(f.results[0].undo, true);
  });

  it("invalidates an earlier undo query when an action starts and old queries on close", async () => {
    const f = fixture();
    const query = f.action.invalidate();
    assert.strictEqual(f.action.isCurrent(query), true);
    const pending = f.action.run(false);
    assert.strictEqual(f.action.isCurrent(query), false);
    f.requests[0].reply.resolve(grouped);
    await pending;
    assert.strictEqual(f.action.isCurrent(query), false);
    const nextQuery = f.action.invalidate();
    f.close();
    f.reopen();
    assert.strictEqual(f.action.isCurrent(nextQuery), false);
  });

  it("reports only live failures and allows an explicit later retry", async () => {
    const f = fixture();
    const first = f.action.run(false);
    f.requests[0].reply.reject(new Error("temporary failure"));
    await first;
    assert.strictEqual(f.failures.length, 1);
    assert.deepStrictEqual(f.busy, [true, false]);
    const retry = f.action.run(false);
    assert.strictEqual(f.requests.length, 2);
    f.requests[1].reply.resolve(grouped);
    await retry;
    assert.strictEqual(f.results.length, 1);
    assert.deepStrictEqual(f.busy, [true, false, true, false]);
  });

  it("disposes pending ownership once and never starts or reports another action", async () => {
    const f = fixture();
    const pending = f.action.run(false);
    f.action.dispose();
    f.action.dispose();
    f.requests[0].reply.reject(new Error("late failure"));
    await pending;
    await f.action.run(false);
    assert.deepStrictEqual(f.busy, [true, false]);
    assert.strictEqual(f.requests.length, 1);
    assert.strictEqual(f.results.length, 0);
    assert.strictEqual(f.failures.length, 0);
  });

  it("does not start actions while closed or report results before close invalidation runs", async () => {
    let isOpen = true;
    const reply = deferred();
    const busy: boolean[] = [];
    let reports = 0;
    const action = createWebsiteGroupingAction({
      isOpen: () => isOpen,
      onBusyChange: (value) => busy.push(value),
      perform: () => reply.promise,
      onResult: () => {
        reports++;
      },
      onError: () => {
        reports++;
      },
    });
    const pending = action.run(false);
    isOpen = false;
    reply.resolve(grouped);
    await pending;
    await action.run(false);
    assert.strictEqual(reports, 0);
    assert.deepStrictEqual(busy, [true, false]);
  });
});
