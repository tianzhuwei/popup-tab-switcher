import type { IHandlers } from "../../platform/messaging/dispatcher";
import { RankingMessage as Message } from "./contracts";
import type { IRankingMessages, IRankingResponses } from "./contracts";
import {
  defaultSmartRankingConfig,
  normalizeSmartRankingProviders,
} from "./config";
import {
  getSmartRankingSettings,
  saveSmartRankingConfig,
  setSmartRankingEnabled,
} from "./service";
import { testSmartRankingConfig } from "./connection-check";

export const rankingHandlers: Partial<
  IHandlers<IRankingMessages, IRankingResponses>
> = {
  [Message.GetSmartRankingSettings]: async (_m, sender) => {
    if (!isRankingSettingsSender(sender)) return deniedRankingSettings();
    return getSmartRankingSettings();
  },
  [Message.SetSmartRankingConfig]: async ({ config, providers }, sender) => {
    if (!isRankingSettingsSender(sender)) return deniedRankingSettings();
    return saveSmartRankingConfig(config, providers);
  },
  [Message.SetSmartRankingEnabled]: async ({ enabled }, sender) => {
    if (!isRankingSettingsSender(sender)) return deniedRankingSettings();
    return setSmartRankingEnabled(enabled);
  },
  [Message.TestSmartRankingConfig]: async ({ config }, sender) => {
    if (!isRankingSettingsSender(sender)) {
      return {
        ok: false,
        message: "Open the extension settings to test smart ranking.",
      };
    }
    return testSmartRankingConfig(config);
  },
};

function isRankingSettingsSender(
  sender: chrome.runtime.MessageSender
): boolean {
  if (
    sender.id !== chrome.runtime.id ||
    (sender.frameId !== undefined && sender.frameId !== 0)
  )
    return false;
  const popup = chrome.runtime.getURL("settings/index.html");
  const options = chrome.runtime.getURL("options/index.html");
  return (
    sender.url === popup ||
    ["", "#preferences", "#smart-ranking", "#data", "#overview"].some(
      (hash) => sender.url === `${options}${hash}`
    )
  );
}

function deniedRankingSettings() {
  return {
    config: { ...defaultSmartRankingConfig },
    providers: normalizeSmartRankingProviders(
      undefined,
      defaultSmartRankingConfig
    ),
    status: {
      state: "error" as const,
      message: "Open the extension settings to configure smart ranking.",
    },
  };
}
