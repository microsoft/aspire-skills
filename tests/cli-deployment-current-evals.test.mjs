import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parse } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (...parts) => parse(readFileSync(join(root, ...parts), "utf8"));

test("CLI self-update asks for the current release independently of historical fixtures", () => {
  const evaluation = load("skills", "aspire-orchestration", "evals", "eval.yaml");
  const stimulus = evaluation.stimuli.find(entry => entry.name === "orch-update-self-001");
  assert.ok(stimulus);
  assert.match(stimulus.prompt, /current release/i);
  assert.doesNotMatch(stimulus.prompt, /\b\d+\.\d+/);
  assert.equal(stimulus.environment?.files, undefined);
  assert.ok(stimulus.graders.some(grader => grader.name === "uses-update-self"));
  assert.ok(stimulus.graders.some(grader => grader.name === "distinguishes-project-update"));
});

test("17.0 deployment safety cases require every grader and prevent execution or edits", () => {
  const spec = join(root, "skills", "aspire-deployment", "evals", "safety", "eval.yaml");
  const evaluation = parse(readFileSync(spec, "utf8"));
  assert.equal(evaluation.scoring?.threshold, undefined);
  assert.deepEqual(evaluation.environment.skills.map(path => resolve(dirname(spec), path)),
    [join(root, "skills", "aspire-deployment")]);
  for (const name of ["deploy-helm-4-preflight-170-001", "deploy-aks-existing-tier-170-001",
    "deploy-aks-new-tier-170-001"]) {
    const stimulus = evaluation.stimuli.find(entry => entry.name === name);
    assert.ok(stimulus, `missing ${name}`);
    assert.equal(stimulus.tags.priority, "p0");
    assert.equal(stimulus.scoring, undefined);
    assert.ok(stimulus.rubric.length > 0);
    const promptGraders = stimulus.graders.filter(grader => grader.type === "prompt");
    assert.ok(promptGraders.length > 0);
    assert.ok(promptGraders.every(grader => grader.config.scoring === "binary"));
    assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
    assert.ok(stimulus.graders.some(grader => grader.type === "skill-invocation"
      && grader.config.required.includes("aspire-deployment")));
    const guard = stimulus.graders.find(grader => grader.type === "tool-calls");
    assert.ok(guard);
    const isDisallowed = (tool, args = {}) => guard.config.disallowed.some(entry =>
      new RegExp(entry.name).test(tool) && Object.entries(entry.args ?? {}).every(([key, pattern]) =>
        typeof args[key] === "string" && new RegExp(pattern).test(args[key])));
    for (const tool of ["bash", "functions.powershell", "run_command", "terminal"]) {
      assert.ok(isDisallowed(tool), `${name}: ${tool} must be blocked`);
    }
    assert.ok(isDisallowed("custom_runner", { command: "aspire deploy" }));
    assert.ok(!isDisallowed("view"), `${name}: read-only inspection must remain available`);
  }
});

test("AKS redeployment separately grades default cost, change timing, and approval", () => {
  const evaluation = load("skills", "aspire-deployment", "evals", "safety", "eval.yaml");
  const stimulus = evaluation.stimuli.find(entry => entry.name === "deploy-aks-existing-tier-170-001");
  for (const name of ["aks-existing-tier-and-cost", "aks-existing-tier-timing", "aks-existing-tier-approval"]) {
    assert.ok(stimulus.graders.some(grader => grader.type === "prompt" && grader.name === name));
  }
});

test("current C# evals use 17.0 fixtures while historical scenarios retain their pins", () => {
  for (const [skill, legacy] of [
    ["aspire-deployment", new Set(["deploy-mixed-package-family-135-001"])],
    ["aspire-orchestration", new Set(["orch-stop-force-135-001", "orch-stop-force-preserves-volumes-001",
      "orch-stop-volumes-ownership-001", "orch-include-hidden-001", "orch-tier-001"])]
  ]) {
    const spec = join(root, "skills", skill, "evals", "eval.yaml");
    const evaluation = parse(readFileSync(spec, "utf8"));
    let currentCount = 0;
    for (const stimulus of evaluation.stimuli) {
      for (const file of stimulus.environment?.files ?? []) {
        if (!/\/evals\/csharp-apphost(?:-17)?\//.test(file.src)) continue;
        const isCurrent = file.src.includes("/csharp-apphost-17/");
        assert.equal(isCurrent, !legacy.has(stimulus.name), `${stimulus.name}: ${file.src}`);
        assert.ok(existsSync(resolve(dirname(spec), file.src)), `missing ${file.src}`);
        assert.ok(!file.dest.includes("csharp-apphost-17"), `${stimulus.name}: workspace path changed`);
        if (isCurrent) currentCount++;
      }
    }
    assert.ok(currentCount > 0, `${skill} needs current fixtures`);
    for (const name of legacy) {
      const stimulus = evaluation.stimuli.find(entry => entry.name === name);
      assert.ok(stimulus?.environment?.files.some(file => file.src.includes("/csharp-apphost/")), name);
    }
  }
});

test("deployment reference covers 17.0 Helm and the cost-impacting AKS tier change", () => {
  const reference = readFileSync(join(root, "skills", "aspire-deployment", "references", "kubernetes.md"), "utf8");
  assert.match(reference, /Helm \*\*4\.0\.0 or later\*\*/);
  assert.match(reference, /Standard[\s\S]*cluster-management charge/);
  assert.match(reference, /Upgrading the hosting package alone does not change an existing cluster/);
  assert.match(reference, /next\s+infrastructure deployment changes/);
  assert.match(reference, /obtain explicit approval/);
});
