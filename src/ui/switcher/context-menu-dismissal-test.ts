import assert from "assert";
import { subscribeContextMenuDismissal } from "./context-menu-dismissal";
import { createOpeningSession } from "../../modules/switcher/opening-policy";

function fixture(handleInternal?: (event: Event) => boolean) {
  let listener: EventListener | undefined;
  let active = true;
  let demo = false;
  let dismissals = 0;
  let defaultBlocked = false;
  let propagationBlocked = false;
  const dispose = subscribeContextMenuDismissal(
    {
      shouldDismiss: () => active && !demo,
      handleInternal,
      dismiss: () => {
        dismissals++;
        active = false;
      },
    },
    {
      addEventListener(type, callback, capture) {
        assert.strictEqual(type, "contextmenu");
        assert.strictEqual(capture, true);
        listener = callback as EventListener;
      },
      removeEventListener(type, callback, capture) {
        assert.strictEqual(type, "contextmenu");
        assert.strictEqual(capture, true);
        assert.strictEqual(callback, listener);
        listener = undefined;
      },
    }
  );
  return {
    dispose,
    setActive: (value: boolean) => {
      active = value;
    },
    setDemo: (value: boolean) => {
      demo = value;
    },
    dismissals: () => dismissals,
    blocked: () => defaultBlocked || propagationBlocked,
    emit(changes: object = {}) {
      listener?.({
        isTrusted: true,
        button: 2,
        preventDefault: () => {
          defaultBlocked = true;
        },
        stopPropagation: () => {
          propagationBlocked = true;
        },
        stopImmediatePropagation: () => {
          propagationBlocked = true;
        },
        ...changes,
      } as unknown as Event);
    },
  };
}

describe("Context menu popup dismissal", () => {
  it("handles trusted internal menus without dismissing and preserves native menus elsewhere", () => {
    let internal = true;
    let handled = 0;
    const f = fixture((event) => {
      handled++;
      if (!internal) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    });
    f.emit({ isTrusted: false });
    assert.strictEqual(handled, 0);
    f.emit();
    assert.strictEqual(f.dismissals(), 0);
    assert.strictEqual(f.blocked(), true);
    internal = false;
    f.emit();
    assert.strictEqual(f.dismissals(), 1);
    assert.strictEqual(handled, 2);
    f.dispose();
  });
  it("dismisses immediately without window blur and leaves the native menu untouched", () => {
    const f = fixture();
    f.emit();
    assert.strictEqual(f.dismissals(), 1);
    assert.strictEqual(f.blocked(), false);
    f.emit();
    assert.strictEqual(f.dismissals(), 1);
    f.dispose();
  });

  it("also handles keyboard menus and page-cancelled menu events", () => {
    const f = fixture();
    f.emit({ button: 0, defaultPrevented: true });
    assert.strictEqual(f.dismissals(), 1);
    assert.strictEqual(f.blocked(), false);
    f.dispose();
  });

  it("ignores page-generated events, closed popups and settings demos", () => {
    const f = fixture();
    f.emit({ isTrusted: false });
    f.setActive(false);
    f.emit();
    f.setActive(true);
    f.setDemo(true);
    f.emit();
    assert.strictEqual(f.dismissals(), 0);
    f.setDemo(false);
    f.emit();
    assert.strictEqual(f.dismissals(), 1);
    f.dispose();
  });

  it("removes its capture listener when the popup host is disposed", () => {
    const f = fixture();
    f.dispose();
    f.emit();
    assert.strictEqual(f.dismissals(), 0);
  });

  it("revokes a gesture request before its first popup host has mounted", async () => {
    let requestId: string | undefined = "pending-gesture";
    const deliveredId = requestId;
    let listener!: EventListener;
    let shown = false;
    const dispose = subscribeContextMenuDismissal(
      {
        shouldDismiss: () => Boolean(requestId),
        dismiss: () => {
          requestId = undefined;
        },
      },
      {
        addEventListener: (_type, callback) => {
          listener = callback as EventListener;
        },
        removeEventListener: () => {},
      }
    );
    listener({ isTrusted: true } as Event);
    await Promise.resolve();
    if (requestId === deliveredId) shown = true;
    assert.strictEqual(shown, false);
    assert.strictEqual(requestId, undefined);
    dispose();
  });

  it("invalidates an opening before its delayed response can show behind a menu", async () => {
    let sequence = 0;
    const opening = createOpeningSession(
      () => `opening-${++sequence}`,
      () => 0
    );
    const old = opening.begin();
    let resolve!: () => void;
    const response = new Promise<void>((done) => {
      resolve = done;
    });
    let shown: string | undefined;
    const pending = opening.enqueue(async () => {
      await response;
      if (opening.opening === old) shown = old.id;
    });
    let listener!: EventListener;
    const dispose = subscribeContextMenuDismissal(
      {
        shouldDismiss: () => Boolean(opening.opening),
        dismiss: () => opening.invalidate(),
      },
      {
        addEventListener: (_type, callback) => {
          listener = callback as EventListener;
        },
        removeEventListener: () => {},
      }
    );
    listener({ isTrusted: true } as Event);
    assert.strictEqual(opening.opening, undefined);
    const next = opening.begin();
    await opening.enqueue(async () => {
      shown = next.id;
    });
    resolve();
    await pending;
    assert.strictEqual(shown, next.id);
    dispose();
  });
});
