import type { IInferenceTrace } from "../activity/trace-contracts";

export type RankingProvider = "bailian" | "jev";

export interface ISmartRankingConfig {
  enabled: boolean;
  provider: RankingProvider;
  endpoint: string;
  apiKey: string;
}

export interface ISmartRankingProviderConfig {
  endpoint: string;
  apiKey: string;
}

export type ISmartRankingProviders = Record<
  RankingProvider,
  ISmartRankingProviderConfig
>;

export interface ISmartRankingStatus {
  state: "off" | "unconfigured" | "waiting" | "ready" | "error";
  message: string;
  updatedAt?: number;
}

export interface ISmartRankingSettings {
  config: ISmartRankingConfig;
  providers: ISmartRankingProviders;
  status: ISmartRankingStatus;
}

export interface ISmartRankingTestResult {
  ok: boolean;
  message: string;
  elapsedMs?: number;
}

export interface IPopupRankingUpdate {
  popupId: string;
  tabs: chrome.tabs.Tab[];
  tabVisitRanks: Record<string, number>;
  tabProbabilities: Record<string, number>;
  tabPreviewIds: number[];
  rankingTrace?: IInferenceTrace;
}

export enum RankingMessage {
  GetSmartRankingUpdate = "GetSmartRankingUpdate",
  GetSmartRankingSettings = "GetSmartRankingSettings",
  SetSmartRankingConfig = "SetSmartRankingConfig",
  SetSmartRankingEnabled = "SetSmartRankingEnabled",
  TestSmartRankingConfig = "TestSmartRankingConfig",
}

export function getSmartRankingUpdate(popupId: string) {
  return { type: RankingMessage.GetSmartRankingUpdate, popupId } as const;
}

export function getSmartRankingSettings() {
  return { type: RankingMessage.GetSmartRankingSettings } as const;
}

export function setSmartRankingConfig(
  config: ISmartRankingConfig,
  providers?: ISmartRankingProviders
) {
  return {
    type: RankingMessage.SetSmartRankingConfig,
    config,
    providers,
  } as const;
}

export function testSmartRankingConfig(config: ISmartRankingConfig) {
  return { type: RankingMessage.TestSmartRankingConfig, config } as const;
}

export function setSmartRankingEnabled(enabled: boolean) {
  return { type: RankingMessage.SetSmartRankingEnabled, enabled } as const;
}

export interface IRankingMessages {
  [RankingMessage.GetSmartRankingUpdate]: ReturnType<
    typeof getSmartRankingUpdate
  >;
  [RankingMessage.GetSmartRankingSettings]: ReturnType<
    typeof getSmartRankingSettings
  >;
  [RankingMessage.SetSmartRankingConfig]: ReturnType<
    typeof setSmartRankingConfig
  >;
  [RankingMessage.SetSmartRankingEnabled]: ReturnType<
    typeof setSmartRankingEnabled
  >;
  [RankingMessage.TestSmartRankingConfig]: ReturnType<
    typeof testSmartRankingConfig
  >;
}

export interface IRankingResponses {
  [RankingMessage.GetSmartRankingUpdate]: IPopupRankingUpdate | undefined;
  [RankingMessage.GetSmartRankingSettings]: ISmartRankingSettings;
  [RankingMessage.SetSmartRankingConfig]: ISmartRankingSettings;
  [RankingMessage.SetSmartRankingEnabled]: ISmartRankingSettings;
  [RankingMessage.TestSmartRankingConfig]: ISmartRankingTestResult;
}
