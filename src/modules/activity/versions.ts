import type { IRecordVersions } from "./contracts";
import { RANKING_QUESTION_VERSION } from "../ranking/model-client";

/** Versions describe the existing policy; recording never changes that policy. */
export function getActivityVersions(): IRecordVersions {
  return {
    extensionVersion: chrome.runtime.getManifest().version,
    featureVersion: "legacy-v1",
    policyVersion: "probability-mru-v1",
    questionVersion: RANKING_QUESTION_VERSION,
    identityVersion: "1",
  };
}
