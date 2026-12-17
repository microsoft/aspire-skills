import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const recorderPath = join(repoRoot, "scripts", "vally-run-recorder.mjs");
const checkerPath = join(repoRoot, "scripts", "check-eval-results.mjs");
const evalFilePath = "/repo/skills/fixture/evals/eval.yaml";
const stimuli = Array.from({ length: 20 }, (_, index) => `stimulus-${index}`);

test("the run recorder attributes console.error calls by the calling module", async () => {
  const { errorOrigin } = await import(pathToFileURL(recorderPath).href);
  assert.equal(errorOrigin("    at run (file:///t/node_modules/@microsoft/vally-cli/dist/commands/eval.js:1022:21)"), "vally");
  assert.equal(errorOrigin("    at C:\\t\\node_modules\\@microsoft\\vally\\dist\\reporting\\composite.js:98:29"), "vally");
  assert.equal(errorOrigin("    at log (file:///t/node_modules/@github/copilot-sdk/dist/index.js:5:3)"), "external");
  assert.equal(errorOrigin("    at node:internal/console/constructor:1:1"), "unknown");
  assert.equal(errorOrigin(""), "unknown");
});

test("the run recorder writes a sentinel at load and one snapshot at drain", async () => {
  const { createRunRecorder } = await import(pathToFileURL(recorderPath).href);
  const writes = [];
  const recorder = createRunRecorder({ file: "record.json", write: (_path, text) => writes.push(JSON.parse(text)) });
  assert.deepEqual(writes, [{ version: 2, drain: null, producer: null, plan: null, diagnostics: [], vallyErrors: 0, completed: false }]);

  recorder.recordError("vally");
  recorder.reporter.onRunStart({ source: { name: "vally", version: "0.16.0" }, totalItems: 1, evals: [{ evalName: "e", failure: "secret plan failure" }] });
  recorder.reporter.onDiagnostics([{ severity: "warning", code: "stimuli-filtered", message: "secret" }, { severity: "fatal", code: "has spaces" }]);
  recorder.recordError("external");
  recorder.recordError("unknown");
  recorder.reporter.onRunComplete({}, {}, "completed");
  assert.equal(writes.length, 1, "nothing is written until the drain");

  recorder.persist(1);
  recorder.persist(0);
  assert.equal(writes.length, 2);
  const snapshot = writes[1];
  assert.deepEqual(snapshot.drain, { event: "beforeExit", exitCode: 1 });
  assert.equal(snapshot.vallyErrors, 1, "pre-run and external errors are not counted");
  assert.equal(snapshot.plan.evals[0].failed, true);
  assert.deepEqual(snapshot.diagnostics, [{ severity: "warning", code: "stimuli-filtered" }, { severity: "other", code: "other" }]);
  assert.equal(snapshot.completed, true);
  assert.doesNotMatch(JSON.stringify(snapshot), /secret|spaces/);

  recorder.invalidateIfChanged();
  assert.equal(writes.length, 2);
  recorder.recordError("vally");
  recorder.invalidateIfChanged();
  assert.equal(writes.at(-1).drain, null, "an error after the snapshot restores the sentinel");

  assert.throws(() => createRunRecorder({ file: "record.json", write() { throw new Error("EACCES"); } }), /EACCES/);
  assert.throws(() => createRunRecorder({ file: "" }), /ASPIRE_EVAL_RUN_RECORD/);
});

function trialRecords() {
  const trials = stimuli.flatMap(stimulus => [0, 1, 2].map(trialIndex => ({
    type: "trial-result",
    itemId: `${evalFilePath}::main::model::${stimulus}::trial-${trialIndex}`,
    evalName: "fixture-eval",
    evalFilePath,
    variant: "main",
    model: "model",
    stimulus,
    trialIndex,
    totalTrials: 3,
    status: "success",
    gradeResult: { passed: true, score: 1, details: [{ passed: true, score: 1 }] }
  })));
  // One tolerated session.idle timeout, which alone explains Vally's exit 1.
  Object.assign(trials[0], { status: "error", error: "Timeout after 600000ms waiting for session.idle", gradeResult: null });
  return [...trials, {
    type: "run-summary",
    hadExecutionErrors: true,
    passed: true,
    evals: [{
      name: "fixture-eval", evalFilePath, variant: "main", model: "model", passed: true, scoringApplied: true,
      stimuliRun: 20, stimuliTotal: 20, durationMs: 1, overallScore: 0.9, threshold: 0.7
    }]
  }];
}

// Stands in for `vally eval`: loads the plugin as Vally does, drives the
// reporter, then ends the way the chosen mode describes. No model is involved.
const fakeVally = recorderUrl => `
import { registerReporters } from ${JSON.stringify(recorderUrl)};
import { logError } from "./node_modules/@microsoft/vally-cli/dist/commands/eval.mjs";
const mode = process.argv[2];
const reporters = [];
registerReporters({ register: reporter => reporters.push(reporter) });
const [reporter] = reporters;
reporter.onRunStart({
  source: { name: "vally", version: "0.16.0" },
  totalItems: 60,
  workers: 1,
  evals: [{
    evalName: "fixture-eval", evalFilePath: ${JSON.stringify(evalFilePath)}, variant: "main", model: "model", runs: 3,
    plannedStimulusNames: ${JSON.stringify(stimuli)}, skippedStimulusNames: []
  }]
});
reporter.onDiagnostics([]);
reporter.onRunComplete({}, {}, "completed");
// Vally sets the exit code for the errored trial, then drains normally.
process.exitCode = 1;
if (mode === "vally-error") logError();
if (mode === "forced") {
  // Vally's hard-exit backstop fires while work is still pending.
  setInterval(() => {}, 1000);
  setTimeout(() => process.exit(1), 10);
}
`;

function runFakeVally(t, mode) {
  const root = mkdtempSync(join(tmpdir(), "aspire-run-recorder-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vallyModule = join(root, "node_modules", "@microsoft", "vally-cli", "dist", "commands", "eval.mjs");
  mkdirSync(dirname(vallyModule), { recursive: true });
  writeFileSync(vallyModule, "export function logError() { console.error('Error writing JSONL output: secret detail'); process.exitCode = 1; }\n");
  const script = join(root, "fake-vally.mjs");
  writeFileSync(script, fakeVally(pathToFileURL(recorderPath).href));
  const results = join(root, "results", "run");
  mkdirSync(results, { recursive: true });
  writeFileSync(join(results, "results.jsonl"), trialRecords().map(record => JSON.stringify(record)).join("\n"));
  const recordFile = join(root, "record.json");
  // A stale, cleanly drained record from an earlier run must not survive.
  writeFileSync(recordFile, JSON.stringify({ version: 2, drain: { event: "beforeExit", exitCode: 1 }, completed: true }));

  const vally = spawnSync(process.execPath, [script, mode], { env: { ...process.env, ASPIRE_EVAL_RUN_RECORD: recordFile }, encoding: "utf8" });
  assert.equal(vally.status, 1, vally.stderr);
  const check = spawnSync(process.execPath, [
    checkerPath, "--check-quality", "--max-errored-trial-rate", "0.05",
    "--vally-exit-code", String(vally.status), "--run-record", recordFile, join(root, "results"), "."
  ], { encoding: "utf8" });
  return { record: JSON.parse(readFileSync(recordFile, "utf8")), check };
}

test("a natural exit 1 explained by a tolerated trial error passes", t => {
  const { record, check } = runFakeVally(t, "natural");
  assert.deepEqual(record.drain, { event: "beforeExit", exitCode: 1 });
  assert.equal(record.vallyErrors, 0);
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test("a forced process.exit(1) after the reporter completed fails closed", t => {
  const { record, check } = runFakeVally(t, "forced");
  assert.equal(record.drain, null, "the load-time sentinel replaces the stale record");
  assert.notEqual(check.status, 0);
  assert.match(check.stdout + check.stderr, /did not reach a clean drain/);
});

test("a Vally error after completion fails even with a tolerated trial error", t => {
  const { record, check } = runFakeVally(t, "vally-error");
  assert.deepEqual(record.drain, { event: "beforeExit", exitCode: 1 });
  assert.equal(record.vallyErrors, 1);
  assert.doesNotMatch(JSON.stringify(record), /secret|JSONL/);
  assert.notEqual(check.status, 0);
  assert.match(check.stdout + check.stderr, /Vally reported 1 error\(s\) outside trial results/);
  assert.doesNotMatch(check.stdout + check.stderr, /secret/);
});
