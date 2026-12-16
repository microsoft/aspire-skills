import assert from "node:assert/strict";
import { appendFileSync, existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

function assertObject(value, context) {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), `${context}: invalid object`);
}

function assertNonemptyString(value, context) {
  assert.ok(typeof value === "string" && value.length > 0, `${context}: missing value`);
}

function evalKey(record) {
  return JSON.stringify([record.evalFilePath, record.variant, record.model ?? null]);
}

function trialGroupKey(record) {
  return JSON.stringify([record.evalFilePath, record.variant, record.model ?? null, record.stimulus]);
}

function isWithin(parent, child) {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function discoverResultFiles(root) {
  const files = [];
  const visit = path => {
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), "Evaluation results must not contain symbolic links");
    assert.ok(stat.isDirectory(), `Evaluation result path is not a directory: ${path}`);
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      assert.ok(!entry.isSymbolicLink(), "Evaluation results must not contain symbolic links");
      const file = join(path, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name === "results.jsonl") files.push(file);
    }
  };
  visit(root);
  return files.sort();
}

function expectedResultFiles(root, expectedRuns) {
  assert.ok(Array.isArray(expectedRuns) && expectedRuns.length > 0, "At least one expected evaluation run is required");
  const unique = new Set(expectedRuns);
  assert.equal(unique.size, expectedRuns.length, "Expected evaluation runs must be unique");
  if (unique.has(".")) assert.equal(unique.size, 1, "The root evaluation run cannot be combined with child runs");

  const allFiles = discoverResultFiles(root);
  const claimed = new Set();
  const files = [];
  for (const run of expectedRuns) {
    assert.equal(typeof run, "string", "Expected evaluation run must be a string");
    assert.match(run, /^(?:\.|[a-z0-9][a-z0-9-]*)$/, `Invalid expected evaluation run: ${run}`);
    const path = run === "." ? root : join(root, run);
    assert.ok(existsSync(path), `Missing expected evaluation run: ${run}`);
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), "Evaluation results must not contain symbolic links");
    assert.ok(stat.isDirectory(), `Expected evaluation run is not a directory: ${run}`);
    const matches = allFiles.filter(file => isWithin(path, file));
    assert.equal(matches.length, 1, `${run}: expected exactly one results.jsonl artifact`);
    assert.ok(!claimed.has(matches[0]), `Overlapping expected evaluation run: ${run}`);
    claimed.add(matches[0]);
    files.push(matches[0]);
  }

  const unexpected = allFiles.filter(file => !claimed.has(file))
    .map(file => relative(root, file).split(sep).join("/"));
  assert.equal(unexpected.length, 0, `Unexpected results.jsonl artifacts: ${unexpected.join(", ")}`);
  return files;
}

export const OUTCOMES = Object.freeze({
  quality: "quality",
  execution: "execution errors",
  infrastructure: "infrastructure"
});

const errorCategories = [
  { pattern: /model\b.*\bis not available|model_not_available|model not supported/i, category: "model unavailable", infrastructure: true },
  { pattern: /session\.create failed/i, category: "session creation failed", infrastructure: true },
  { pattern: /\b40[13]\b|unauthori[sz]ed|forbidden|authenticat/i, category: "authentication", infrastructure: true },
  { pattern: /rate.?limit|\b429\b|too many requests/i, category: "rate limited", infrastructure: true },
  { pattern: /timeout|timed out/i, category: "timeout", infrastructure: false }
];

export function classifyTrialError(error) {
  const text = typeof error === "string" ? error : "";
  return errorCategories.find(entry => entry.pattern.test(text)) ?? { category: "other", infrastructure: false };
}

function normalizeOptions(options = {}) {
  assertObject(options, "Evaluation check options");
  const maxErroredTrialRate = options.maxErroredTrialRate ?? 0;
  assert.ok(Number.isFinite(maxErroredTrialRate) && maxErroredTrialRate >= 0 && maxErroredTrialRate < 1,
    "maxErroredTrialRate must be a number from 0 (inclusive) to 1 (exclusive)");
  return { maxErroredTrialRate, checkQuality: options.checkQuality === true };
}

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) => count === 1 ? value : `${value} x${count}`).join(", ");
}

function validateGrade(trial, context) {
  assert.ok(trial.gradeResult && typeof trial.gradeResult === "object", `${context}: missing grading result`);
  let graderErrors = 0;
  const pending = [trial.gradeResult];
  while (pending.length) {
    const grade = pending.pop();
    assert.ok(grade && typeof grade === "object", `${context}: invalid grading result`);
    if (grade.status === "error") graderErrors++;
    assert.equal(typeof grade.passed, "boolean", `${context}: missing grading verdict`);
    assert.ok(Number.isFinite(grade.score) && grade.score >= 0 && grade.score <= 1,
      `${context}: invalid grading score`);
    if (grade.details !== undefined) {
      assert.ok(Array.isArray(grade.details), `${context}: invalid grading details`);
      pending.push(...grade.details);
    }
  }
  return graderErrors;
}

// Classifies one results.jsonl. Structural problems throw; outcome failures are
// returned per evaluation so callers can report quality, execution-error, and
// infrastructure failures separately.
export function analyzeEvalRecords(records, source, options = {}) {
  const { maxErroredTrialRate, checkQuality } = normalizeOptions(options);
  const trials = records.filter(record => record.type === "trial-result");
  const summaries = records.filter(record => record.type === "run-summary");
  assert.ok(trials.length > 0, `${source}: no completed trials`);
  assert.equal(summaries.length, 1, `${source}: missing or duplicate run summary`);
  const summary = summaries[0];
  assert.equal(typeof summary.hadExecutionErrors, "boolean", `${source}: missing execution error flag`);
  assert.ok(Array.isArray(summary.evals) && summary.evals.length > 0, `${source}: missing evaluation summaries`);

  const evals = new Map();
  for (const [index, evaluation] of summary.evals.entries()) {
    const context = `${source}: summary evaluation ${index + 1}`;
    assertObject(evaluation, context);
    assertNonemptyString(evaluation.name, `${context}: name`);
    assertNonemptyString(evaluation.evalFilePath, `${context}: eval file`);
    assertNonemptyString(evaluation.variant, `${context}: variant`);
    if (evaluation.model !== undefined) assertNonemptyString(evaluation.model, `${context}: model`);
    assert.ok(Number.isInteger(evaluation.stimuliRun) && evaluation.stimuliRun >= 0,
      `${context}: invalid stimuliRun`);
    assert.ok(Number.isInteger(evaluation.stimuliTotal) && evaluation.stimuliTotal >= 0,
      `${context}: invalid stimuliTotal`);
    assert.ok(evaluation.stimuliRun <= evaluation.stimuliTotal, `${context}: invalid stimulus counts`);
    const key = evalKey(evaluation);
    assert.ok(!evals.has(key), `${context}: duplicate evaluation summary`);
    evals.set(key, {
      summary: evaluation,
      trials: 0,
      errored: [],
      graderErrorTrials: 0,
      failedCompletedTrials: 0
    });
  }

  const groups = new Map();
  for (const [index, trial] of trials.entries()) {
    const context = `${source}: trial ${index + 1}`;
    assert.ok(trial.status === "success" || trial.status === "error", `${context}: invalid trial status`);
    assertNonemptyString(trial.evalName, `${context}: eval name`);
    assertNonemptyString(trial.evalFilePath, `${context}: eval file`);
    assertNonemptyString(trial.variant, `${context}: variant`);
    if (trial.model !== undefined) assertNonemptyString(trial.model, `${context}: model`);
    assertNonemptyString(trial.stimulus, `${context}: stimulus`);
    const hasTrialIndex = trial.trialIndex !== undefined;
    const hasTotalTrials = trial.totalTrials !== undefined;
    assert.equal(hasTrialIndex, hasTotalTrials, `${context}: incomplete trial metadata`);
    const trialIndex = trial.trialIndex ?? 0;
    const totalTrials = trial.totalTrials ?? 1;
    assert.ok(Number.isInteger(totalTrials) && totalTrials > 0, `${context}: invalid totalTrials`);
    assert.ok(Number.isInteger(trialIndex) && trialIndex >= 0 && trialIndex < totalTrials,
      `${context}: invalid trialIndex`);
    const graderErrors = trial.status === "success" ? validateGrade(trial, context) : 0;

    const key = trialGroupKey(trial);
    const group = groups.get(key) ?? {
      evalName: trial.evalName,
      evalKey: evalKey(trial),
      stimulus: trial.stimulus,
      totalTrials,
      indices: new Set(),
      successful: 0
    };
    assert.equal(group.evalName, trial.evalName, `${context}: inconsistent eval name`);
    assert.equal(group.totalTrials, totalTrials, `${context}: inconsistent totalTrials`);
    assert.ok(!group.indices.has(trialIndex), `${context}: duplicate trialIndex`);
    group.indices.add(trialIndex);
    groups.set(key, group);

    const evaluation = evals.get(group.evalKey);
    assert.ok(evaluation, `${source}: ${group.stimulus}: missing evaluation summary`);
    evaluation.trials++;
    if (trial.status === "error") {
      evaluation.errored.push(classifyTrialError(trial.error));
    } else {
      group.successful++;
      if (graderErrors > 0) evaluation.graderErrorTrials++;
      else if (trial.gradeResult.passed !== true) evaluation.failedCompletedTrials++;
    }
  }

  const groupCounts = new Map();
  for (const group of groups.values()) {
    assert.equal(group.indices.size, group.totalTrials,
      `${source}: ${group.stimulus}: incomplete trial records`);
    for (let index = 0; index < group.totalTrials; index++) {
      assert.ok(group.indices.has(index), `${source}: ${group.stimulus}: missing trial index ${index}`);
    }
    const evaluation = evals.get(group.evalKey);
    assert.equal(group.evalName, evaluation.summary.name, `${source}: ${group.stimulus}: evaluation name mismatch`);
    groupCounts.set(group.evalKey, (groupCounts.get(group.evalKey) ?? 0) + 1);
  }

  for (const [key, evaluation] of evals) {
    assert.equal(groupCounts.get(key) ?? 0, evaluation.summary.stimuliRun,
      `${source}: ${evaluation.summary.name}: incomplete stimulus records`);
  }

  const results = [];
  for (const [key, evaluation] of evals) {
    const { summary: evalSummary, trials: total, errored } = evaluation;
    const scored = evalSummary.scoringApplied === true;
    const labels = new Set();
    const details = [];
    const warnings = [];
    const infrastructureErrors = errored.filter(entry => entry.infrastructure);
    const executionErrors = errored.filter(entry => !entry.infrastructure);
    const allowedErroredTrials = scored ? Math.floor(maxErroredTrialRate * total) : 0;

    if (evalSummary.error !== undefined) {
      labels.add(OUTCOMES.infrastructure);
      details.push("evaluation plan error");
    }
    if (infrastructureErrors.length) {
      labels.add(OUTCOMES.infrastructure);
      details.push(`${infrastructureErrors.length} errored trial(s) from infrastructure (${countBy(infrastructureErrors.map(entry => entry.category))})`);
    }
    if (total > 0 && errored.length === total) {
      labels.add(OUTCOMES.infrastructure);
      details.push("no trial completed successfully");
    }
    // Vally passes an evaluation with nothing planned, so an unpassed evaluation
    // without any recorded trial means its trials were lost.
    if (total === 0 && evalSummary.passed !== true) {
      labels.add(OUTCOMES.infrastructure);
      details.push("no trials recorded");
    }
    if (evaluation.graderErrorTrials) {
      labels.add(OUTCOMES.infrastructure);
      details.push(`${evaluation.graderErrorTrials} trial(s) with a grading infrastructure error`);
    }

    if (executionErrors.length) {
      const description = `${executionErrors.length} errored trial(s): execution did not complete successfully (${countBy(executionErrors.map(entry => entry.category))})`;
      const starved = [...groups.values()]
        .filter(group => group.evalKey === key && group.successful === 0)
        .map(group => group.stimulus);
      if (errored.length > allowedErroredTrials) {
        labels.add(OUTCOMES.execution);
        details.push(`${description}; exceeds cap of ${allowedErroredTrials}`);
      } else if (starved.length) {
        labels.add(OUTCOMES.execution);
        details.push(`${description}; no successful trial for ${starved.length} stimulus/stimuli: ${starved.join(", ")}`);
      } else {
        warnings.push(`${description}; within cap of ${allowedErroredTrials}`);
      }
    }

    const score = scored && Number.isFinite(evalSummary.overallScore) ? evalSummary.overallScore : undefined;
    const threshold = scored && Number.isFinite(evalSummary.threshold) ? evalSummary.threshold : undefined;
    if (checkQuality && total > 0 && labels.has(OUTCOMES.infrastructure)) {
      details.push("quality not assessed");
    } else if (checkQuality && total > 0) {
      if (scored) {
        assert.ok(score !== undefined && threshold !== undefined,
          `${source}: ${evalSummary.name}: missing overall score or threshold`);
        if (score < threshold) {
          labels.add(OUTCOMES.quality);
          details.push(`score ${formatPercent(score)} below threshold ${formatPercent(threshold)}`);
        }
      } else if (evaluation.failedCompletedTrials > 0 || (evalSummary.passed !== true && errored.length === 0)) {
        labels.add(OUTCOMES.quality);
        details.push(`${evaluation.failedCompletedTrials || "a"} completed trial(s) failed a required grader`);
      }
    }

    results.push({
      name: evalSummary.name,
      evalFilePath: evalSummary.evalFilePath,
      variant: evalSummary.variant,
      model: evalSummary.model,
      scoringApplied: scored,
      score,
      threshold,
      trials: total,
      erroredTrials: errored.length,
      allowedErroredTrials,
      labels: [...labels],
      details,
      warnings
    });
  }

  const failures = [];
  if (summary.hadExecutionErrors && !results.some(result => result.erroredTrials > 0 || result.labels.length)) {
    failures.push({ label: OUTCOMES.infrastructure, message: "run summary reports execution errors without an errored trial" });
  }
  return { source, trials: trials.length, evals: results, failures };
}

export function formatPercent(value) {
  return value === undefined ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

export function evalOutcome(result) {
  if (result.labels.length) return result.labels.join(" + ");
  return result.warnings.length ? "pass (warning)" : "pass";
}

export function reportFailures(reports) {
  const messages = [];
  for (const report of reports) {
    for (const failure of report.failures) messages.push(`${report.source} [${failure.label}]: ${failure.message}`);
    for (const result of report.evals.filter(result => result.labels.length)) {
      messages.push(`${report.source}: ${result.name} [${result.labels.join(", ")}]: ${result.details.join("; ")}`);
    }
  }
  return messages;
}

function throwOnFailures(reports) {
  const messages = reportFailures(reports);
  if (messages.length) throw new Error(messages.join("\n"));
}

export function checkEvalRecords(records, source, options = {}) {
  const report = analyzeEvalRecords(records, source, options);
  throwOnFailures([report]);
  return report.trials;
}

function readRecords(file) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(line => line.trim());
  return lines.map((line, index) => {
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error(`${file}: invalid JSON at line ${index + 1}`);
    }
    assertObject(record, `${file}: record at line ${index + 1}`);
    return record;
  });
}

export function analyzeEvalResults(root, expectedRuns, options = {}) {
  normalizeOptions(options);
  const resolvedRoot = resolve(root);
  assert.ok(existsSync(resolvedRoot), `Missing evaluation results directory: ${resolvedRoot}`);
  const files = expectedResultFiles(resolvedRoot, expectedRuns);
  const reports = files.map((file, index) => ({
    ...analyzeEvalRecords(readRecords(file), file, options),
    run: expectedRuns[index]
  }));
  return { files: files.length, trials: reports.reduce((sum, report) => sum + report.trials, 0), reports };
}

export function checkEvalResults(root, expectedRuns, options = {}) {
  const { files, trials, reports } = analyzeEvalResults(root, expectedRuns, options);
  throwOnFailures(reports);
  return { files, trials };
}

function cell(value) {
  return String(value).replace(/[|\r\n]+/g, " ").trim();
}

export function formatSummaryMarkdown(reports, error) {
  const lines = ["## Skill eval results", ""];
  if (error) {
    lines.push(`**Result: failed (${OUTCOMES.infrastructure})**: results could not be checked: ${cell(error)}`, "");
    return `${lines.join("\n")}\n`;
  }
  const failing = reports.flatMap(report => report.evals.filter(result => result.labels.length));
  const runFailures = reports.flatMap(report => report.failures);
  const counts = Object.values(OUTCOMES)
    .map(label => [label, failing.filter(result => result.labels.includes(label)).length +
      runFailures.filter(failure => failure.label === label).length])
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} (${count})`);
  const warnings = reports.flatMap(report => report.evals.filter(result => result.warnings.length)).length;
  lines.push(counts.length
    ? `**Result: failed**: ${counts.join("; ")}`
    : `**Result: passed**${warnings ? ` with ${warnings} execution-error warning(s)` : ""}`, "");
  for (const report of reports) {
    lines.push(`### Run \`${report.run === "." ? "all" : report.run}\``, "");
    for (const failure of report.failures) lines.push(`- **${failure.label}**: ${cell(failure.message)}`);
    if (report.failures.length) lines.push("");
    lines.push("| Eval | Outcome | Score | Threshold | Errored trials | Details |", "| --- | --- | --- | --- | --- | --- |");
    for (const result of report.evals) {
      const scoreCell = result.scoringApplied ? formatPercent(result.score) : "n/a (all graders must pass)";
      const thresholdCell = result.scoringApplied ? formatPercent(result.threshold) : "n/a";
      const details = [...result.details, ...result.warnings].join("; ") || "none";
      lines.push(`| ${cell(result.name)} | ${cell(evalOutcome(result))} | ${scoreCell} | ${thresholdCell} | ${result.erroredTrials}/${result.trials} (cap ${result.allowedErroredTrials}) | ${cell(details)} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

const usage = "Usage: node scripts/check-eval-results.mjs [--check-quality] [--max-errored-trial-rate <0..1>] [--summary-file <path>] <results-directory> <expected-run>...";

export function parseArguments(argv) {
  const options = {};
  let summaryFile;
  let index = 0;
  for (; index < argv.length && argv[index].startsWith("--"); index++) {
    const option = argv[index];
    if (option === "--check-quality") {
      options.checkQuality = true;
    } else if (option === "--max-errored-trial-rate" || option === "--summary-file") {
      const value = argv[++index];
      assert.ok(value !== undefined && value !== "" && !value.startsWith("--"), `${option} requires a value`);
      if (option === "--summary-file") summaryFile = value;
      else {
        assert.match(value, /^(?:0|0?\.\d+)$/, "--max-errored-trial-rate must be a decimal from 0 to below 1");
        options.maxErroredTrialRate = Number(value);
      }
    } else {
      assert.fail(`Unknown option: ${option}\n${usage}`);
    }
  }
  const positional = argv.slice(index);
  assert.ok(positional.length >= 2, usage);
  return { root: positional[0], expectedRuns: positional.slice(1), options, summaryFile };
}

function runCli(argv) {
  let args;
  try {
    args = parseArguments(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : usage);
    return 1;
  }
  let analysis;
  try {
    analysis = analyzeEvalResults(resolve(args.root), args.expectedRuns, args.options);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Evaluation infrastructure check failed";
    if (args.summaryFile) appendFileSync(args.summaryFile, formatSummaryMarkdown([], message));
    console.error(`[${OUTCOMES.infrastructure}] ${message}`);
    return 1;
  }
  if (args.summaryFile) appendFileSync(args.summaryFile, formatSummaryMarkdown(analysis.reports));
  for (const report of analysis.reports) {
    for (const result of report.evals) {
      // Without --check-quality a below-threshold eval is not a checker failure, so
      // only list evaluations whose outcome the checker actually decided.
      if (!args.options.checkQuality && !result.labels.length && !result.warnings.length) continue;
      const score = result.scoringApplied ? `${formatPercent(result.score)} / threshold ${formatPercent(result.threshold)}` : "all graders must pass";
      console.log(`${evalOutcome(result)}: ${result.name}: score ${score}; errored trials ${result.erroredTrials}/${result.trials} (cap ${result.allowedErroredTrials})`);
      for (const warning of result.warnings) console.log(`::warning title=Skill eval execution errors::${result.name}: ${warning}`);
    }
  }
  const failures = reportFailures(analysis.reports);
  if (failures.length) {
    console.error(failures.join("\n"));
    return 1;
  }
  const checks = args.options.checkQuality ? "quality, execution, or grading infrastructure failures" : "execution or grading infrastructure errors";
  console.log(`Checked ${analysis.trials} trials in ${analysis.files} result files across ${args.expectedRuns.length} expected runs: no ${checks}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
