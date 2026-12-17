import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { assertIncidentResponse, incidentCases } from "./incident-contract.mjs";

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
const directory = dirname(resolve(resultsPath));
const seen = new Set();
let accepted = 0;
let rejected = 0;
const mismatches = [];
for (const record of readFileSync(resultsPath, "utf8").split("\n").filter(Boolean).map(JSON.parse)) {
  if (record.type !== "trial-result" || !record.stimulus.startsWith("mon-large-")) continue;
  const caseName = record.stimulus.slice("mon-large-".length);
  assert.ok(Object.hasOwn(incidentCases, caseName), `Unknown captured incident: ${caseName}`);
  assert.ok(!seen.has(caseName), `Duplicate captured incident trial: ${caseName}`);
  seen.add(caseName);
  assert.equal(record.status, "success", `${caseName}: captured trial did not complete successfully`);
  const grade = recordedGrade(record.gradeResult, `large-${caseName}-contract`);
  assert.ok(grade, `${caseName}: missing recorded program contract verdict`);
  assert.notEqual(grade.status, "error", `${caseName}: recorded program contract grading infrastructure error`);
  assert.equal(typeof grade.passed, "boolean", `${caseName}: missing recorded program contract verdict`);
  const recorded = grade.passed;
  const trajectory = record.trajectory;
  assert.ok(trajectory?.diffPath, "Captured trajectory has no persisted workspace diff");
  const diffPath = resolve(directory, trajectory.diffPath);
  const diffRelative = relative(directory, diffPath);
  assert.ok(!isAbsolute(diffRelative) && diffRelative !== ".." && !diffRelative.startsWith(`..${sep}`),
    "Diff escapes the artifact directory");
  trajectory.diff = readFileSync(diffPath, "utf8");
  const sources = Object.fromEntries(["incident.json", "topology.json", "response-contract.md"].map(file => {
    const path = file === "incident.json" ? `incidents/${caseName}.json` : file;
    return [file, execFileSync("git", ["show", `${sourceCommit}:evals/large-systems/${path}`], { encoding: "utf8" })];
  }));
  // Reproduce Vally's disposable-copy relocation, leaving captured events intact.
  trajectory.workDir = resolve(directory, "vally-grade-view-replay");
  let replayed;
  try {
    assertIncidentResponse(record, caseName, JSON.parse(sources["topology.json"]), sources);
    replayed = true;
    accepted++;
    console.log(`${caseName}: accepted`);
  } catch (error) {
    replayed = false;
    rejected++;
    console.log(`${caseName}: rejected: ${error.message}`);
  }
  if (replayed !== recorded) mismatches.push(`${caseName}: CI ${recorded ? "accepted" : "rejected"}, replay ${replayed ? "accepted" : "rejected"}`);
}
assert.deepEqual([...seen].sort(), Object.keys(incidentCases).sort(), "Expected exactly one captured trial per incident");
assert.deepEqual(mismatches, [], "Replayed structural verdicts differ from the recorded CI verdicts");
console.log(`Replayed ${seen.size} captured structural verdicts matching CI: ${accepted} accepted, ${rejected} rejected. Semantic verdicts were not rerun.`);
