import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { webcrypto } from "crypto";
import { runRankingEvaluationCli } from "./evaluate-ranking";
import {
  createDiagnosticPackage,
  redactDiagnosticDetail,
} from "../src/modules/activity/diagnostics/export";
import type { IDiagnosticDetail } from "../src/modules/activity/diagnostics/contracts";

function fixture(): IDiagnosticDetail {
  return {
    dataEpoch: "synthetic-epoch",
    decision: {
      recordVersion: 1,
      dataEpoch: "synthetic-epoch",
      collectionRevision: 1,
      createdAt: 100,
      decisionId: "synthetic-decision-private",
      runtimeSessionId: "synthetic-session-private",
      ownerTabKey: null,
      ownerDocumentId: null,
      trigger: "shortcut",
      attemptedAt: 100,
      firstRenderedAt: null,
      endedAt: null,
      state: "attempted",
      scope: { allWindows: false, windowId: 1 },
      currentTabKey: null,
      previousTabKey: null,
      pinnedTabKeys: [],
      contextSnapshot: {
        current: {
          pageKey: "synthetic-page-private",
          title: "SYNTHETIC PRIVATE TITLE",
          domain: "synthetic-private.example",
        },
        recentVisits: [],
        localTime: { hour: 1, weekday: 1 },
        mruTabKeys: [],
      },
      candidates: [],
      candidateCount: 0,
      snapshotTruncated: false,
      asOfObservationSeq: 0,
      versions: {
        extensionVersion: "20261022.3",
        featureVersion: "features-1",
        policyVersion: "policy-1",
        questionVersion: "next-tab-v1",
        identityVersion: "1",
      },
      inferenceLinks: [],
      inferenceIds: [],
      finalDisplayRevision: null,
      completeness: "complete",
      missingReasons: [],
    },
    predictions: [],
    presentations: [],
    outcome: null,
    logs: [],
    missing: [],
    truncated: false,
  };
}

describe("offline ranking CLI", () => {
  let directory: string;
  let input: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "ranking-evaluation-test-")
    );
    input = path.join(directory, "fixture.jsonl");
    fs.writeFileSync(
      input,
      JSON.stringify(createDiagnosticPackage(fixture(), "local", 200))
    );
    stdout = "";
    stderr = "";
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  function run(args: string[]): number {
    return runRankingEvaluationCli(args, {
      stdout: (value) => {
        stdout += value;
      },
      stderr: (value) => {
        stderr += value;
      },
      generatedAt: 300,
    });
  }

  it("accepts a pretty JSON package and emits aggregate JSON only", () => {
    fs.writeFileSync(
      input,
      JSON.stringify(createDiagnosticPackage(fixture(), "local", 200), null, 2)
    );
    assert.strictEqual(run(["--input", input]), 0);
    const report = JSON.parse(stdout);
    assert.strictEqual(report.generatedAt, 300);
    assert.strictEqual(report.input.records, 1);
    assert.strictEqual(report.input.decisions, 1);
    for (const privateValue of [
      "synthetic-decision-private",
      "synthetic-page-private",
      "SYNTHETIC PRIVATE TITLE",
      "synthetic-private.example",
    ])
      assert(!stdout.includes(privateValue));
    assert.strictEqual(stderr, "");
  });

  it("accepts JSONL with blank lines and deduplicates after record counting", () => {
    const line = fs.readFileSync(input, "utf8");
    fs.writeFileSync(input, `${line}\n\n${line}\n`);
    assert.strictEqual(run(["--input", input]), 0);
    const report = JSON.parse(stdout);
    assert.strictEqual(report.input.records, 2);
    assert.strictEqual(report.input.decisions, 1);
    assert.strictEqual(report.input.duplicates, 1);
  });

  it("accepts a sharing export without exposing pseudonyms", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      value: webcrypto,
      configurable: true,
    });
    try {
      const detail = await redactDiagnosticDetail(
        fixture(),
        "synthetic-export"
      );
      fs.writeFileSync(
        input,
        JSON.stringify(createDiagnosticPackage(detail, "sharing", 200))
      );
      assert.strictEqual(run(["--input", input]), 0);
      assert.strictEqual(JSON.parse(stdout).input.mode, "sharing");
      assert(!stdout.includes(detail.decision.decisionId));
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor);
      else Reflect.deleteProperty(globalThis, "crypto");
    }
  });

  it("reports invalid JSONL by physical line number without raw input", () => {
    fs.appendFileSync(input, '\n\n{"secret":"SENSITIVE_BROKEN_INPUT"');
    assert.strictEqual(run(["--input", input]), 1);
    assert.strictEqual(stdout, "");
    assert.strictEqual(stderr, "ranking_evaluation: line_3: invalid_json\n");
  });

  it("reports invalid record lines without raw fields", () => {
    fs.appendFileSync(input, '\n{"secret":"SENSITIVE_INVALID_RECORD"}\n');
    assert.strictEqual(run(["--input", input]), 1);
    assert.strictEqual(stderr, "ranking_evaluation: line_2: invalid_record\n");
  });

  it("rejects missing, unknown, repeated, positional and relative arguments", () => {
    for (const args of [
      [],
      ["--input"],
      ["--unknown", input],
      ["--input", input, "--input", input],
      ["--input", input, "extra"],
      ["--input", "relative.json"],
      ["--input", input, "--output"],
      ["--input", input, "--force", "--force"],
    ]) {
      assert.strictEqual(run(args), 1);
      assert.strictEqual(stdout, "");
    }
  });

  it("writes JSON and human Markdown reports with explicit outputs", () => {
    const output = path.join(directory, "report.json");
    const markdown = path.join(directory, "report.md");
    assert.strictEqual(
      run(["--input", input, "--output", output, "--markdown", markdown]),
      0
    );
    assert.strictEqual(stdout, "");
    assert.strictEqual(
      JSON.parse(fs.readFileSync(output, "utf8")).input.records,
      1
    );
    const report = fs.readFileSync(markdown, "utf8");
    for (const text of [
      "Top 1",
      "Top 3",
      "MRR",
      "Paired MRU",
      "Model-pool recall",
      "Protected-target share",
      "prediction availability",
      "Exclusion and unknown",
      "input tokens",
      "Small samples",
    ])
      assert(report.includes(text), text);
    assert(!report.includes("SYNTHETIC PRIVATE TITLE"));
  });

  it("preflights existing outputs and permits explicit force", () => {
    const output = path.join(directory, "report.json");
    const markdown = path.join(directory, "report.md");
    fs.writeFileSync(markdown, "keep me");
    assert.strictEqual(
      run(["--input", input, "--output", output, "--markdown", markdown]),
      1
    );
    assert(!fs.existsSync(output));
    assert.strictEqual(fs.readFileSync(markdown, "utf8"), "keep me");
    assert.strictEqual(
      run([
        "--input",
        input,
        "--output",
        output,
        "--markdown",
        markdown,
        "--force",
      ]),
      0
    );
    assert(fs.readFileSync(markdown, "utf8").startsWith("# Offline"));
  });

  it("protects the input, aliases and overlapping outputs even with force", () => {
    const original = fs.readFileSync(input, "utf8");
    const hardlink = path.join(directory, "hardlink.json");
    const symlink = path.join(directory, "symlink.json");
    fs.linkSync(input, hardlink);
    fs.symlinkSync(input, symlink);
    for (const output of [input, hardlink, symlink])
      assert.strictEqual(
        run(["--input", input, "--output", output, "--force"]),
        1
      );
    const output = path.join(directory, "report.json");
    assert.strictEqual(
      run([
        "--input",
        input,
        "--output",
        output,
        "--markdown",
        output,
        "--force",
      ]),
      1
    );
    assert.strictEqual(fs.readFileSync(input, "utf8"), original);
    assert(!fs.existsSync(output));
  });

  it("refuses output symlinks and leaves their targets intact", () => {
    const output = path.join(directory, "report.json");
    const target = path.join(directory, "target.json");
    fs.writeFileSync(target, "keep me");
    fs.symlinkSync(target, output);
    assert.strictEqual(
      run(["--input", input, "--output", output, "--force"]),
      1
    );
    assert.strictEqual(fs.readFileSync(target, "utf8"), "keep me");
  });

  it("rejects more than 5000 lines before deduplication", () => {
    const line = fs.readFileSync(input, "utf8");
    fs.writeFileSync(input, `${line}\n`.repeat(5001));
    assert.strictEqual(run(["--input", input]), 1);
    assert.strictEqual(stderr, "ranking_evaluation: too_many_records\n");
  });

  it("rejects files over 50 MB without parsing them", () => {
    fs.truncateSync(input, 50_000_001);
    assert.strictEqual(run(["--input", input]), 1);
    assert.strictEqual(stderr, "ranking_evaluation: input_too_large\n");
  });
});
