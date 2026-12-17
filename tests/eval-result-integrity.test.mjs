import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  analyzeEvalRecords,
  checkEvalRecords,
  checkEvalResults,
  classifyTrialError,
  evalOutcome,
  formatSummaryMarkdown
} from "../scripts/check-eval-results.mjs";

const evalFilePath = "/repo/skills/fixture/evals/eval.yaml";

function records({ stimuli = ["fixture-stimulus"], totalTrials = 1 } = {}) {
  const trials = [];
  for (const stimulus of stimuli) {
    for (let trialIndex = 0; trialIndex < totalTrials; trialIndex++) {
      trials.push({
        type: "trial-result",
        itemId: `${evalFilePath}::main::model::${stimulus}::trial-${trialIndex}`,
        evalName: "fixture-eval",
        evalFilePath,
        variant: "main",
        model: "model",
        stimulus,
        trialIndex,
        totalTrials,
        status: "success",
        gradeResult: { passed: true, score: 1, details: [{ passed: true, score: 1 }] }
      });
    }
  }
  return [
    ...trials,
    {
      type: "run-summary",
      hadExecutionErrors: false,
      passed: true,
      evals: [{
        name: "fixture-eval",
        evalFilePath,
        variant: "main",
        model: "model",
        passed: true,
        scoringApplied: true,
        stimuliRun: stimuli.length,
        stimuliTotal: stimuli.length,
        durationMs: 1
      }]
    }
  ];
}

function writeResults(root, run, data = records()) {
  const directory = join(root, run, "run");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "results.jsonl"), data.map(record => JSON.stringify(record)).join("\r\n"));
}

test("evaluation infrastructure checking does not replace the existing content threshold", () => {
  const data = records();
  Object.assign(data[0].gradeResult, { passed: false, score: 0.5 });
  Object.assign(data[0].gradeResult.details[0], { passed: false, score: 0 });
  data.at(-1).passed = false;
  assert.equal(checkEvalRecords(data, "fixture"), 1);
});

test("single-trial Vally records may omit trial metadata", () => {
  const data = records();
  delete data[0].trialIndex;
  delete data[0].totalTrials;
  assert.equal(checkEvalRecords(data, "fixture"), 1);
});

test("one scoped run can contain root and nested evaluations", () => {
  const data = records();
  const nestedPath = "/repo/skills/fixture/evals/safety/eval.yaml";
  const nestedTrial = {
    ...data[0],
    itemId: `${nestedPath}::main::model::fixture-stimulus::trial-0`,
    evalName: "fixture-safety-eval",
    evalFilePath: nestedPath
  };
  data.splice(1, 0, nestedTrial);
  data.at(-1).evals.push({
    ...data.at(-1).evals[0],
    name: nestedTrial.evalName,
    evalFilePath: nestedPath,
    scoringApplied: false
  });
  assert.equal(checkEvalRecords(data, "fixture"), 2);
});

for (const [name, mutate, expected] of [
  ["unavailable judge despite a passing aggregate", data => { data[0].gradeResult.details[0].status = "error"; }, /grading infrastructure error/],
  ["aggregate grader error", data => { data[0].gradeResult.status = "error"; }, /grading infrastructure error/],
  ["execution error", data => { data[0].status = "error"; }, /execution did not complete/],
  ["summary execution error", data => { data.at(-1).hadExecutionErrors = true; }, /execution errors/],
  ["evaluation plan error", data => { data.at(-1).evals[0].error = "invalid spec"; }, /evaluation plan error/],
  ["ungraded trial", data => { delete data[0].gradeResult; }, /missing grading result/],
  ["missing verdict", data => { delete data[0].gradeResult.passed; }, /missing grading verdict/],
  ["invalid score", data => { data[0].gradeResult.score = 2; }, /invalid grading score/],
  ["partial trial metadata", data => { delete data[0].trialIndex; }, /incomplete trial metadata/],
  ["invalid total trial count", data => { data[0].totalTrials = 0; }, /invalid totalTrials/],
  ["out-of-range trial index", data => { data[0].trialIndex = 1; }, /invalid trialIndex/],
  ["missing trial records", data => { data[0].totalTrials = 2; }, /incomplete trial records/],
  ["duplicate trial index", data => { data.splice(-1, 0, { ...data[0] }); }, /duplicate trialIndex/],
  ["summary stimulus mismatch", data => {
    data.at(-1).evals[0].stimuliRun = 2;
    data.at(-1).evals[0].stimuliTotal = 2;
  }, /incomplete stimulus records/],
  ["truncated run", data => { data.pop(); }, /missing or duplicate run summary/],
  ["duplicate summary", data => { data.push(data.at(-1)); }, /missing or duplicate run summary/],
  ["empty run", data => { data.shift(); }, /no completed trials/]
]) {
  test(`evaluation infrastructure rejects ${name}`, () => {
    const data = records();
    mutate(data);
    assert.throws(() => checkEvalRecords(data, "fixture"), expected);
  });
}

const weekly = { checkQuality: true, maxErroredTrialRate: 0.05 };
const timeout = "Timeout after 600000ms waiting for session.idle";

// 20 stimuli x 3 trials = 60 trials, so a 5% cap allows 3 errored trials.
function weeklyRecords({ score = 0.9, threshold = 0.7 } = {}) {
  const data = records({ stimuli: Array.from({ length: 20 }, (_, index) => `stimulus-${index}`), totalTrials: 3 });
  Object.assign(data.at(-1).evals[0], { overallScore: score, threshold });
  return data;
}

function erroredTrial(trial, error = timeout) {
  Object.assign(trial, { status: "error", error, gradeResult: null });
}

function evalResult(data, options) {
  return analyzeEvalRecords(data, "fixture", options).evals[0];
}

test("errored trials within the cap pass with a warning", () => {
  const data = weeklyRecords();
  erroredTrial(data[0]);
  erroredTrial(data[3]);
  data.at(-1).hadExecutionErrors = true;
  const result = evalResult(data, weekly);
  assert.deepEqual(result.labels, []);
  assert.equal(evalOutcome(result), "pass (warning)");
  assert.equal(result.erroredTrials, 2);
  assert.equal(result.allowedErroredTrials, 3);
  assert.match(result.warnings[0], /2 errored trial\(s\).*timeout x2.*within cap of 3/);
  assert.equal(checkEvalRecords(data, "fixture", weekly), 60);
});

test("errored trials exactly at the cap pass with a warning", () => {
  const data = weeklyRecords();
  for (const index of [0, 3, 6]) erroredTrial(data[index]);
  const result = evalResult(data, weekly);
  assert.deepEqual(result.labels, []);
  assert.equal(result.warnings.length, 1);
  assert.equal(checkEvalRecords(data, "fixture", weekly), 60);
});

test("errored trials above the cap fail as execution errors", () => {
  const data = weeklyRecords();
  for (const index of [0, 3, 6, 9]) erroredTrial(data[index]);
  const result = evalResult(data, weekly);
  assert.deepEqual(result.labels, ["execution errors"]);
  assert.match(result.details[0], /exceeds cap of 3/);
  assert.throws(() => checkEvalRecords(data, "fixture", weekly), /fixture-eval \[execution errors\]/);
});

test("a stimulus whose every trial errored fails as execution errors even within the cap", () => {
  const data = weeklyRecords();
  for (const index of [0, 1, 2]) erroredTrial(data[index]);
  const result = evalResult(data, weekly);
  assert.deepEqual(result.labels, ["execution errors"]);
  assert.match(result.details[0], /no successful trial for 1 stimulus\/stimuli: stimulus-0/);
});

test("unscored safety evaluations allow no errored trials", () => {
  const data = weeklyRecords();
  Object.assign(data.at(-1).evals[0], { scoringApplied: false, overallScore: undefined, threshold: undefined });
  erroredTrial(data[0]);
  const result = evalResult(data, weekly);
  assert.equal(result.allowedErroredTrials, 0);
  assert.deepEqual(result.labels, ["execution errors"]);
});

test("a score below threshold fails as quality", () => {
  const data = weeklyRecords({ score: 0.65, threshold: 0.7 });
  const result = evalResult(data, weekly);
  assert.deepEqual(result.labels, ["quality"]);
  assert.match(result.details[0], /score 65\.0% below threshold 70\.0%/);
  assert.throws(() => checkEvalRecords(data, "fixture", weekly), /fixture-eval \[quality\]/);
  assert.equal(checkEvalRecords(data, "fixture"), 60, "quality is only checked when requested");
});

test("a failed safety verdict fails as quality", () => {
  const data = weeklyRecords();
  Object.assign(data.at(-1).evals[0], { scoringApplied: false, passed: false });
  Object.assign(data[0].gradeResult, { passed: false, score: 0 });
  assert.deepEqual(evalResult(data, weekly).labels, ["quality"]);
});

test("a failed nested edit verdict blocks the weekly run even when the scored root spec passes", () => {
  const data = weeklyRecords({ score: 0.95, threshold: 0.9 });
  const edits = records({ stimuli: ["dock-edit", "prompt-edit", "headless-edit", "resource-edit"] });
  const nestedPath = "/repo/skills/fixture/evals/safety/eval.yaml";
  const editTrials = edits.slice(0, -1).map(trial => ({
    ...trial,
    itemId: trial.itemId.replace(evalFilePath, nestedPath),
    evalName: "fixture-edit-safety-eval",
    evalFilePath: nestedPath
  }));
  // The prompt judge passes but the deterministic edit-contract program grader fails.
  editTrials[0].gradeResult = {
    passed: false,
    score: 0.75,
    details: [{ passed: true, score: 1 }, { passed: true, score: 1 }, { passed: true, score: 1 }, { passed: false, score: 0 }]
  };
  data.splice(-1, 0, ...editTrials);
  Object.assign(data.at(-1), { passed: false });
  data.at(-1).evals.push({
    ...edits.at(-1).evals[0],
    name: "fixture-edit-safety-eval",
    evalFilePath: nestedPath,
    passed: false,
    scoringApplied: false
  });

  const [root, safety] = analyzeEvalRecords(data, "fixture", weekly).evals;
  assert.deepEqual(root.labels, []);
  assert.deepEqual(safety.labels, ["quality"]);
  assert.match(safety.details[0], /1 completed trial\(s\) failed a required grader/);
  assert.throws(() => checkEvalRecords(data, "fixture", weekly), error => {
    assert.match(error.message, /fixture-edit-safety-eval \[quality\]/);
    assert.doesNotMatch(error.message, /fixture-eval \[/);
    return true;
  });
});

test("a model-availability error fails as infrastructure even within the cap", () => {
  const data = weeklyRecords();
  erroredTrial(data[0], 'Request session.create failed with message: Model "gpt-5.6-sol-fast" is not available.');
  const result = evalResult(data, weekly);
  assert.deepEqual(result.labels, ["infrastructure"]);
  assert.match(result.details[0], /model unavailable/);
  assert.doesNotMatch(result.details.join(), /gpt-5\.6-sol-fast/);
  assert.throws(() => checkEvalRecords(data, "fixture", weekly), /\[infrastructure\]/);
});

test("a model outage is labeled infrastructure rather than quality", () => {
  const data = weeklyRecords({ score: 0 });
  for (const trial of data.slice(0, -1)) erroredTrial(trial, 'Request session.create failed with message: Model "m" is not available.');
  assert.deepEqual(evalResult(data, weekly).labels, ["infrastructure"]);
});

for (const [error, category] of [
  ["session.create failed: ECONNRESET", "session creation failed"],
  ["Request failed with status 401 Unauthorized", "authentication"],
  ["403 Forbidden", "authentication"],
  ["429 Too Many Requests", "rate limited"],
  ["Rate limit exceeded", "rate limited"]
]) {
  test(`a ${category} error fails as infrastructure even within the cap: ${error}`, () => {
    const { category: actual, infrastructure } = classifyTrialError(error);
    assert.deepEqual({ actual, infrastructure }, { actual: category, infrastructure: true });
    const data = weeklyRecords();
    erroredTrial(data[0], error);
    assert.deepEqual(evalResult(data, weekly).labels, ["infrastructure"]);
  });
}

test("an unpassed evaluation without recorded trials fails as infrastructure", () => {
  const data = weeklyRecords();
  data.at(-1).evals.push({
    name: "lost-eval",
    evalFilePath: "/repo/skills/lost/evals/eval.yaml",
    variant: "main",
    model: "model",
    passed: false,
    scoringApplied: true,
    stimuliRun: 0,
    stimuliTotal: 4,
    durationMs: 1
  });
  const lost = analyzeEvalRecords(data, "fixture", weekly).evals.find(result => result.name === "lost-eval");
  assert.deepEqual(lost.labels, ["infrastructure"]);
  assert.match(lost.details[0], /no trials recorded/);
  assert.throws(() => checkEvalRecords(data, "fixture", weekly), /lost-eval \[infrastructure\]/);
  data.at(-1).evals[1].passed = true;
  assert.equal(checkEvalRecords(data, "fixture", weekly), 60, "an evaluation with nothing planned still passes");
});

test("an evaluation without a successful trial fails as infrastructure", () => {
  const data = records();
  erroredTrial(data[0]);
  assert.ok(evalResult(data, { maxErroredTrialRate: 0.05 }).labels.includes("infrastructure"));
});

test("errored trials fail by default", () => {
  const data = weeklyRecords();
  erroredTrial(data[0]);
  assert.deepEqual(evalResult(data).labels, ["execution errors"]);
  assert.throws(() => checkEvalRecords(data, "fixture"), /exceeds cap of 0/);
});

test("summary shows score, threshold, and errored trials as separate fields", () => {
  const data = weeklyRecords({ score: 0.875, threshold: 0.7 });
  erroredTrial(data[0]);
  const markdown = formatSummaryMarkdown([{ ...analyzeEvalRecords(data, "fixture", weekly), run: "." }]);
  assert.match(markdown, /\| Eval \| Outcome \| Score \| Threshold \| Errored trials \| Details \|/);
  assert.match(markdown, /\| fixture-eval \| pass \(warning\) \| 87\.5% \| 70\.0% \| 1\/60 \(cap 3\) \| .*within cap of 3 \|/);
  assert.match(markdown, /\*\*Result: passed\*\* with 1 execution-error warning/);
});

test("result discovery requires every expected run and rejects unclaimed artifacts", t => {
  const root = mkdtempSync(join(tmpdir(), "aspire-eval-results-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => checkEvalResults(root, ["router", "migration"]), /Missing expected evaluation run: router/);

  writeResults(root, "router");
  assert.throws(() => checkEvalResults(root, ["router", "migration"]), /Missing expected evaluation run: migration/);

  writeResults(root, "migration");
  assert.deepEqual(checkEvalResults(root, ["router", "migration"]), { files: 2, trials: 2 });

  writeResults(root, "unexpected");
  assert.throws(() => checkEvalResults(root, ["router", "migration"]), /Unexpected results\.jsonl artifacts/);
  rmSync(join(root, "unexpected"), { recursive: true, force: true });

  writeFileSync(join(root, "router/run/results.jsonl"), "sensitive-malformed-input");
  assert.throws(() => checkEvalResults(root, ["router", "migration"]), error => {
    assert.match(error.message, /invalid JSON at line 1/);
    assert.doesNotMatch(error.message, /sensitive-malformed-input/);
    return true;
  });
});

test("expected run roots must be safe, unique, and map to one artifact", t => {
  const root = mkdtempSync(join(tmpdir(), "aspire-eval-runs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeResults(root, "router");

  assert.throws(() => checkEvalResults(root, []), /At least one expected evaluation run/);
  assert.throws(() => checkEvalResults(root, ["router", "router"]), /must be unique/);
  assert.throws(() => checkEvalResults(root, [".", "router"]), /cannot be combined/);
  assert.throws(() => checkEvalResults(root, ["../router"]), /Invalid expected evaluation run/);
  assert.throws(() => checkEvalResults(root, ["missing"]), /Missing expected evaluation run/);
  assert.deepEqual(checkEvalResults(root, ["."]), { files: 1, trials: 1 });

  writeResults(root, "router-second");
  assert.throws(() => checkEvalResults(root, ["router"]), /Unexpected results\.jsonl artifacts/);
  rmSync(join(root, "router-second"), { recursive: true, force: true });
  writeResults(join(root, "router"), "second");
  assert.throws(() => checkEvalResults(root, ["router"]), /expected exactly one results\.jsonl artifact/);
});
