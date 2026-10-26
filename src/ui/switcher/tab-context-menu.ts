import { createSignal } from "solid-js";
import { getTabContext, performTabContextAction } from "../api/tabs";
import type {
  ITabContextResult,
  TabContextAction,
} from "../../modules/tabs/contracts";

export interface ITabContextMenuState {
  tabId: number;
  point: { x: number; y: number };
  view: "main" | "groups";
  context?: ITabContextResult;
  pending: boolean;
  error: string;
}

interface IOptions {
  onOpen: () => void;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onComplete: (action: TabContextAction) => void;
  getContext?: typeof getTabContext;
  performAction?: typeof performTabContextAction;
}

/** Each menu owns an immutable tab ID; late replies cannot retarget a new menu. */
export function createTabContextMenu(options: IOptions) {
  const getContext = options.getContext || getTabContext;
  const performAction = options.performAction || performTabContextAction;
  const [state, setState] = createSignal<ITabContextMenuState>();
  let revision = 0;
  let busyRevision: number | undefined;

  function close() {
    revision += 1;
    if (busyRevision !== undefined) {
      busyRevision = undefined;
      options.onBusyChange(false);
    }
    if (!state()) return;
    setState(undefined);
    options.onClose();
  }

  function beginBusy(current: number) {
    busyRevision = current;
    options.onBusyChange(true);
  }

  function endBusy(current: number) {
    if (busyRevision !== current) return;
    busyRevision = undefined;
    options.onBusyChange(false);
  }

  function isCurrent(current: number, tabId: number) {
    return current === revision && state()?.tabId === tabId;
  }

  async function load(requestPermission: boolean) {
    const menu = state();
    if (!menu) return;
    const current = ++revision;
    setState({ ...menu, pending: true, error: "" });
    if (requestPermission) beginBusy(current);
    try {
      const context = await getContext(menu.tabId, requestPermission);
      if (!isCurrent(current, menu.tabId)) return;
      setState(
        (value) =>
          value && {
            ...value,
            pending: false,
            context: context.status === "ready" ? context : value.context,
            error:
              context.status === "ready"
                ? ""
                : context.error || "Tab group access was not granted.",
          }
      );
    } catch {
      if (isCurrent(current, menu.tabId))
        setState(
          (value) =>
            value && {
              ...value,
              pending: false,
              error: "Unable to read this tab. Please try again.",
            }
        );
    } finally {
      endBusy(current);
    }
  }

  return {
    state,
    close,
    open(tabId: number, point: { x: number; y: number }) {
      close();
      setState({ tabId, point, view: "main", pending: true, error: "" });
      options.onOpen();
      void load(false);
    },
    back() {
      if (state()?.pending) return;
      setState((value) => value && { ...value, view: "main", error: "" });
    },
    groups() {
      const menu = state();
      if (!menu || menu.pending || menu.context?.isPinned) return;
      setState({ ...menu, view: "groups", error: "" });
      void load(!menu.context?.hasGroupPermission);
    },
    retry() {
      if (!state()?.pending) void load(false);
    },
    async perform(action: TabContextAction, groupId?: number) {
      const menu = state();
      if (!menu || menu.pending) return;
      const current = ++revision;
      setState({ ...menu, pending: true, error: "" });
      beginBusy(current);
      try {
        const result = await performAction(menu.tabId, action, groupId);
        if (!isCurrent(current, menu.tabId)) return;
        if (result.status === "done") {
          close();
          options.onComplete(action);
        } else {
          setState({
            ...menu,
            pending: false,
            error: result.error || "Tab group access was not granted.",
          });
        }
      } catch {
        if (isCurrent(current, menu.tabId))
          setState({
            ...menu,
            pending: false,
            error: "Unable to update this tab. Please try again.",
          });
      } finally {
        endBusy(current);
      }
    },
  };
}

/** Coordinates are viewport CSS pixels, including the page's current zoom. */
export function getTabContextMenuPosition(
  point: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin: number
) {
  const left =
    point.x + size.width + margin > viewport.width
      ? point.x - size.width
      : point.x;
  return {
    left: Math.max(
      margin,
      Math.min(left, viewport.width - size.width - margin)
    ),
    top: Math.max(
      margin,
      Math.min(point.y, viewport.height - size.height - margin)
    ),
  };
}
