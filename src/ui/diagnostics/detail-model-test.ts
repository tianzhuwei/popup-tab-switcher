import assert from "assert";
import { createDiagnosticTimeline } from "./detail-model";
import type { IDiagnosticDetail } from "../../modules/activity/diagnostics/contracts";

function detail(): IDiagnosticDetail {
  return {
    decision: {
      attemptedAt: 100,
      trigger: "shortcut",
      state: "ended",
      firstRenderedAt: null,
      endedAt: 200,
      inferenceLinks: [{ status: "not_applied", reason: "locked" }],
    },
    predictions: [],
    presentations: [],
    logs: [],
    outcome: null,
  } as unknown as IDiagnosticDetail;
}

describe("Diagnostics evidence timeline", () => {
  it("does not invent a render, lock time or activation from a link or intent", () => {
    const value = detail();
    value.outcome = {
      requestedAt: 150,
      kind: "selection",
      confirmationMethod: "click",
      activationStatus: "pending",
      activatedAt: null,
      endedAt: 200,
      reason: "confirm",
    } as IDiagnosticDetail["outcome"];
    const entries = createDiagnosticTimeline(value);
    assert.deepStrictEqual(
      entries.map((entry) => entry.at),
      [100, 150, 200]
    );
    assert(
      !entries.some((entry) => /observed|locked|render/i.test(entry.label))
    );
  });
  it("sorts actual render, lock and observed activation evidence by time", () => {
    const value = detail();
    value.presentations = [
      {
        renderedAt: 130,
        lockedAt: 140,
        lockReason: "pointer",
        displayRevision: 0,
        reason: "initial",
        rankingSource: "none",
        renderedCount: 4,
      },
    ] as IDiagnosticDetail["presentations"];
    value.outcome = {
      requestedAt: 160,
      kind: "selection",
      confirmationMethod: "click",
      activatedAt: 170,
      activationStatus: "observed",
      activatedTabKey: "tab-A",
      endedAt: 180,
      reason: "confirm",
    } as IDiagnosticDetail["outcome"];
    assert.deepStrictEqual(
      createDiagnosticTimeline(value).map((entry) => entry.at),
      [100, 130, 140, 160, 170, 180]
    );
  });
});
