import {
  StatisticsMessage,
  IBrowsingStatistics,
  IBrowsingStatisticsRequest,
  StatisticsResponse,
} from "../../modules/activity/statistics/contracts";
import { sendMessageAndGetResponse } from "../../platform/messaging/transport";

/** Read-only bounded statistics; permissions and collection stay explicit elsewhere. */
export async function getBrowsingStatistics(
  request: IBrowsingStatisticsRequest
): Promise<IBrowsingStatistics> {
  let response: StatisticsResponse<IBrowsingStatistics>;
  try {
    response = await sendMessageAndGetResponse(
      {
        type: StatisticsMessage.GetBrowsingStatistics,
        request,
      },
      30_000
    );
  } catch {
    throw new Error(
      "Browsing statistics are unavailable. Refresh and try again."
    );
  }
  if (response?.ok) return response.value;
  const messages = {
    denied: "Open browsing overview from the extension settings.",
    invalid_request: "Choose a supported time range and time zone.",
    unavailable: "Browsing statistics are unavailable. Refresh and try again.",
    stale: "Learning data changed. Refresh the overview and try again.",
  };
  const code = response && !response.ok ? response.code : "unavailable";
  throw new Error(messages[code] || messages.unavailable);
}
