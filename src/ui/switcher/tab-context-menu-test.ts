import assert from "assert";
import {
  createTabContextMenu,
  getTabContextMenuPosition,
} from "./tab-context-menu";
import type {
  ITabContextResult,
  ITabContextActionResult,
  TabContextAction,
} from "../../modules/tabs/contracts";

interface IDeferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: () => void;
}

function deferred<T>(): IDeferred<T> {
  let resolve!: (value: T) => void;
  let reject!: () => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function ready(tabId = 10, hasGroupPermission = false): ITabContextResult {
  return {
    status: "ready",
    tabId,
    windowId: 20,
    groupId: -1,
    isPinned: false,
    hasGroupPermission,
    groups: [],
  };
}

function fixture() {
  const loads: {
    tabId: number;
    permission: boolean;
    reply: IDeferred<ITabContextResult>;
  }[] = [];
  const actions: {
    tabId: number;
    action: TabContextAction;
    groupId?: number;
    reply: IDeferred<ITabContextActionResult>;
  }[] = [];
  const busy: boolean[] = [];
  let opened = 0;
  let closed = 0;
  let completed = 0;
  const menu = createTabContextMenu({
    getContext(tabId, permission = false) {
      const reply = deferred<ITabContextResult>();
      loads.push({ tabId, permission, reply });
      return reply.promise;
    },
    performAction(tabId, action, groupId) {
      const reply = deferred<ITabContextActionResult>();
      actions.push({ tabId, action, groupId, reply });
      return reply.promise;
    },
    onOpen: () => {
      opened++;
    },
    onClose: () => {
      closed++;
    },
    onComplete: () => {
      completed++;
    },
    onBusyChange: (value) => busy.push(value),
  });
  return {
    menu,
    loads,
    actions,
    busy,
    counts: () => ({ opened, closed, completed }),
  };
}

describe("Tab context menu ownership", () => {
  it("opens with a fixed target and reads metadata without activation or permission requests", async () => {
    const f = fixture();
    f.menu.open(10, { x: 100, y: 120 });
    assert.strictEqual(f.loads.length, 1);
    assert.strictEqual(f.loads[0].permission, false);
    assert.strictEqual(f.loads[0].tabId, 10);
    assert.strictEqual(f.actions.length, 0);
    assert.deepStrictEqual(f.busy, []);
    f.loads[0].reply.resolve(ready());
    await Promise.resolve();
    assert.strictEqual(f.menu.state()?.context?.tabId, 10);
    assert.strictEqual(f.menu.state()?.pending, false);
    assert.deepStrictEqual(f.counts(), { opened: 1, closed: 0, completed: 0 });
    f.menu.close();
  });

  it("ignores metadata for a closed or replaced menu", async () => {
    const f = fixture();
    f.menu.open(10, { x: 10, y: 10 });
    f.menu.open(11, { x: 20, y: 20 });
    f.loads[1].reply.resolve(ready(11));
    await Promise.resolve();
    f.loads[0].reply.resolve(ready(10));
    await Promise.resolve();
    assert.strictEqual(f.menu.state()?.tabId, 11);
    assert.strictEqual(f.menu.state()?.context?.tabId, 11);
    f.menu.retry();
    f.menu.close();
    f.loads[2].reply.resolve(ready(11));
    await Promise.resolve();
    assert.strictEqual(f.menu.state(), undefined);
  });

  it("requests permission only on explicit grouping and recovers after denial", async () => {
    const f = fixture();
    f.menu.open(10, { x: 0, y: 0 });
    f.loads[0].reply.resolve(ready());
    await Promise.resolve();
    f.menu.groups();
    assert.strictEqual(f.menu.state()?.view, "groups");
    assert.strictEqual(f.loads[1].permission, true);
    await f.menu.perform("new-group");
    assert.strictEqual(f.actions.length, 0);
    f.loads[1].reply.resolve({
      status: "permission-denied",
      hasGroupPermission: false,
      groups: [],
    });
    await Promise.resolve();
    assert.ok(f.menu.state()?.error);
    assert.deepStrictEqual(f.busy, [true, false]);
    f.menu.groups();
    f.loads[2].reply.resolve({
      ...ready(10, true),
      groups: [{ id: 7, title: "Work", color: "blue" }],
    });
    await Promise.resolve();
    const operation = f.menu.perform("add-to-group", 7);
    assert.deepStrictEqual(
      f.actions.map(({ tabId, action, groupId }) => ({
        tabId,
        action,
        groupId,
      })),
      [{ tabId: 10, action: "add-to-group", groupId: 7 }]
    );
    f.actions[0].reply.resolve({ status: "done" });
    await operation;
    assert.strictEqual(f.menu.state(), undefined);
    assert.strictEqual(f.counts().completed, 1);
    assert.deepStrictEqual(f.busy, [true, false, true, false, true, false]);
  });

  it("reuses granted group access, supports Back and leaves Chrome-pinned tabs alone", async () => {
    const f = fixture();
    f.menu.open(10, { x: 0, y: 0 });
    f.loads[0].reply.resolve(ready(10, true));
    await Promise.resolve();
    f.menu.groups();
    assert.strictEqual(f.loads[1].permission, false);
    f.loads[1].reply.resolve(ready(10, true));
    await Promise.resolve();
    f.menu.back();
    assert.strictEqual(f.menu.state()?.view, "main");
    f.menu.retry();
    f.loads[2].reply.resolve({ ...ready(10, true), isPinned: true });
    await Promise.resolve();
    f.menu.groups();
    assert.strictEqual(f.loads.length, 3);
    assert.strictEqual(f.menu.state()?.view, "main");
    f.menu.close();
  });

  it("runs a deliberate action once and contains a failed operation", async () => {
    const f = fixture();
    f.menu.open(10, { x: 0, y: 0 });
    f.loads[0].reply.resolve(ready());
    await Promise.resolve();
    const first = f.menu.perform("duplicate");
    await f.menu.perform("duplicate");
    assert.strictEqual(f.actions.length, 1);
    f.actions[0].reply.reject();
    await first;
    assert.strictEqual(f.menu.state()?.pending, false);
    assert.ok(f.menu.state()?.error);
    assert.strictEqual(f.counts().completed, 0);
    assert.deepStrictEqual(f.busy, [true, false]);
    f.menu.close();
  });

  it("does not let a late action close a new menu or release its permission guard", async () => {
    const f = fixture();
    f.menu.open(10, { x: 0, y: 0 });
    f.loads[0].reply.resolve(ready());
    await Promise.resolve();
    const old = f.menu.perform("move-to-window");
    f.menu.open(11, { x: 10, y: 10 });
    f.loads[1].reply.resolve(ready(11));
    await Promise.resolve();
    f.menu.groups();
    f.actions[0].reply.resolve({ status: "done" });
    await old;
    assert.strictEqual(f.menu.state()?.tabId, 11);
    assert.strictEqual(f.menu.state()?.pending, true);
    assert.strictEqual(f.counts().completed, 0);
    assert.deepStrictEqual(f.busy, [true, false, true]);
    f.menu.close();
    f.loads[2].reply.resolve(ready(11, true));
    await Promise.resolve();
    assert.strictEqual(f.menu.state(), undefined);
    assert.deepStrictEqual(f.busy, [true, false, true, false]);
  });

  it("contains failed metadata reads without requesting permission on retry", async () => {
    const f = fixture();
    f.menu.open(10, { x: 0, y: 0 });
    f.loads[0].reply.reject();
    await Promise.resolve();
    assert.ok(f.menu.state()?.error);
    f.menu.retry();
    f.loads[1].reply.resolve(ready());
    await Promise.resolve();
    assert.deepStrictEqual(
      f.loads.map((load) => load.permission),
      [false, false]
    );
    assert.strictEqual(f.menu.state()?.error, "");
    f.menu.close();
  });
});

describe("Tab context menu viewport placement", () => {
  const size = { width: 232, height: 180 };
  const viewport = { width: 1000, height: 700 };

  it("opens at the pointer when there is space", () => {
    assert.deepStrictEqual(
      getTabContextMenuPosition({ x: 300, y: 200 }, size, viewport, 8),
      { left: 300, top: 200 }
    );
  });

  it("flips at the right edge and clamps above the bottom edge", () => {
    assert.deepStrictEqual(
      getTabContextMenuPosition({ x: 990, y: 690 }, size, viewport, 8),
      { left: 758, top: 512 }
    );
  });

  it("uses the supplied zoom-scaled margin at the top and left", () => {
    assert.deepStrictEqual(
      getTabContextMenuPosition({ x: -2, y: -4 }, size, viewport, 4),
      { left: 4, top: 4 }
    );
  });
});
