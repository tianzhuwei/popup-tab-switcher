import type { ISettings } from "../settings/contracts";
import type { IInferenceTrace } from "../activity/trace-contracts";

export type PopupGesture = "pinch" | "hold";

export interface IPageGestureSettings {
  isPinchGestureEnabled: boolean;
  isHoldGestureEnabled: boolean;
  holdGestureDelay: number;
}

export interface IPopupPoint {
  x: number;
  y: number;
}

export interface IPopupModel {
  settings: ISettings;
  tabs: chrome.tabs.Tab[];
  zoomFactor: number;
  pinnedTabIds: number[];
  activeTabId: number | undefined;
  previousTabId: number | undefined;
  tabVisitRanks: Record<string, number>;
  tabProbabilities: Record<string, number>;
  tabPreviewIds: number[];
  rankingPending: boolean;
  rankingTrace?: IInferenceTrace;
}

export enum SwitcherMessage {
  DEMO_SETTINGS = "DEMO_SETTINGS",
  SELECT_TAB = "SELECT_TAB",
  OpenPopupFromGesture = "OpenPopupFromGesture",
  ShowPopupFromGesture = "ShowPopupFromGesture",
  ProbePopup = "ProbePopup",
  GetPageGestureSettings = "GetPageGestureSettings",
  SetPageGestureSettings = "SetPageGestureSettings",
  CLOSE_POPUP = "CLOSE_POPUP",
  ContentScriptStarted = "ContentScriptStarted",
  ContentScriptStopped = "ContentScriptStopped",
  GET_MODEL = "GET_MODEL",
}

export function demoSettings(previewId: string, traceId?: string) {
  return {
    type: SwitcherMessage.DEMO_SETTINGS,
    previewId,
    ...(traceId ? { traceId } : {}),
  } as const;
}

export function selectTab(increment: number, traceId?: string) {
  return {
    type: SwitcherMessage.SELECT_TAB,
    increment,
    ...(traceId ? { traceId } : {}),
  } as const;
}

export function openPopupFromGesture(
  point: IPopupPoint,
  requestId: string,
  gesture: PopupGesture = "pinch"
) {
  return {
    type: SwitcherMessage.OpenPopupFromGesture,
    point,
    requestId,
    gesture,
  } as const;
}

export function showPopupFromGesture(
  point: IPopupPoint,
  requestId: string,
  gesture: PopupGesture
) {
  return {
    type: SwitcherMessage.ShowPopupFromGesture,
    point,
    requestId,
    gesture,
  } as const;
}

export function probePopup(traceId?: string) {
  return {
    type: SwitcherMessage.ProbePopup,
    ...(traceId ? { traceId } : {}),
  } as const;
}

export function getPageGestureSettings() {
  return { type: SwitcherMessage.GetPageGestureSettings } as const;
}

export function setPageGestureSettings(settings: IPageGestureSettings) {
  return { type: SwitcherMessage.SetPageGestureSettings, settings } as const;
}

export function closePopup(previewId?: string) {
  return {
    type: SwitcherMessage.CLOSE_POPUP,
    ...(previewId ? { previewId } : {}),
  } as const;
}

export function contentScriptStarted() {
  return { type: SwitcherMessage.ContentScriptStarted } as const;
}

export function contentScriptStopped() {
  return { type: SwitcherMessage.ContentScriptStopped } as const;
}

export function getModel(popupId?: string, previewId?: string) {
  return {
    type: SwitcherMessage.GET_MODEL,
    popupId,
    ...(previewId ? { previewId } : {}),
  } as const;
}

export interface ISwitcherMessages {
  [SwitcherMessage.DEMO_SETTINGS]: ReturnType<typeof demoSettings>;
  [SwitcherMessage.SELECT_TAB]: ReturnType<typeof selectTab>;
  [SwitcherMessage.OpenPopupFromGesture]: ReturnType<
    typeof openPopupFromGesture
  >;
  [SwitcherMessage.ShowPopupFromGesture]: ReturnType<
    typeof showPopupFromGesture
  >;
  [SwitcherMessage.ProbePopup]: ReturnType<typeof probePopup>;
  [SwitcherMessage.GetPageGestureSettings]: ReturnType<
    typeof getPageGestureSettings
  >;
  [SwitcherMessage.SetPageGestureSettings]: ReturnType<
    typeof setPageGestureSettings
  >;
  [SwitcherMessage.CLOSE_POPUP]: ReturnType<typeof closePopup>;
  [SwitcherMessage.ContentScriptStarted]: ReturnType<
    typeof contentScriptStarted
  >;
  [SwitcherMessage.ContentScriptStopped]: ReturnType<
    typeof contentScriptStopped
  >;
  [SwitcherMessage.GET_MODEL]: ReturnType<typeof getModel>;
}

export interface ISwitcherResponses {
  [SwitcherMessage.DEMO_SETTINGS]: void;
  [SwitcherMessage.SELECT_TAB]: boolean;
  [SwitcherMessage.OpenPopupFromGesture]: boolean;
  [SwitcherMessage.ShowPopupFromGesture]: boolean;
  [SwitcherMessage.ProbePopup]: boolean;
  [SwitcherMessage.GetPageGestureSettings]: IPageGestureSettings;
  [SwitcherMessage.SetPageGestureSettings]: void;
  [SwitcherMessage.CLOSE_POPUP]: void;
  [SwitcherMessage.ContentScriptStarted]: void;
  [SwitcherMessage.ContentScriptStopped]: void;
  [SwitcherMessage.GET_MODEL]: IPopupModel | undefined;
}
