import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const shaPattern = /^[0-9a-f]{40}$/;
const monitoringSpecPattern = /(?:^|\/)skills\/aspire-monitoring\/evals\/.+\.ya?ml$/i;
const monitoringEvalNamePattern = /^aspire-monitoring(?:-|$)/;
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

function isMonitoringEvalRecord(record) {
  if (record.evalFilePath !== undefined) {
    assert.ok(typeof record.evalFilePath === "string" && record.evalFilePath.length > 0,
      "Captured trial-result has invalid evalFilePath");
    if (!monitoringSpecPattern.test(record.evalFilePath.replaceAll("\\", "/"))) return false;
  }
  if (record.evalName !== undefined) {
    assert.ok(typeof record.evalName === "string" && record.evalName.length > 0,
      "Captured trial-result has invalid evalName");
    if (!monitoringEvalNamePattern.test(record.evalName)) return false;
  }
  return true;
}

const [, , resultsPath, sourceCommit] = process.argv;
assert.ok(resultsPath, "Provide the downloaded results.jsonl path");
assert.match(sourceCommit ?? "", shaPattern, "Provide the exact evaluated commit SHA");
const directory = dirname(resolve(resultsPath));
const recordedCommitPath = join(directory, "evaluated-commit.txt");
if (existsSync(recordedCommitPath)) {
  const stat = lstatSync(recordedCommitPath);
  assert.ok(!stat.isSymbolicLink() && stat.isFile(), "Recorded evaluated-commit.txt must be a regular file");
  const recordedCommit = readFileSync(recordedCommitPath, "utf8").trim();
  assert.match(recordedCommit, shaPattern, `Invalid recorded evaluated commit SHA: ${recordedCommit}`);
  assert.equal(recordedCommit, sourceCommit,
    `Evaluated commit mismatch: artifact recorded ${recordedCommit}, replay requested ${sourceCommit}`);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const show = path => execFileSync("git", ["show", `${sourceCommit}:evals/large-systems/${path}`],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
// Grade with the structural contract the evaluated commit shipped, not this checkout's copy.
const { assertIncidentResponse, incidentCases } = await import(
  `data:text/javascript;base64,${Buffer.from(show("incident-contract.mjs")).toString("base64")}`);
const shared = { "topology.json": show("topology.json"), "response-contract.md": show("response-contract.md") };
const topology = JSON.parse(shared["topology.json"]);
const trials = new Set();
const groups = new Map();
const replayedCasesByRun = new Map();
const incidents = new Map();
let accepted = 0;
let rejected = 0;
let notReplayed = 0;
const mismatches = [];
const lines = readFileSync(resultsPath, "utf8").split(/\r?\n/).filter(line => line.trim());
for (const record of lines.map(line => JSON.parse(line))) {
  assert.ok(record && typeof record === "object" && !Array.isArray(record), "Captured JSONL line must be an object");
  if (record.type !== "trial-result") continue;
  assert.equal(typeof record.stimulus, "string", "Captured trial-result has no stimulus name");
  if (!isMonitoringEvalRecord(record)) continue;
  if (!record.stimulus.startsWith("mon-large-")) continue;
  const caseName = record.stimulus.slice("mon-large-".length);
  assert.ok(Object.hasOwn(incidentCases, caseName), `Unknown captured incident: ${caseName}`);
  if (record.variant !== undefined) {
    assert.ok(typeof record.variant === "string" && record.variant.length > 0,
      `Invalid variant for ${caseName}`);
  }
  if (record.model !== undefined) {
    assert.ok(typeof record.model === "string" && record.model.length > 0,
      `Invalid model for ${caseName}`);
  }
  const trialIndex = record.trialIndex ?? 0;
  assert.ok(Number.isInteger(trialIndex) && trialIndex >= 0,
    `Invalid trialIndex for ${caseName}: ${record.trialIndex}`);
  if (record.totalTrials !== undefined) {
    assert.ok(Number.isInteger(record.totalTrials) && record.totalTrials > 0,
      `Invalid totalTrials for ${caseName}: ${record.totalTrials}`);
    assert.ok(trialIndex < record.totalTrials,
      `Out-of-range trialIndex ${trialIndex} for totalTrials ${record.totalTrials} (${caseName})`);
  }
  const normalizedEvalPath = record.evalFilePath?.replaceAll("\\", "/") ?? null;
  const evalIdentity = [normalizedEvalPath, record.evalName ?? null, record.variant ?? null, record.model ?? null];
  const identityParts = [record.evalName ?? normalizedEvalPath, record.variant, record.model].filter(Boolean);
  const groupLabel = identityParts.length ? `${caseName} [${identityParts.join(" / ")}]` : caseName;
  const label = identityParts.length
    ? `${caseName} trial ${trialIndex} [${identityParts.join(" / ")}]`
    : `${caseName} trial ${trialIndex}`;
  const trialKey = JSON.stringify([...evalIdentity, caseName, trialIndex]);
  assert.ok(!trials.has(trialKey), `Duplicate captured incident trial: ${label}`);
  trials.add(trialKey);

  const groupKey = JSON.stringify([...evalIdentity, caseName]);
  let group = groups.get(groupKey);
  if (!group) {
    group = { caseName, groupLabel, totalTrials: record.totalTrials, indices: new Set() };
    groups.set(groupKey, group);
  } else {
    assert.equal(group.totalTrials, record.totalTrials,
      `Inconsistent totalTrials for ${groupLabel}: ${group.totalTrials} vs ${record.totalTrials}`);
  }
  group.indices.add(trialIndex);

  const runKey = JSON.stringify([record.variant ?? null, record.model ?? null]);
  if (!replayedCasesByRun.has(runKey)) {
    const runParts = [record.variant, record.model].filter(Boolean);
    replayedCasesByRun.set(runKey, {
      label: runParts.length ? runParts.join(" / ") : "default",
      cases: new Set()
    });
  }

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
  replayedCasesByRun.get(runKey).cases.add(caseName);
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
const allCases = Object.keys(incidentCases);
if (replayedCasesByRun.size === 0) {
  assert.deepEqual(allCases, [], `No successful captured trial to replay: ${allCases.join(", ")}`);
}
for (const run of replayedCasesByRun.values()) {
  const missing = allCases.filter(caseName => !run.cases.has(caseName));
  assert.deepEqual(missing, [],
    `No successful captured trial to replay${replayedCasesByRun.size > 1 ? ` (${run.label})` : ""}: ${missing.join(", ")}`);
}
const incomplete = [];
for (const group of groups.values()) {
  if (group.totalTrials === undefined) continue;
  const missingIndices = [];
  for (let index = 0; index < group.totalTrials; index++) {
    if (!group.indices.has(index)) missingIndices.push(index);
  }
  if (missingIndices.length > 0) {
    incomplete.push(`${group.groupLabel}: expected ${group.totalTrials} trials, missing trial ${missingIndices.join(", ")}`);
  }
}
assert.deepEqual(incomplete, [],
  `Incomplete captured incident trials:\n${incomplete.join("\n")}`);
console.log(`Replayed ${accepted + rejected} captured structural verdicts matching CI: ${accepted} accepted, ${rejected} rejected. ` +
  `Unsuccessful trials not replayed: ${notReplayed}. Semantic verdicts were not rerun.`);
