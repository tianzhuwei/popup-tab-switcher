import fs from "fs";
import path from "path";
import {
  evaluateRanking,
  parseEvaluationRecord,
} from "../src/modules/ranking/evaluation";
import type {
  IDistribution,
  IEvaluationRecord,
  IRankingEvaluationReport,
  IRankMetrics,
  IRateMetric,
} from "../src/modules/ranking/evaluation-contracts";

const MAX_BYTES = 50_000_000;
const MAX_RECORDS = 5000;

interface ICliOptions {
  stdout?: (message: string) => void;
  stderr?: (message: string) => void;
  generatedAt?: number;
}

interface IArguments {
  input: string;
  output?: string;
  markdown?: string;
  force: boolean;
}

class CliError extends Error {}

function parseArguments(args: string[]): IArguments {
  const values = new Map<string, string>();
  let force = false;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--force" && !force) {
      force = true;
      continue;
    }
    if (!["--input", "--output", "--markdown"].includes(flag))
      throw new CliError("invalid_flag");
    const value = args[++index];
    if (!value || value.startsWith("--") || values.has(flag))
      throw new CliError("invalid_flag_value");
    if (!path.isAbsolute(value)) throw new CliError("absolute_path_required");
    values.set(flag, value);
  }
  const input = values.get("--input");
  if (!input) throw new CliError("input_required");
  return {
    input,
    output: values.get("--output"),
    markdown: values.get("--markdown"),
    force,
  };
}

function readInput(input: string): string {
  // Opening a named pipe before checking its type could wait indefinitely.
  if (!fs.statSync(input).isFile()) throw new CliError("input_not_file");
  const descriptor = fs.openSync(input, "r");
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile()) throw new CliError("input_not_file");
    if (stat.size > MAX_BYTES) throw new CliError("input_too_large");
    const chunks: Buffer[] = [];
    let length = 0;
    // Bound actual reads as well as the initial stat, including a growing file.
    while (length <= MAX_BYTES) {
      const chunk = Buffer.allocUnsafe(
        Math.min(1024 * 1024, MAX_BYTES + 1 - length)
      );
      const count = fs.readSync(descriptor, chunk, 0, chunk.length, null);
      if (!count) break;
      length += count;
      if (length > MAX_BYTES) throw new CliError("input_too_large");
      chunks.push(chunk.subarray(0, count));
    }
    return Buffer.concat(chunks, length)
      .toString("utf8")
      .replace(/^\uFEFF/, "");
  } finally {
    fs.closeSync(descriptor);
  }
}

function parseInput(contents: string): IEvaluationRecord[] {
  if (!contents.trim()) throw new CliError("input_empty");
  let single: unknown;
  let isSingle = false;
  try {
    single = JSON.parse(contents);
    isSingle = true;
  } catch {
    // A diagnostics download normally contains one JSON package per line.
  }
  if (isSingle) {
    try {
      return [parseEvaluationRecord(single)];
    } catch {
      throw new CliError("invalid_record");
    }
  }
  const lines: { text: string; number: number }[] = [];
  let start = 0;
  let number = 1;
  while (start <= contents.length) {
    const next = contents.indexOf("\n", start);
    const text = contents.slice(start, next < 0 ? contents.length : next);
    if (text.trim()) {
      if (lines.length >= MAX_RECORDS) throw new CliError("too_many_records");
      lines.push({ text, number });
    }
    if (next < 0) break;
    start = next + 1;
    number++;
  }
  const records: IEvaluationRecord[] = [];
  for (const line of lines) {
    let value: unknown;
    try {
      value = JSON.parse(line.text);
    } catch {
      throw new CliError(`line_${line.number}: invalid_json`);
    }
    try {
      records.push(parseEvaluationRecord(value));
    } catch {
      throw new CliError(`line_${line.number}: invalid_record`);
    }
  }
  return records;
}

function sameFile(left: fs.Stats, right: fs.Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function validateOutputs(args: IArguments): void {
  const inputPath = fs.realpathSync(args.input);
  const inputStat = fs.statSync(inputPath);
  const outputs: { canonical: string; stat?: fs.Stats }[] = [];
  for (const filename of [args.output, args.markdown]) {
    if (!filename) continue;
    const canonical = path.join(
      fs.realpathSync(path.dirname(filename)),
      path.basename(filename)
    );
    let stat: fs.Stats | undefined;
    if (fs.existsSync(filename)) stat = fs.statSync(filename);
    if (canonical === inputPath || (stat && sameFile(inputStat, stat)))
      throw new CliError("output_matches_input");
    if (
      outputs.some(
        (item) =>
          item.canonical === canonical ||
          (item.stat && stat && sameFile(item.stat, stat))
      )
    )
      throw new CliError("outputs_overlap");
    // Reject symbolic links even with --force, including dangling links.
    try {
      if (fs.lstatSync(filename).isSymbolicLink())
        throw new CliError("output_symlink");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (stat && !stat.isFile()) throw new CliError("output_not_file");
    if (stat && !args.force) throw new CliError("output_exists_use_force");
    outputs.push({ canonical, stat });
  }
}

function percentage(value: number | null): string {
  return value === null ? "unknown" : `${(value * 100).toFixed(1)}%`;
}

function rate(metric: IRateMetric): string {
  return `${percentage(metric.rate)} (${metric.numerator}/${
    metric.denominator
  })`;
}

function ranking(label: string, metric: IRankMetrics): string {
  return `| ${label} | ${metric.samples} | ${percentage(
    metric.top1
  )} | ${percentage(metric.top3)} | ${
    metric.mrr === null ? "unknown" : metric.mrr.toFixed(3)
  } |`;
}

function distribution(label: string, metric: IDistribution): string {
  return `| ${label} | ${metric.samples} | ${metric.p50 ?? "unknown"} | ${
    metric.p95 ?? "unknown"
  } |`;
}

function escapeMarkdown(value: string): string {
  return value.replace(/[\\`*_{}\[\]()<>|]/g, "\\$&").replace(/[\r\n]/g, " ");
}

function counts(label: string, values: Record<string, number>): string[] {
  return [
    `### ${label}`,
    "",
    ...Object.entries(values)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, count]) => `- ${escapeMarkdown(key)}: ${count}`),
    ...(Object.keys(values).length ? [] : ["None recorded."]),
    "",
  ];
}

function markdownReport(report: IRankingEvaluationReport): string {
  const metrics = report.overall;
  return [
    "# Offline ranking evaluation",
    "",
    `Generated: ${new Date(report.generatedAt).toISOString()} (UTC).`,
    `Input: ${report.input.records} records; ${
      report.input.decisions
    } decisions; ${report.input.duplicates} duplicates; ${
      report.input.conflictingDuplicates
    } conflicting duplicates; ${report.input.epochs} data epochs; mode: ${
      report.input.mode ?? "unknown"
    }.`,
    `Confirmed selections: ${metrics.confirmedSelections}/${metrics.decisions} decisions.`,
    "",
    "## Ordinary target ranks",
    "",
    "Protected targets are excluded and protected rows are removed for ordinary-target ranks. Paired actual/MRU rows use the same confirmed ordinary-target decisions and rows; compare those rows together. Model comparisons use the exact prediction referenced by the confirmation presentation, ready before both that presentation and the choice.",
    "",
    "| Ranking | Samples | Top 1 | Top 3 | MRR |",
    "| --- | ---: | ---: | ---: | ---: |",
    ranking("Actual presentation", metrics.actualOrdinary),
    ranking("MRU baseline", metrics.mruOrdinary),
    ranking("Paired actual presentation", metrics.pairedActualOrdinary),
    ranking("Paired MRU baseline", metrics.pairedMruOrdinary),
    ranking(
      "Model, conditional on pool membership",
      metrics.modelOrdinaryConditional
    ),
    ranking("Model, end to end", metrics.modelOrdinaryEndToEnd),
    ranking("Model-pool MRU, conditional", metrics.modelMruOrdinaryConditional),
    "",
    `Model-pool recall: ${rate(
      metrics.modelPoolRecall
    )}. Conditional ranks only describe known targets in the frozen model pool; end-to-end ranks also count known pool misses.`,
    `Protected-target share: ${rate(metrics.protectedTargets)}.`,
    "",
    "## Actual prediction availability",
    "",
    `- Initial presentation: ${rate(metrics.initialPredictionAvailability)}`,
    `- Any presentation: ${rate(metrics.anyPredictionAvailability)}`,
    `- Confirmation presentation: ${rate(
      metrics.confirmationPredictionAvailability
    )}`,
    "",
    "## Interaction and unique inference summaries",
    "",
    `Unique inferences: ${report.inferences.unique}; conflicting: ${report.inferences.conflicting}; succeeded: ${report.inferences.succeeded}; failed: ${report.inferences.failed}; pending/interrupted: ${report.inferences.pendingOrInterrupted}.`,
    "Conflicting inferences are omitted from elapsed-time/input-token distributions. Percentiles use nearest rank. Recorded elapsed time and input tokens do not establish provider latency or monetary cost.",
    "",
    "| Measure | Samples | p50 | p95 |",
    "| --- | ---: | ---: | ---: |",
    distribution("Confirmation time (ms)", metrics.confirmationMs),
    distribution("Keyboard steps", metrics.keyboardSteps),
    distribution("Pointer selections", metrics.pointerSelections),
    distribution("Scroll events", metrics.scrollEvents),
    distribution(
      "Unique inference elapsed time (ms)",
      report.inferences.elapsedMs
    ),
    distribution(
      "Unique inference input tokens",
      report.inferences.inputTokens
    ),
    "",
    ...counts("Protected reasons", metrics.protectedReasons),
    ...counts("Model-pool sizes", metrics.modelPoolSizes),
    ...counts("Exclusion and unknown reasons", metrics.exclusions),
    "## Limitations",
    "",
    "These observational results do not establish an unbiased accuracy estimate or a causal improvement over MRU. Small samples are unstable; no accuracy target is implied. Missing evidence stays unknown, not zero. Rendered-list receipts do not prove which rows were visible. UTC day, version, and provider breakdowns are available in the JSON report.",
    "",
    ...report.notes.map((note) => `- ${escapeMarkdown(note)}`),
    "",
  ].join("\n");
}

/** Reads only the explicitly supplied file. Errors never include source values. */
export function runRankingEvaluationCli(
  args: string[],
  options: ICliOptions = {}
): number {
  const stdout =
    options.stdout ?? ((message: string) => process.stdout.write(message));
  const stderr =
    options.stderr ?? ((message: string) => process.stderr.write(message));
  try {
    const parsed = parseArguments(args);
    const records = parseInput(readInput(parsed.input));
    validateOutputs(parsed);
    let report: IRankingEvaluationReport;
    try {
      report = evaluateRanking(records, options.generatedAt);
    } catch {
      throw new CliError("evaluation_rejected");
    }
    const json = `${JSON.stringify(report, null, 2)}\n`;
    const markdown = parsed.markdown ? markdownReport(report) : undefined;
    if (parsed.output)
      fs.writeFileSync(parsed.output, json, {
        flag: parsed.force ? "w" : "wx",
      });
    if (parsed.markdown && markdown)
      fs.writeFileSync(parsed.markdown, markdown, {
        flag: parsed.force ? "w" : "wx",
      });
    if (!parsed.output) stdout(json);
    return 0;
  } catch (error) {
    stderr(
      `ranking_evaluation: ${
        error instanceof CliError ? error.message : "file_io_error"
      }\n`
    );
    return 1;
  }
}

if (require.main === module)
  process.exitCode = runRankingEvaluationCli(process.argv.slice(2));
