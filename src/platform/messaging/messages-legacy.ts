import { ISettings } from "../../modules/settings/settings";
import { log } from "../logging/logger";
import {
  IWebsiteGroupingResult,
  IWebsiteGroupingState,
} from "../../modules/tabs/grouping-contracts";
import {
  ISmartRankingConfig,
  ISmartRankingProviders,
  ISmartRankingSettings,
  ISmartRankingTestResult,
} from "../../modules/ranking/config";

type MessageSender = chrome.runtime.MessageSender;
type ChromeTab = chrome.tabs.Tab;

export enum Message {
  CLOSE_POPUP = "CLOSE_POPUP",
  ContentScriptStarted = "ContentScriptStarted",
  ContentScriptStopped = "ContentScriptStopped",
  DEMO_SETTINGS = "DEMO_SETTINGS",
  SetSettings = "SetSettings",
  GetSettings = "GetSettings",
  GET_MODEL = "GET_MODEL",
  GetSmartRankingUpdate = "GetSmartRankingUpdate",
  SELECT_TAB = "SELECT_TAB",
  OpenPopupFromGesture = "OpenPopupFromGesture",
  ShowPopupFromGesture = "ShowPopupFromGesture",
  ProbePopup = "ProbePopup",
  GetPinchGestureState = "GetPinchGestureState",
  SetPinchGestureState = "SetPinchGestureState",
  SWITCH_TAB = "SWITCH_TAB",
  TogglePinTab = "TogglePinTab",
  CloseTab = "CloseTab",
  CreateTab = "CreateTab",
  GetWebsiteGroupingState = "GetWebsiteGroupingState",
  GroupTabsByWebsite = "GroupTabsByWebsite",
  UndoWebsiteGrouping = "UndoWebsiteGrouping",
  OpenTabPreview = "OpenTabPreview",
  GetTabPreview = "GetTabPreview",
  CloseTabPreview = "CloseTabPreview",
  GetSmartRankingSettings = "GetSmartRankingSettings",
  SetSmartRankingConfig = "SetSmartRankingConfig",
  TestSmartRankingConfig = "TestSmartRankingConfig",
}

export function demoSettings() {
  return { type: Message.DEMO_SETTINGS } as const;
}

export function switchTab(selectedTab: ChromeTab) {
  return { type: Message.SWITCH_TAB, selectedTab } as const;
}

export function selectTab(increment: number) {
  return {
    type: Message.SELECT_TAB,
    increment,
  } as const;
}

export interface IPopupPoint {
  x: number;
  y: number;
}

export function openPopupFromGesture(point: IPopupPoint, requestId: string) {
  return { type: Message.OpenPopupFromGesture, point, requestId } as const;
}

export function showPopupFromGesture(point: IPopupPoint, requestId: string) {
  return { type: Message.ShowPopupFromGesture, point, requestId } as const;
}

export function probePopup() {
  return { type: Message.ProbePopup } as const;
}

export function getPinchGestureState() {
  return { type: Message.GetPinchGestureState } as const;
}

export function setPinchGestureState(enabled: boolean) {
  return { type: Message.SetPinchGestureState, enabled } as const;
}

export function closePopup() {
  return { type: Message.CLOSE_POPUP } as const;
}

export function setSettings(settings?: Partial<ISettings>) {
  return { type: Message.SetSettings, settings } as const;
}

export function getSettings() {
  return { type: Message.GetSettings } as const;
}

export function contentScriptStarted() {
  return { type: Message.ContentScriptStarted } as const;
}

export function contentScriptStopped() {
  return { type: Message.ContentScriptStopped } as const;
}

export function getModel(popupId?: string) {
  return { type: Message.GET_MODEL, popupId } as const;
}

export function getSmartRankingUpdate(popupId: string) {
  return { type: Message.GetSmartRankingUpdate, popupId } as const;
}

export function togglePinTab(tabId: number) {
  return { type: Message.TogglePinTab, tabId } as const;
}

export function closeTab(tabId: number) {
  return { type: Message.CloseTab, tabId } as const;
}

export function createTab() {
  return { type: Message.CreateTab } as const;
}

export function getWebsiteGroupingState() {
  return { type: Message.GetWebsiteGroupingState } as const;
}

export function groupTabsByWebsite() {
  return { type: Message.GroupTabsByWebsite } as const;
}

export function undoWebsiteGrouping() {
  return { type: Message.UndoWebsiteGrouping } as const;
}

export function openTabPreview() {
  return { type: Message.OpenTabPreview } as const;
}

export function getTabPreview(token: string, tabId: number) {
  return { type: Message.GetTabPreview, token, tabId } as const;
}

export function closeTabPreview() {
  return { type: Message.CloseTabPreview } as const;
}

export function getSmartRankingSettings() {
  return { type: Message.GetSmartRankingSettings } as const;
}

export function setSmartRankingConfig(
  config: ISmartRankingConfig,
  providers?: ISmartRankingProviders
) {
  return { type: Message.SetSmartRankingConfig, config, providers } as const;
}

export function testSmartRankingConfig(config: ISmartRankingConfig) {
  return { type: Message.TestSmartRankingConfig, config } as const;
}

interface IMessageTypeToObjectMap {
  [Message.CLOSE_POPUP]: ReturnType<typeof closePopup>;
  [Message.ContentScriptStarted]: ReturnType<typeof contentScriptStarted>;
  [Message.ContentScriptStopped]: ReturnType<typeof contentScriptStopped>;
  [Message.DEMO_SETTINGS]: ReturnType<typeof demoSettings>;
  [Message.SetSettings]: ReturnType<typeof setSettings>;
  [Message.GetSettings]: ReturnType<typeof getSettings>;
  [Message.GET_MODEL]: ReturnType<typeof getModel>;
  [Message.GetSmartRankingUpdate]: ReturnType<typeof getSmartRankingUpdate>;
  [Message.SELECT_TAB]: ReturnType<typeof selectTab>;
  [Message.OpenPopupFromGesture]: ReturnType<typeof openPopupFromGesture>;
  [Message.ShowPopupFromGesture]: ReturnType<typeof showPopupFromGesture>;
  [Message.ProbePopup]: ReturnType<typeof probePopup>;
  [Message.GetPinchGestureState]: ReturnType<typeof getPinchGestureState>;
  [Message.SetPinchGestureState]: ReturnType<typeof setPinchGestureState>;
  [Message.SWITCH_TAB]: ReturnType<typeof switchTab>;
  [Message.TogglePinTab]: ReturnType<typeof togglePinTab>;
  [Message.CloseTab]: ReturnType<typeof closeTab>;
  [Message.CreateTab]: ReturnType<typeof createTab>;
  [Message.GetWebsiteGroupingState]: ReturnType<typeof getWebsiteGroupingState>;
  [Message.GroupTabsByWebsite]: ReturnType<typeof groupTabsByWebsite>;
  [Message.UndoWebsiteGrouping]: ReturnType<typeof undoWebsiteGrouping>;
  [Message.OpenTabPreview]: ReturnType<typeof openTabPreview>;
  [Message.GetTabPreview]: ReturnType<typeof getTabPreview>;
  [Message.CloseTabPreview]: ReturnType<typeof closeTabPreview>;
  [Message.GetSmartRankingSettings]: ReturnType<typeof getSmartRankingSettings>;
  [Message.SetSmartRankingConfig]: ReturnType<typeof setSmartRankingConfig>;
  [Message.TestSmartRankingConfig]: ReturnType<typeof testSmartRankingConfig>;
}

type IMessage = IMessageTypeToObjectMap[keyof IMessageTypeToObjectMap];

interface IGetModelResponse {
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
}

export interface IPopupRankingUpdate {
  popupId: string;
  tabs: chrome.tabs.Tab[];
  tabVisitRanks: Record<string, number>;
  tabProbabilities: Record<string, number>;
  tabPreviewIds: number[];
}

interface ISetSettingsResult {
  error?: string;
}

type IMessageResponse<Message extends IMessage> = Message extends
  | ReturnType<typeof openPopupFromGesture>
  | ReturnType<typeof showPopupFromGesture>
  | ReturnType<typeof probePopup>
  | ReturnType<typeof getPinchGestureState>
  ? boolean
  : Message extends ReturnType<typeof setSettings>
  ? ISetSettingsResult
  : Message extends ReturnType<typeof getModel>
  ? IGetModelResponse
  : Message extends ReturnType<typeof getSmartRankingUpdate>
  ? IPopupRankingUpdate | undefined
  : Message extends ReturnType<typeof getSettings>
  ? ISettings
  : Message extends ReturnType<typeof getWebsiteGroupingState>
  ? IWebsiteGroupingState
  : Message extends
      | ReturnType<typeof groupTabsByWebsite>
      | ReturnType<typeof undoWebsiteGrouping>
  ? IWebsiteGroupingResult
  : Message extends
      | ReturnType<typeof getSmartRankingSettings>
      | ReturnType<typeof setSmartRankingConfig>
  ? ISmartRankingSettings
  : Message extends ReturnType<typeof testSmartRankingConfig>
  ? ISmartRankingTestResult
  : Message extends ReturnType<typeof openTabPreview>
  ? string | undefined
  : Message extends ReturnType<typeof getTabPreview>
  ?
      | { dataUrl: string; width: number; height: number; capturedAt: number }
      | undefined
  : void;

export type IHandlers = {
  [key in Message]: (
    message: IMessageTypeToObjectMap[key],
    sender: MessageSender
  ) => IMessageResponse<IMessageTypeToObjectMap[key]> extends void
    ? void
    : Promise<IMessageResponse<IMessageTypeToObjectMap[key]>>;
};

function hasOwnProperty<X extends {}, Y extends PropertyKey>(
  obj: X,
  prop: Y
): obj is X & Record<Y, unknown> {
  return Object.prototype.hasOwnProperty.call(obj, prop);
}

function isTypedObject(object: unknown): object is { type: string } {
  return (
    typeof object === "object" &&
    object !== null &&
    hasOwnProperty(object, "type") &&
    typeof object.type === "string"
  );
}

function isMessage(message: { type: string }): message is IMessage {
  return hasOwnProperty(Message, message.type);
}

export function handleMessage(handlers: Partial<IHandlers>) {
  return (
    message: unknown,
    sender: MessageSender,
    sendResponse: (response?: unknown) => void
  ) => {
    if (!isTypedObject(message)) {
      console.error(
        "Message must have the 'type' property of string value.",
        message
      );
      return;
    }
    if (!isMessage(message)) {
      console.error("There is no message of such type in registry.", message);
      return;
    }
    const handler = handlers[message.type];
    if (!handler) {
      console.error(
        `There is no handler for the message.type = ${message.type}`,
        message
      );
      return;
    }
    if (
      message.type !== Message.GetTabPreview &&
      message.type !== Message.GetSmartRankingSettings &&
      message.type !== Message.SetSmartRankingConfig &&
      message.type !== Message.TestSmartRankingConfig
    ) {
      log(`[Message received]`, message);
    }
    const respond = (response: unknown) => {
      try {
        sendResponse(response);
      } catch {
        // The requesting page may have navigated or closed while awaiting us.
      }
    };
    const respondWithError = (error: unknown) => {
      log("[Message handler failed]", message.type, error);
      respond({
        __popupTabSwitcherError:
          error instanceof Error ? error.message : String(error),
      });
    };
    try {
      // @ts-expect-error
      // TODO: How to guarantee correspondence of a message and handler types?
      const response = handler(message, sender);
      if (response !== undefined) {
        Promise.resolve(response).then(respond, respondWithError);
        return true; // indicates that response will be sent asynchronously
      }
    } catch (error) {
      respondWithError(error);
    }
  };
}

/**
 * Wait for a response and propagate transport and handler failures. A deadline
 * is opt-in so user permission dialogs and model requests keep their own limits.
 */
export function sendMessageAndGetResponse<Message extends IMessage>(
  message: Message,
  timeoutMs?: number
): Promise<IMessageResponse<Message>> {
  return requestMessage<IMessageResponse<Message>>(
    (callback) => chrome.runtime.sendMessage(message, callback),
    timeoutMs
  );
}

export function sendTabMessageAndGetResponse<Message extends IMessage>(
  tabId: number,
  message: Message,
  options: chrome.tabs.MessageSendOptions & { documentId?: string } = {},
  timeoutMs?: number
): Promise<IMessageResponse<Message>> {
  return requestMessage<IMessageResponse<Message>>(
    (callback) => chrome.tabs.sendMessage(tabId, message, options, callback),
    timeoutMs
  );
}

function requestMessage<Response>(
  send: (callback: (response: unknown) => void) => void,
  timeoutMs?: number
): Promise<Response> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return false;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      return true;
    };
    if (timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        if (finish()) reject(new Error("Extension message timed out."));
      }, timeoutMs);
    }
    try {
      send((response) => {
        // Consume lastError even if a response arrives after our deadline.
        const error = chrome.runtime.lastError;
        if (!finish()) return;
        if (error) {
          reject(new Error(error.message || "Extension message failed."));
        } else if (
          typeof response === "object" &&
          response !== null &&
          hasOwnProperty(response, "__popupTabSwitcherError") &&
          typeof response.__popupTabSwitcherError === "string"
        ) {
          reject(new Error(response.__popupTabSwitcherError));
        } else {
          resolve(response as Response);
        }
      });
    } catch (error) {
      if (finish()) reject(error);
    }
  });
}
