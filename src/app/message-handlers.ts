import * as runtimeDebug from "../platform/logging/runtime-debug-contracts";
import { createRuntimeDebugHandlers } from "../platform/logging/runtime-debug-store";
import * as switcher from "../modules/switcher/contracts";
import * as tabs from "../modules/tabs/contracts";
import * as ranking from "../modules/ranking/contracts";
import * as previews from "../modules/previews/contracts";
import * as settings from "../modules/settings/contracts";
import * as activity from "../modules/activity/trace-contracts";
import * as diagnostics from "../modules/activity/diagnostics/contracts";
import * as learning from "../modules/activity/learning-contracts";
import * as statistics from "../modules/activity/statistics/contracts";
import { createStatisticsHandlers } from "../modules/activity/statistics/handlers";
import { prepareStatisticsFocus } from "../modules/activity/focus/observer";
import { createLearningHandlers } from "../modules/activity/learning-handlers";
import { getSmartRankingReadinessStatus } from "../modules/ranking/service";
import { handleMessage } from "../platform/messaging/dispatcher";
import type { IHandlers } from "../platform/messaging/dispatcher";
import { switcherHandlers } from "../modules/switcher/handlers";
import { tabHandlers } from "../modules/tabs/handlers";
import { rankingHandlers } from "../modules/ranking/handlers";
import { previewHandlers } from "../modules/previews/handlers";
import { settingsHandlers } from "./settings-handlers";
import { activityHandlers } from "../modules/activity/handlers";
import { diagnosticsHandlers } from "./diagnostics-handlers";

export const Message = {
  ...switcher.SwitcherMessage,
  ...tabs.TabsMessage,
  ...ranking.RankingMessage,
  ...previews.PreviewsMessage,
  ...settings.SettingsMessage,
  ...activity.ActivityMessage,
  ...diagnostics.DiagnosticsMessage,
  ...learning.LearningMessage,
  ...statistics.StatisticsMessage,
  ...runtimeDebug.RuntimeDebugMessage,
};

type IBackgroundMessages = switcher.ISwitcherMessages &
  tabs.ITabsMessages &
  ranking.IRankingMessages &
  previews.IPreviewsMessages &
  settings.ISettingsMessages &
  activity.IActivityMessages &
  diagnostics.IDiagnosticsMessages &
  learning.ILearningMessages &
  statistics.IStatisticsMessages &
  runtimeDebug.IRuntimeDebugMessages;
type IBackgroundResponses = switcher.ISwitcherResponses &
  tabs.ITabsResponses &
  ranking.IRankingResponses &
  previews.IPreviewsResponses &
  settings.ISettingsResponses &
  activity.IActivityResponses &
  diagnostics.IDiagnosticsResponses &
  learning.ILearningResponses &
  statistics.IStatisticsResponses &
  runtimeDebug.IRuntimeDebugResponses;
type IBackgroundHandlers = IHandlers<IBackgroundMessages, IBackgroundResponses>;

export function createBackgroundMessageListener(
  handlers: Partial<IBackgroundHandlers>
) {
  const dispatch = handleMessage<IBackgroundMessages, IBackgroundResponses>(
    handlers,
    {
      messageTypes: Object.values(Message),
      quietTypes: [
        Message.GetTabPreview,
        Message.GetSmartRankingSettings,
        Message.SetSmartRankingConfig,
        Message.SetSmartRankingEnabled,
        Message.TestSmartRankingConfig,
        Message.SWITCH_TAB,
        Message.BeginDecision,
        Message.RecordDecision,
        Message.ProbeDecision,
        ...Object.values(diagnostics.DiagnosticsMessage),
        ...Object.values(learning.LearningMessage),
        ...Object.values(statistics.StatisticsMessage),
        ...Object.values(runtimeDebug.RuntimeDebugMessage),
      ],
    }
  );
  return (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ) => {
    if (
      message &&
      typeof message === "object" &&
      (message as { type?: unknown }).type ===
        runtimeDebug.RuntimeDebugMessage.RuntimeDebugStateChanged
    )
      return;
    return dispatch(message, sender, sendResponse);
  };
}

export function createBackgroundMessageHandlers(): Partial<IBackgroundHandlers> {
  return {
    ...createRuntimeDebugHandlers(),
    ...tabHandlers,
    ...switcherHandlers,
    ...previewHandlers,
    ...settingsHandlers,
    ...rankingHandlers,
    ...activityHandlers,
    ...diagnosticsHandlers,
    ...createLearningHandlers(undefined, getSmartRankingReadinessStatus),
    ...createStatisticsHandlers({ prepareFocus: prepareStatisticsFocus }),
  };
}
