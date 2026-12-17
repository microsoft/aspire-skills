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

// Only this verified transient executor stall may count toward the errored-trial
// cap. Every other error, including unknown or malformed payloads, fails closed.
const tolerableTrialError = { pattern: /^Timeout after \d+ms waiting for session\.idle$/, category: "session.idle timeout", infrastructure: false, tolerable: true };

const errorCategories = [
  { pattern: /model\b.*\bis not available|model_not_available|model not supported/i, category: "model unavailable", infrastructure: true },
  { pattern: /session\.create failed/i, category: "session creation failed", infrastructure: true },
  { pattern: /\b40[13]\b|unauthori[sz]ed|forbidden|authenticat/i, category: "authentication", infrastructure: true },
  { pattern: /rate.?limit|\b429\b|too many requests/i, category: "rate limited", infrastructure: true },
  { pattern: /\bENOSPC\b|no space left on device/i, category: "disk space exhausted", infrastructure: true },
  { pattern: /timeout|timed out/i, category: "timeout", infrastructure: false }
];

function categoryOf({ category, infrastructure, tolerable = false }) {
  return { category, infrastructure, tolerable };
}

export function classifyTrialError(error) {
  if (typeof error !== "string" || error.trim() === "") {
    return { category: "malformed error", infrastructure: true, tolerable: false };
  }
  if (tolerableTrialError.pattern.test(error)) return categoryOf(tolerableTrialError);
  const entry = errorCategories.find(candidate => candidate.pattern.test(error));
  return entry ? categoryOf(entry) : { category: "other", infrastructure: false, tolerable: false };
}

// Parses a rate such as 0.29 or "0.29" into an exact decimal fraction so the cap
// is floor(rate * trials) without binary floating-point rounding (0.29 * 100 is
// 28.999... as a double).
function parseDecimalRate(value) {
  const text = typeof value === "number" ? String(value) : value;
  assert.ok(typeof text === "string", "maxErroredTrialRate must be a number from 0 (inclusive) to 1 (exclusive)");
  const match = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  assert.ok(match && (match[1] || match[2]), "maxErroredTrialRate must be a number from 0 (inclusive) to 1 (exclusive)");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0) - fraction.length;
  let numerator = BigInt(`${match[1] || "0"}${fraction}`);
  let denominator = 1n;
  if (exponent >= 0) numerator *= 10n ** BigInt(exponent);
  else denominator = 10n ** BigInt(-exponent);
  assert.ok(numerator < denominator, "maxErroredTrialRate must be a number from 0 (inclusive) to 1 (exclusive)");
  return { numerator, denominator };
}

export function allowedErroredTrialCount(maxErroredTrialRate, trials) {
  assert.ok(Number.isInteger(trials) && trials >= 0, "trials must be a non-negative integer");
  const { numerator, denominator } = parseDecimalRate(maxErroredTrialRate);
  return Number((numerator * BigInt(trials)) / denominator);
}

function normalizeOptions(options = {}) {
  assertObject(options, "Evaluation check options");
  const maxErroredTrialRate = options.maxErroredTrialRate ?? 0;
  if (typeof maxErroredTrialRate === "number") {
    assert.ok(Number.isFinite(maxErroredTrialRate) && maxErroredTrialRate >= 0 && maxErroredTrialRate < 1,
      "maxErroredTrialRate must be a number from 0 (inclusive) to 1 (exclusive)");
  }
  parseDecimalRate(maxErroredTrialRate);
  const vallyRun = options.vallyRun === undefined ? undefined : normalizeVallyRun(options.vallyRun);
  return { maxErroredTrialRate, checkQuality: options.checkQuality === true, vallyRun };
}

// Exit-code attribution relies on the error sites of this exact Vally release:
// every site that sets a non-zero exit after the run starts logs through
// console.error from a Vally module, which the run recorder captures.
export const SUPPORTED_VALLY_VERSIONS = Object.freeze(["0.16.0"]);

// Warning-level Vally diagnostics that mean planned work was dropped or never run.
const lostWorkDiagnosticCodes = new Set([
  "discovery-error",
  "skill-discovery-failed",
  "tag-filter-empty",
  "executor-skip",
  "executor-skip-all"
]);

function normalizeVallyRun(vallyRun) {
  assertObject(vallyRun, "Vally run");
  const { exitCode, record } = vallyRun;
  assert.ok(Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255, "Vally run: invalid exit code");
  assertObject(record, "Vally run record");
  assert.equal(record.version, 2, "Vally run record: unsupported format");
  // A null drain is the sentinel the recorder writes at load: Vally did not
  // reach Node's natural drain (forced exit, crash or signal).
  if (record.drain === null) return { exitCode, record };
  assertObject(record.drain, "Vally run record: drain");
  assert.ok(Array.isArray(record.diagnostics), "Vally run record: invalid diagnostics");
  assert.ok(Number.isInteger(record.vallyErrors) && record.vallyErrors >= 0, "Vally run record: invalid error count");
  assert.equal(typeof record.completed, "boolean", "Vally run record: invalid completion");
  if (record.plan !== null && record.plan !== undefined) {
    assertObject(record.plan, "Vally run record: plan");
    assert.ok(Array.isArray(record.plan.evals), "Vally run record: invalid planned evaluations");
    assert.ok(Number.isInteger(record.plan.totalItems) && record.plan.totalItems >= 0,
      "Vally run record: invalid planned item count");
  }
  return { exitCode, record };
}

function validatePlannedEval(entry, context) {
  assertObject(entry, context);
  assertNonemptyString(entry.evalName, `${context}: name`);
  assertNonemptyString(entry.evalFilePath, `${context}: eval file`);
  assertNonemptyString(entry.variant, `${context}: variant`);
  if (entry.model !== undefined && entry.model !== null) assertNonemptyString(entry.model, `${context}: model`);
  for (const field of ["plannedStimulusNames", "skippedStimulusNames"]) {
    assert.ok(Array.isArray(entry[field]), `${context}: invalid ${field}`);
    for (const name of entry[field]) assertNonemptyString(name, `${context}: ${field}`);
    assert.equal(new Set(entry[field]).size, entry[field].length, `${context}: duplicate ${field}`);
  }
  assert.ok(Number.isInteger(entry.runs) && entry.runs >= 0, `${context}: invalid runs`);
  assert.equal(typeof entry.failed, "boolean", `${context}: invalid plan failure flag`);
}

// Reconciles the plan Vally recorded before admitting any trial against the
// results it wrote. Vally summarizes only trials it observed, so a stimulus
// whose admission failed is otherwise absent rather than reported as missing.
function reconcileVallyPlan(plan, evals, groups, source) {
  const issues = new Map();
  const failures = [];
  const addIssue = (key, detail) => issues.set(key, [...(issues.get(key) ?? []), detail]);
  if (!plan) {
    failures.push("Vally did not record a run plan");
    return { issues, failures };
  }

  const planned = new Set();
  let expectedItems = 0;
  for (const [index, entry] of plan.evals.entries()) {
    validatePlannedEval(entry, `${source}: planned evaluation ${index + 1}`);
    const key = evalKey(entry);
    assert.ok(!planned.has(key), `${source}: planned evaluation ${index + 1}: duplicate planned evaluation`);
    planned.add(key);
    if (!entry.failed) expectedItems += entry.plannedStimulusNames.length * entry.runs + entry.skippedStimulusNames.length;

    const evaluation = evals.get(key);
    if (!evaluation) {
      failures.push(`planned evaluation ${entry.evalName} is missing from the run summary`);
      continue;
    }
    if (evaluation.summary.name !== entry.evalName) addIssue(key, "evaluation name differs from the run plan");
    if (entry.failed) addIssue(key, "evaluation failed at plan time");
    if (entry.skippedStimulusNames.length) {
      addIssue(key, `${entry.skippedStimulusNames.length} planned stimulus/stimuli skipped by the executor: ${entry.skippedStimulusNames.join(", ")}`);
    }
    const observed = new Map([...groups.values()].filter(group => group.evalKey === key).map(group => [group.stimulus, group]));
    const missing = entry.plannedStimulusNames.filter(name => !observed.has(name));
    if (missing.length) addIssue(key, `${missing.length} planned stimulus/stimuli without trial records: ${missing.join(", ")}`);
    const unplanned = [...observed.keys()].filter(name => !entry.plannedStimulusNames.includes(name));
    if (unplanned.length) addIssue(key, `${unplanned.length} unplanned stimulus/stimuli recorded: ${unplanned.join(", ")}`);
    for (const name of entry.plannedStimulusNames) {
      const group = observed.get(name);
      if (group && group.totalTrials !== entry.runs) {
        addIssue(key, `${name}: ${group.totalTrials} trial(s) recorded but ${entry.runs} planned`);
      }
    }
  }
  if (expectedItems !== plan.totalItems) failures.push(`run plan lists ${expectedItems} trial item(s) but Vally planned ${plan.totalItems}`);
  for (const [key, evaluation] of evals) {
    if (!planned.has(key)) failures.push(`evaluation ${evaluation.summary.name} is not in the run plan`);
  }
  return { issues, failures };
}

// Vally 0.16 exits 1 for any errored trial and also for independent failures
// (trial admission, executor shutdown, session logs, JSONL output, telemetry).
// The exit code alone cannot separate them, so a non-zero exit is accepted only
// when the run recorder counted no Vally-originated error and the results hold
// an error that Vally's exit policy counts. Messages echo only counts, known
// diagnostic codes and a well-formed version, never text from the record.
function vallyRunFailures({ exitCode, record }, explained) {
  const failures = [];
  if (record.drain.event !== "beforeExit" || record.drain.exitCode !== exitCode) {
    failures.push("Vally run record does not show a clean drain with this exit code");
  }
  const version = record.producer?.version;
  if (!SUPPORTED_VALLY_VERSIONS.includes(version)) {
    const shown = typeof version === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/.test(version) ? version : "(unrecognized version)";
    failures.push(`Vally ${shown} exit causes cannot be attributed; supported: ${SUPPORTED_VALLY_VERSIONS.join(", ")}`);
  }
  if (!record.completed) failures.push("Vally run did not complete");
  if (record.vallyErrors) failures.push(`Vally reported ${record.vallyErrors} error(s) outside trial results`);
  const lostWork = record.diagnostics.filter(diagnostic =>
    diagnostic?.severity === "error" || lostWorkDiagnosticCodes.has(diagnostic?.code));
  if (lostWork.length) {
    const codes = lostWork.map(diagnostic => (lostWorkDiagnosticCodes.has(diagnostic?.code) ? diagnostic.code : "error"));
    failures.push(`Vally diagnostics report invalid or dropped planned work (${countBy(codes)})`);
  }

  if (exitCode === 0 && explained) {
    failures.push("Vally exited 0 despite errored trials, grading errors, or evaluation errors");
  } else if (exitCode === 1 && !explained) {
    failures.push("Vally exited 1 without an errored trial, grading error, or evaluation error that explains it");
  } else if (exitCode > 1) {
    failures.push(`Vally exited ${exitCode}`);
  }
  return failures;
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
  const { maxErroredTrialRate, checkQuality, vallyRun } = normalizeOptions(options);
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

  // stimuliTotal counts stimuli before tag and name filters, so completeness is
  // checked against the filtered plan Vally recorded rather than that count.
  const drained = vallyRun !== undefined && vallyRun.record.drain !== null;
  const { issues: planIssues, failures: planFailures } = drained
    ? reconcileVallyPlan(vallyRun.record.plan, evals, groups, source)
    : { issues: new Map(), failures: [] };

  const results = [];
  for (const [key, evaluation] of evals) {
    const { summary: evalSummary, trials: total, errored } = evaluation;
    const scored = evalSummary.scoringApplied === true;
    const labels = new Set();
    const details = [];
    const warnings = [];
    const infrastructureErrors = errored.filter(entry => entry.infrastructure);
    const executionErrors = errored.filter(entry => !entry.infrastructure);
    const allowedErroredTrials = scored ? allowedErroredTrialCount(maxErroredTrialRate, total) : 0;

    for (const issue of planIssues.get(key) ?? []) {
      labels.add(OUTCOMES.infrastructure);
      details.push(issue);
    }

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

    const intolerableErrors = executionErrors.filter(entry => !entry.tolerable);
    if (intolerableErrors.length) {
      labels.add(OUTCOMES.execution);
      details.push(`${intolerableErrors.length} errored trial(s): execution did not complete successfully (${countBy(intolerableErrors.map(entry => entry.category))}); not eligible for the errored-trial cap`);
    } else if (executionErrors.length) {
      const description = `${executionErrors.length} errored trial(s): execution did not complete successfully (${countBy(executionErrors.map(entry => entry.category))})`;
      // Every planned stimulus needs at least one surviving trial even within the cap.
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
  if (vallyRun && !drained) {
    failures.push({ label: OUTCOMES.infrastructure, message: "Vally did not reach a clean drain (forced exit, crash or signal); the run record is incomplete" });
  } else if (vallyRun) {
    // Vally 0.16 sets exit 1 for errored trials, grading errors, and evaluation errors.
    const explained = summary.hadExecutionErrors === true || [...evals.values()].some(evaluation =>
      evaluation.errored.length > 0 || evaluation.graderErrorTrials > 0 || evaluation.summary.error !== undefined);
    for (const message of [...planFailures, ...vallyRunFailures(vallyRun, explained)]) {
      failures.push({ label: OUTCOMES.infrastructure, message });
    }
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
  const { vallyRun } = normalizeOptions(options);
  if (vallyRun) {
    assert.ok(Array.isArray(expectedRuns) && expectedRuns.length === 1,
      "A Vally run record applies to exactly one expected evaluation run");
  }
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

const usage = "Usage: node scripts/check-eval-results.mjs [--check-quality] [--max-errored-trial-rate <0..1>] [--vally-exit-code <code> --run-record <path>] [--summary-file <path>] <results-directory> <expected-run>...";

const valueOptions = new Set(["--max-errored-trial-rate", "--summary-file", "--vally-exit-code", "--run-record"]);

export function parseArguments(argv) {
  const options = {};
  let summaryFile;
  let vallyExitCode;
  let runRecord;
  let index = 0;
  for (; index < argv.length && argv[index].startsWith("--"); index++) {
    const option = argv[index];
    if (option === "--check-quality") {
      options.checkQuality = true;
    } else if (valueOptions.has(option)) {
      const value = argv[++index];
      assert.ok(value !== undefined && value !== "" && !value.startsWith("--"), `${option} requires a value`);
      if (option === "--summary-file") summaryFile = value;
      else if (option === "--run-record") runRecord = value;
      else if (option === "--vally-exit-code") {
        assert.match(value, /^\d{1,3}$/, "--vally-exit-code must be a process exit code");
        vallyExitCode = Number(value);
      } else {
        assert.match(value, /^(?:0|0?\.\d+)$/, "--max-errored-trial-rate must be a decimal from 0 to below 1");
        // Kept as text so the cap is computed from the exact decimal.
        options.maxErroredTrialRate = value;
      }
    } else {
      assert.fail(`Unknown option: ${option}\n${usage}`);
    }
  }
  assert.equal(vallyExitCode === undefined, runRecord === undefined,
    "--vally-exit-code and --run-record must be used together");
  const positional = argv.slice(index);
  assert.ok(positional.length >= 2, usage);
  if (runRecord !== undefined) {
    assert.equal(positional.length, 2, "--run-record applies to exactly one expected evaluation run");
  }
  return { root: positional[0], expectedRuns: positional.slice(1), options, summaryFile, vallyExitCode, runRecord };
}

export function readVallyRunRecord(file) {
  let record;
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`Missing Vally run record: ${file}`);
    if (error instanceof SyntaxError) throw new Error(`Invalid Vally run record: ${file}`);
    throw error;
  }
  return record;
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
    const options = args.runRecord === undefined
      ? args.options
      : { ...args.options, vallyRun: { exitCode: args.vallyExitCode, record: readVallyRunRecord(args.runRecord) } };
    analysis = analyzeEvalResults(resolve(args.root), args.expectedRuns, options);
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
