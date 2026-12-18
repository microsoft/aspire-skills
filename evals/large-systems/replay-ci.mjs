import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const firstLine = text => String(text ?? "").split(/\r?\n/)[0];

function recordedGrade(grade, name) {
  const pending = [grade];
  while (pending.length) {
    const current = pending.pop();
    if (current?.name === name) return current;
    if (Array.isArray(current?.details)) pending.push(...current.details);
  }
  return undefined;
}

const [, , resultsPath, sourceCommit] = process.argv;
assert.ok(resultsPath, "Provide the downloaded results.jsonl path");
assert.match(sourceCommit ?? "", /^[0-9a-f]{40}$/, "Provide the exact evaluated commit SHA");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const show = path => execFileSync("git", ["show", `${sourceCommit}:evals/large-systems/${path}`],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
// Grade with the structural contract the evaluated commit shipped, not this checkout's copy.
const { assertIncidentResponse, incidentCases } = await import(
  `data:text/javascript;base64,${Buffer.from(show("incident-contract.mjs")).toString("base64")}`);
const shared = { "topology.json": show("topology.json"), "response-contract.md": show("response-contract.md") };
const topology = JSON.parse(shared["topology.json"]);
const directory = dirname(resolve(resultsPath));
const trials = new Set();
const replayedCases = new Set();
const incidents = new Map();
let accepted = 0;
let rejected = 0;
let notReplayed = 0;
const mismatches = [];
for (const record of readFileSync(resultsPath, "utf8").split("\n").filter(Boolean).map(JSON.parse)) {
  if (record.type !== "trial-result") continue;
  assert.equal(typeof record.stimulus, "string", "Captured trial-result has no stimulus name");
  if (!record.stimulus.startsWith("mon-large-")) continue;
  const caseName = record.stimulus.slice("mon-large-".length);
  assert.ok(Object.hasOwn(incidentCases, caseName), `Unknown captured incident: ${caseName}`);
  // Vally records trialIndex only for multi-trial runs, such as the nightly suite.
  const label = record.trialIndex === undefined ? caseName : `${caseName} trial ${record.trialIndex}`;
  assert.ok(!trials.has(label), `Duplicate captured incident trial: ${label}`);
  trials.add(label);
  if (record.status !== "success") {
    // Errored or skipped trials have no trustworthy verdict to compare; report them instead.
    notReplayed++;
    console.log(`${label}: not replayed: ${record.status}${record.error ? `: ${firstLine(record.error)}` : ""}`);
    continue;
  }
  const grade = recordedGrade(record.gradeResult, `large-${caseName}-contract`);
  assert.ok(grade, `${label}: missing recorded program contract verdict`);
  assert.notEqual(grade.status, "error", `${label}: recorded program contract grading infrastructure error`);
  assert.equal(typeof grade.passed, "boolean", `${label}: missing recorded program contract verdict`);
  replayedCases.add(caseName);
  const recorded = grade.passed;
  const trajectory = record.trajectory;
  assert.ok(trajectory?.diffPath, `${label}: captured trajectory has no persisted workspace diff`);
  const diffPath = resolve(directory, trajectory.diffPath);
  const diffRelative = relative(directory, diffPath);
  assert.ok(!isAbsolute(diffRelative) && diffRelative !== ".." && !diffRelative.startsWith(`..${sep}`),
    "Diff escapes the artifact directory");
  trajectory.diff = readFileSync(diffPath, "utf8");
  if (!incidents.has(caseName)) incidents.set(caseName, show(`incidents/${caseName}.json`));
  const sources = { "incident.json": incidents.get(caseName), ...shared };
  // Reproduce Vally's disposable-copy relocation, leaving captured events intact.
  trajectory.workDir = resolve(directory, "vally-grade-view-replay");
  let replayed;
  let reason;
  try {
    assertIncidentResponse(record, caseName, topology, sources);
    replayed = true;
    accepted++;
    console.log(`${label}: accepted`);
  } catch (error) {
    replayed = false;
    // Contract assertions have fixed messages; other errors, such as JSON.parse's, are worded by the Node version.
    if (error instanceof assert.AssertionError) reason = firstLine(error.message);
    rejected++;
    console.log(`${label}: rejected${reason === undefined ? " (reason not compared)" : ""}: ${error.message}`);
  }
  if (replayed !== recorded) {
    mismatches.push(`${label}: CI ${recorded ? "accepted" : "rejected"}, replay ${replayed ? "accepted" : "rejected"}`);
  } else if (reason !== undefined && firstLine(grade.evidence) !== reason) {
    mismatches.push(`${label}: CI rejected (${firstLine(grade.evidence)}), replay rejected (${reason})`);
  }
}
assert.deepEqual(mismatches, [],
  `Replayed structural verdicts differ from the recorded CI verdicts:\n${mismatches.join("\n")}`);
const missing = Object.keys(incidentCases).filter(caseName => !replayedCases.has(caseName));
assert.deepEqual(missing, [], `No successful captured trial to replay: ${missing.join(", ")}`);
console.log(`Replayed ${accepted + rejected} captured structural verdicts matching CI: ${accepted} accepted, ${rejected} rejected. ` +
  `Unsuccessful trials not replayed: ${notReplayed}. Semantic verdicts were not rerun.`);
