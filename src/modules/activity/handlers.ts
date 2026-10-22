import type { IHandlers } from "../../platform/messaging/dispatcher";
import { ActivityMessage } from "./trace-contracts";
import type { IActivityMessages, IActivityResponses } from "./trace-contracts";
import { beginDecision, receiveDecisionEvent } from "./decision-recorder";

export const activityHandlers: Partial<
  IHandlers<IActivityMessages, IActivityResponses>
> = {
  [ActivityMessage.BeginDecision]: ({ attempt }, sender) =>
    beginDecision(attempt, sender),
  [ActivityMessage.RecordDecision]: ({ receipt }, sender) =>
    receiveDecisionEvent(receipt, sender),
};
