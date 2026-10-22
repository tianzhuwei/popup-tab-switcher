import { createDiagnosticsHandlers } from "../modules/activity/diagnostics/handlers";
import { clearActivityLearningData } from "../modules/activity/collection";
import { getLearningCoordinator } from "../modules/activity/learning-service";
import {
  clearSmartRankingLearningData,
  prepareSmartRankingLearningClear,
} from "../modules/ranking/service";

// Clearing spans two feature stores, so the application owns the coordination.
export const diagnosticsHandlers = createDiagnosticsHandlers({
  clearLearningData: (dataEpoch) =>
    clearActivityLearningData(
      dataEpoch,
      clearSmartRankingLearningData,
      async () => {
        await getLearningCoordinator().prepareClear();
        await prepareSmartRankingLearningClear();
      }
    ),
});
