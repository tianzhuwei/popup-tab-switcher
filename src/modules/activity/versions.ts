import type { IRecordVersions } from "./contracts";
import { RANKING_QUESTION_VERSION } from "../ranking/model-client";
import { RANKING_POLICY_VERSION } from "../ranking/policy";

/** Versions describe the existing policy; recording never changes that policy. */
export function getActivityVersions(): IRecordVersions {
  return {
    extensionVersion: chrome.runtime.getManifest().version,
    featureVersion: "legacy-v1",
    policyVersion: RANKING_POLICY_VERSION,
    questionVersion: RANKING_QUESTION_VERSION,
    identityVersion: "1",
  };
}
