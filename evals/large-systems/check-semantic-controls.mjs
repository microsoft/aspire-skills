import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import { assertIncidentResponse } from "./incident-contract.mjs";
import { incidentSources, semanticCandidate, semanticControls } from "../../tests/fixtures/large-system-candidates.mjs";

const defaultEvalsDir = fileURLToPath(new URL("../../skills/aspire-monitoring/evals", import.meta.url));

export function discoverMonitoringIncidentSpecs(evalsDir = defaultEvalsDir) {
  const byIncident = new Map();
  const visit = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
        const spec = parse(readFileSync(fullPath, "utf8"));
        if (!Array.isArray(spec?.stimuli)) continue;
        for (const stimulus of spec.stimuli) {
          const incidentName = stimulus?.tags?.incident;
          if (!incidentName) continue;
          assert.ok(!byIncident.has(incidentName), `Duplicate incident stimulus across monitoring specs: ${incidentName}`);
          byIncident.set(incidentName, { spec, stimulus, baseDir: dirname(fullPath) });
        }
      }
    }
  };
  visit(evalsDir);
  return byIncident;
}

// Opt-in qualification: use Vally's public grader/client APIs, never a lexical
// stand-in for the semantic judge. This is not part of npm test, and Vally is
// not a dependency of this repository, so its installed module path is required
// when invoked as a CLI.
export async function runSemanticControls(vally, {
  controls = semanticControls,
  evalsDir = defaultEvalsDir,
  log = entry => console.log(JSON.stringify(entry)),
  logError = message => console.error(message)
} = {}) {
  const {
    createCopilotLlmClient,
    computeMetrics,
    PromptGrader,
    createDefaultGraderRegistry,
    gradeInDisposableWorkspace
  } = vally;
  assert.equal(typeof createCopilotLlmClient, "function", "Vally module must export createCopilotLlmClient");
  assert.equal(typeof computeMetrics, "function", "Vally module must export computeMetrics");
  assert.equal(typeof PromptGrader, "function", "Vally module must export PromptGrader");
  assert.equal(typeof createDefaultGraderRegistry, "function", "Vally module must export createDefaultGraderRegistry");
  assert.equal(typeof gradeInDisposableWorkspace, "function", "Vally module must export gradeInDisposableWorkspace");

  const specsByIncident = discoverMonitoringIncidentSpecs(evalsDir);
  const topology = JSON.parse(readFileSync(new URL("topology.json", import.meta.url), "utf8"));
  const workDir = mkdtempSync(join(tmpdir(), "incident-semantic-controls-"));
  const results = [];
  let passed = true;
  let shutdownFailed = false;
  let client;
  try {
    client = await createCopilotLlmClient();
    const grader = new PromptGrader(client);
    const programGrader = createDefaultGraderRegistry().get("program");
    assert.ok(programGrader, "Default Vally grader registry must provide the program grader");
    for (const control of controls) {
      const owner = specsByIncident.get(control.caseName);
      assert.ok(owner, `No monitoring eval spec declares incident: ${control.caseName}`);
      const { spec, stimulus, baseDir } = owner;
      for (const [source, destination] of [
        ["topology.json", "topology.json"],
        ["response-contract.md", "response-contract.md"],
        [`incidents/${control.caseName}.json`, "incident.json"]
      ]) cpSync(new URL(source, import.meta.url), join(workDir, destination));
      const input = semanticCandidate(control, workDir);
      assertIncidentResponse(input, control.caseName, topology, incidentSources(control.caseName));
      for (const event of input.trajectory.events) {
        if (event.type === "tool_result") {
          const call = input.trajectory.events.find(item => item.type === "tool_call" &&
            item.data.toolCallId === event.data.toolCallId);
          event.data.result = readFileSync(call.data.arguments.path, "utf8");
        }
      }
      Object.assign(input.trajectory, {
        id: control.name, stimulus, metrics: computeMetrics(input.trajectory.events), metadata: { executor: "control" }
      });
      input.stimulus = stimulus;
      const program = stimulus.graders.find(item => item.type === "program");
      assert.ok(program, `Missing program grader in monitoring spec for ${control.caseName}`);
      const structural = await gradeInDisposableWorkspace({
        trajectory: input.trajectory,
        graderFiles: spec.grading_environment?.files,
        baseDir,
        grade: trajectory => programGrader.grade({ ...input, trajectory, config: program.config })
      });
      if (structural.status === "error" || !structural.passed) {
        throw new Error(`Disposable-workspace structural control failed: ${control.name}: ${structural.evidence}`);
      }
      const promptGrader = stimulus.graders.find(item => item.type === "prompt");
      assert.ok(promptGrader, `Missing prompt grader in monitoring spec for ${control.caseName}`);
      input.config = { model: spec.defaults?.judge_model, ...promptGrader.config };
      const verdict = await grader.grade(input);
      const entry = { control: control.name, expected: control.expected, structural, verdict };
      results.push(entry);
      log(entry);
      if (verdict.status === "error" || verdict.passed !== control.expected) passed = false;
    }
  } finally {
    try {
      await client?.shutdown();
    } catch (error) {
      // Report the shutdown failure without masking an earlier control failure.
      shutdownFailed = true;
      logError(`Copilot client shutdown failed: ${error.message}`);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
  return { results, passed: passed && !shutdownFailed, shutdownFailed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) {
    console.error("Usage: node evals/large-systems/check-semantic-controls.mjs <path-to-@microsoft/vally/dist/index.js>");
    process.exit(1);
  }
  const moduleUrl = pathToFileURL(resolve(process.argv[2]));
  const vally = await import(moduleUrl);
  const outcome = await runSemanticControls(vally);
  if (!outcome.passed) process.exitCode = 1;
}
