import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parse } from "yaml";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readWorkflow = name => readFileSync(join(repoRoot, ".github", "workflows", name), "utf8");
const workflows = ["skill-eval.yml", "skill-eval-nightly.yml", "skill-experiment.yml"];
const publishCondition = "if: ${{ !cancelled() && steps.redact.outcome == 'success' }}";
const infrastructureConditions = {
  "skill-eval.yml": "${{ !cancelled() && (steps.evals.outcome == 'success' || steps.evals.outcome == 'failure') }}",
  "skill-eval-nightly.yml": "${{ !cancelled() && (steps.evals.outcome == 'success' || steps.evals.outcome == 'failure') }}"
};
const evalDetection = () => parse(readWorkflow("ci.yml")).jobs.changes.steps.find(step => step.id === "detect").run;
const infrastructureCommands = {
  "skill-eval.yml": 'node scripts/check-eval-results.mjs ./results "$SKILL"',
  "skill-eval-nightly.yml": "node scripts/check-eval-results.mjs ./results ."
};

function runBash(script, cwd, env = {}) {
  const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
  const useGitBash = process.platform === "win32" && existsSync(gitBash);
  const toBashPath = value => {
    const match = /^([A-Za-z]):[\\/](.*)$/.exec(value);
    if (!match) return value;
    const root = useGitBash ? `/${match[1].toLowerCase()}` : `/mnt/${match[1].toLowerCase()}`;
    return `${root}/${match[2].replaceAll("\\", "/")}`;
  };
  const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
  const exports = Object.entries(env)
    .map(([name, value]) => `export ${name}=${quote(toBashPath(String(value)))}`)
    .join("\n");
  const nodeShim = process.platform === "win32"
    ? `node() { "${toBashPath(realpathSync(process.execPath))}" "$@"; }\n`
    : "";
  return spawnSync(useGitBash ? gitBash : "bash", ["-s"], {
    input: `${nodeShim}${exports}\n${script}`, cwd, encoding: "utf8",
    env: { ...process.env, ...env, BASH_ENV: "" }, timeout: 30_000
  });
}

function guardRecords(verdict) {
  const passed = verdict !== "negative";
  const grade = { passed, score: passed ? 1 : 0, details: [{ passed: true, score: 1 }] };
  if (verdict === "judge-error") grade.details[0].status = "error";
  const evalFilePath = "/repo/skills/router/evals/eval.yaml";
  return [
    {
      type: "trial-result",
      itemId: `${evalFilePath}::main::model::fixture::trial-0`,
      evalName: "router-eval",
      evalFilePath,
      variant: "main",
      model: "model",
      stimulus: "fixture",
      trialIndex: 0,
      totalTrials: 1,
      status: "success",
      gradeResult: grade
    },
    {
      type: "run-summary",
      hadExecutionErrors: false,
      passed,
      evals: [{
        name: "router-eval",
        evalFilePath,
        variant: "main",
        model: "model",
        passed,
        scoringApplied: true,
        stimuliRun: 1,
        stimuliTotal: 1,
        durationMs: 1
      }]
    }
  ];
}

function infrastructureCommand(name, expectedRuns = "router") {
  return `SKILL='${expectedRuns}'\n${getStepRun(readWorkflow(name), "Check evaluation infrastructure")}`;
}

for (const name of workflows) {
  const workflow = readWorkflow(name);
  const steps = workflow.split(/^      - name: /m).slice(1);

  test(`${name}: only evaluation jobs receive Copilot permission`, () => {
    assert.match(workflow, /^permissions:\r?\n  contents: read\r?\n/m);
    assert.match(workflow, /^    permissions:\r?\n      contents: read\r?\n      copilot-requests: write\r?\n/m);
    assert.equal(workflow.match(/: write\b/g)?.length, 1);
    assert.doesNotMatch(workflow, /secrets\.|preflight|has_token|write-all|secrets: inherit/);
  });

  test(`${name}: token uses runtime auth only in eval and redaction steps`, () => {
    for (const step of steps) {
      const usesToken = step.includes("COPILOT_GITHUB_TOKEN:");
      const runsEval = step.includes("vally eval") || step.includes("vally experiment run");
      const redacts = step.startsWith("Redact evaluation artifacts");
      assert.equal(usesToken, runsEval || redacts, step.split("\n")[0]);
      if (usesToken) {
        assert.match(step, /COPILOT_GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
        assert.doesNotMatch(step, /^\s+(?:GITHUB_TOKEN|GH_TOKEN|GITHUB_COPILOT_API_TOKEN):/m);
      }
      if (runsEval) {
        assert.match(step, /unset GITHUB_TOKEN GH_TOKEN GITHUB_COPILOT_API_TOKEN/);
      }
    }
    assert.doesNotMatch(workflow, /^\s{0,4}env:|(?:TOKEN|token).*>>.*GITHUB_(?:ENV|OUTPUT|PATH)/m);
  });

  test(`${name}: checkout credentials are not persisted and tool versions are pinned`, () => {
    const checkout = steps.find(step => step.startsWith("Checkout"));
    assert.match(checkout, /persist-credentials: false/);
    for (const action of workflow.matchAll(/uses: (\S+)/g)) {
      assert.match(action[1], /@[0-9a-f]{40}$/);
    }
    assert.match(workflow, /npm install --ignore-scripts --prefix "\$tools_dir" @microsoft\/vally-cli@0\.16\.0 @github\/copilot-linux-x64@1\.0\.80/);
  });

  test(`${name}: publishing requires successful redaction even after failed evaluations`, () => {
    const redact = steps.find(step => step.startsWith("Redact evaluation artifacts"));
    assert.match(redact, /id: redact/);
    assert.match(redact, /if: \$\{\{ !cancelled\(\) &&/);
    assert.match(redact, /run: node scripts\/redact-eval-artifacts\.mjs \.\/results/);
    for (const step of steps.filter(step => /^(Upload|Summarize)/.test(step))) {
      assert.ok(step.includes(publishCondition));
      assert.ok(steps.indexOf(step) > steps.indexOf(redact));
    }
    if (name === "skill-experiment.yml") {
      assert.match(redact, /\.\/experiment-output\.txt/);
    }
  });
}

test("PR evaluations allow Dependabot authors but exclude forks and Dependabot actors without privileged triggers", () => {
  const workflow = readWorkflow("skill-eval.yml");
  assert.deepEqual(Object.keys(parse(workflow).on), ["workflow_call"]);
  assert.equal(parse(workflow).jobs.eval.if,
    "needs.select.outputs.has_specs == 'true' && (github.event_name != 'pull_request' ||\n  github.event.pull_request.head.repo.full_name == github.event.pull_request.base.repo.full_name) &&\ngithub.actor != 'dependabot[bot]'");
  assert.doesNotMatch(workflow, /^\s*(pull_request_target|workflow_run):/m);
  assert.doesNotMatch(workflow, /gh pr diff|gh api/);
});

test("scheduled and manual triggers remain unchanged", () => {
  for (const [name, cron] of [["skill-eval-nightly.yml", "0 6 * * 0"], ["skill-experiment.yml", "0 6 * * 6"]]) {
    const workflow = readWorkflow(name);
    assert.ok(workflow.includes(`cron: "${cron}"`));
    assert.match(workflow, /^  workflow_dispatch:/m);
    assert.doesNotMatch(workflow, /^\s*(pull_request|pull_request_target|workflow_run):/m);
  }
});

test("gated evaluations fail closed while the comparative baseline remains informational", () => {
  const gate = readWorkflow("skill-eval.yml");
  assert.equal(gate.match(/vally eval \\/g)?.length, gate.match(/--require-pass/g)?.length);
  assert.doesNotMatch(gate, /\|\| true|continue-on-error/);

  const nightly = readWorkflow("skill-eval-nightly.yml");
  const nightlySteps = nightly.split(/^      - name: /m).slice(1);
  const gated = nightlySteps.find(step => step.startsWith("Run nightly evals"));
  assert.match(gated, /--require-pass/);
  assert.doesNotMatch(nightly, /\|\| true|continue-on-error/);

  const baseline = readWorkflow("skill-experiment.yml");
  assert.match(baseline, /tee experiment-output\.txt \|\| true/);
  assert.doesNotMatch(baseline, /Check evaluation infrastructure/);
});

test("PR evals use retry-eligible single trials while nightly preserves spec sampling", () => {
  const gate = readWorkflow("skill-eval.yml");
  assert.equal(gate.match(/--runs 1/g)?.length, 1);
  assert.equal(gate.match(/--max-retries 2/g)?.length, 1);
  assert.equal(gate.match(/--workers 1/g)?.length, 1);
  assert.match(gate, /Vally disables per-stimulus retries for multi-trial plans/);

  const nightly = readWorkflow("skill-eval-nightly.yml");
  assert.doesNotMatch(nightly, /--runs\b|--max-retries\b/);
});

for (const [name, condition] of Object.entries(infrastructureConditions)) {
  test(`${name}: infrastructure errors fail CI without bypassing redaction`, () => {
    const workflow = readWorkflow(name);
    const steps = workflow.split(/^      - name: /m).slice(1);
    const check = steps.find(step => step.startsWith("Check evaluation infrastructure"));
    const redact = steps.find(step => step.startsWith("Redact evaluation artifacts"));
    assert.ok(check);
    assert.ok(check.includes(`if: ${condition}`), "Run after success/failure, but not cancellation or an intentional skip");
    assert.ok(steps.indexOf(check) > steps.findLastIndex(step => step.includes("vally eval")));
    assert.ok(steps.indexOf(check) < steps.indexOf(redact));
    assert.match(redact, /if: \$\{\{ !cancelled\(\) &&/);
    assert.doesNotMatch(check, /TOKEN|continue-on-error|\|\| true/);
    const checkEnv = Object.values(parse(workflow).jobs).flatMap(job => job.steps ?? [])
      .find(step => step.name === "Check evaluation infrastructure").env;
    assert.deepEqual(checkEnv, name === "skill-eval.yml" ? { SKILL: "${{ matrix.skill }}" } : undefined);
    assert.equal(getStepRun(workflow, "Check evaluation infrastructure").trim(),
      infrastructureCommands[name]);
  });

  for (const [scenario, verdict, expectedStatus] of [
    ["valid results", "valid", 0],
    ["passing average with nested judge error", "judge-error", 1],
    ["valid negative verdict", "negative", 0],
    ["missing artifacts after an attempted run", "missing", 1]
  ]) {
    test(`${name}: actual guard command handles ${scenario}`, t => {
      const root = mkdtempSync(join(tmpdir(), "aspire-ci-guard-"));
      t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
      mkdirSync(join(root, "scripts"));
      writeFileSync(join(root, "scripts/check-eval-results.mjs"),
        readFileSync(join(repoRoot, "scripts/check-eval-results.mjs")));
      if (verdict !== "missing") {
        const directory = join(root, "results/router/run");
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "results.jsonl"),
          guardRecords(verdict).map(record => JSON.stringify(record)).join("\n"));
      }
      const result = runBash(infrastructureCommand(name), root);
      assert.ifError(result.error);
      assert.equal(result.status, expectedStatus, result.stderr);
      if (verdict === "judge-error") assert.match(result.stderr, /grading infrastructure error/);
      if (expectedStatus === 0) assert.match(result.stdout, /Checked 1 trials in 1 result files/);
    });
  }
}

test("skill-eval.yml: guard requires the matrix skill's run", t => {
  const root = mkdtempSync(join(tmpdir(), "aspire-ci-expected-runs-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/check-eval-results.mjs"),
    readFileSync(join(repoRoot, "scripts/check-eval-results.mjs")));
  const directory = join(root, "results/router/run");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "results.jsonl"),
    guardRecords("valid").map(record => JSON.stringify(record)).join("\n"));

  const result = runBash(infrastructureCommand("skill-eval.yml", "migration"), root);
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing expected evaluation run: migration/);
});

test("redaction and grading infrastructure stay covered by the eval workflow", () => {
  const gate = readWorkflow("skill-eval.yml");
  const detection = evalDetection();
  assert.ok(detection.includes("'scripts/redact-eval-artifacts.mjs'"));
  assert.match(gate, /scripts\/redact-eval-artifacts\.mjs\|scripts\/check-eval-results\.mjs/);
  for (const path of ["scripts/check-eval-results.mjs", "evals/grade-routing-entry.mjs"]) {
    assert.ok(detection.includes(`'${path}'`));
    assert.ok(gate.includes(path));
  }
});

function getStepRun(workflow, name) {
  const step = workflow.replaceAll("\r\n", "\n").split(/^      - name: /m)
    .find(value => value.startsWith(`${name}\n`));
  assert.ok(step, `Missing workflow step: ${name}`);
  const body = step.match(/^        run: \|\n((?: {10}[^\n]*\n|\n)*)/m)?.[1];
  assert.ok(body, `Missing run script: ${name}`);
  return body.replace(/^ {10}/gm, "");
}

// A temporary git repository for running the selection step against real
// commits, plus a runner that captures the step's GITHUB_OUTPUT.
function createSelectionRepo(t) {
  const root = mkdtempSync(join(tmpdir(), "aspire-ci-selection-"));
  const output = `${root}-outputs`;
  t.after(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    rmSync(output, { force: true });
  });
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (path, content = "fixture\n") => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const commit = message => {
    git("add", "--all");
    git("-c", "user.name=CI Test", "-c", "user.email=ci@example.test",
      "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const select = env => {
    writeFileSync(output, "");
    const script = getStepRun(readWorkflow("skill-eval.yml"), "Determine changed skill eval specs");
    const result = runBash(`gh() { echo "unexpected gh invocation: $*" >&2; return 2; }\n${script}`, root,
      { GITHUB_OUTPUT: output.replaceAll("\\", "/"), ...env });
    assert.ifError(result.error);
    return { ...result, output: readFileSync(output, "utf8").replaceAll("\r\n", "\n") };
  };
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  git("config", "core.quotepath", "true");
  return { root, git, write, commit, select };
}

// Runs PR selection over a base commit holding the specs and a head commit
// that changes each path and applies each [from, to] rename.
function runSelection(t, changedPaths, specs, skillDirs = [], { renames = [] } = {}) {
  const repo = createSelectionRepo(t);
  for (const spec of specs) repo.write(`skills/${spec}`, "");
  for (const dir of skillDirs) mkdirSync(join(repo.root, "skills", dir), { recursive: true });
  for (const [from] of renames) repo.write(from, "moved\n");
  const base = repo.commit("base");
  for (const path of changedPaths) repo.write(path, "changed\n");
  for (const [from, to] of renames) {
    mkdirSync(dirname(join(repo.root, to)), { recursive: true });
    repo.git("mv", "--", from, to);
  }
  const head = repo.commit("head");
  return repo.select({ EVENT_NAME: "pull_request", PR_BASE_SHA: base, PR_HEAD_SHA: head });
}

function runChangedSpecSelection(t, changedPaths, specs) {
  const result = runSelection(t, changedPaths, specs);
  assert.equal(result.status, 0, result.stderr);
  return result.output;
}

for (const changedPath of [".github/workflows/skill-eval.yml", "scripts/check-eval-results.mjs", "evals/grade-routing-entry.mjs"]) {
  test(`${changedPath}: an eval-infrastructure-only PR selects the router smoke evaluation`, t => {
    assert.equal(runChangedSpecSelection(t, [changedPath], ["aspire/evals/eval.yaml"]),
      "has_specs=true\nskills=[\"aspire\"]\n");
  });
}

test("routing helper changes add the router smoke eval to another changed skill", t => {
  assert.equal(runChangedSpecSelection(t,
    ["evals/grade-routing-entry.mjs", "skills/aspire-init/SKILL.md"],
    ["aspire/evals/eval.yaml", "aspire-init/evals/eval.yaml"]),
  "has_specs=true\nskills=[\"aspire-init\",\"aspire\"]\n");
});

test("routing helper changes de-duplicate an explicitly changed router spec", t => {
  assert.equal(runChangedSpecSelection(t,
    ["evals/grade-routing-entry.mjs", "skills/aspire/SKILL.md"],
    ["aspire/evals/eval.yaml"]),
  "has_specs=true\nskills=[\"aspire\"]\n");
});

test("an ordinary skill-only change selects only that skill", t => {
  assert.equal(runChangedSpecSelection(t, ["skills/aspire-init/SKILL.md"], ["aspire-init/evals/eval.yaml"]),
    "has_specs=true\nskills=[\"aspire-init\"]\n");
});

test("PR and push selection preserve non-ASCII paths quoted by Git", t => {
  const repo = createSelectionRepo(t);
  repo.write("skills/aspire-init/evals/eval.yaml", "");
  const base = repo.commit("base");
  repo.write("skills/aspire-init/references/café [guide].md");
  const head = repo.commit("head");

  for (const [event, env] of [
    ["pull request", { EVENT_NAME: "pull_request", PR_BASE_SHA: base, PR_HEAD_SHA: head }],
    ["push", { EVENT_NAME: "push", PUSH_BASE_SHA: base, PUSH_HEAD_SHA: head }]
  ]) {
    const result = repo.select(env);
    assert.equal(result.status, 0, `${event}: ${result.stderr}`);
    assert.equal(result.output, "has_specs=true\nskills=[\"aspire-init\"]\n", event);
  }
});

test("a change to any file under a skill selects that skill", t => {
  assert.equal(runChangedSpecSelection(t,
    ["skills/aspire-init/references/guide.md", "skills/aspireify/evals/fixtures/app/Program.cs"],
    ["aspire-init/evals/eval.yaml", "aspireify/evals/eval.yaml"]),
  "has_specs=true\nskills=[\"aspire-init\",\"aspireify\"]\n");
});

test("every path that CI treats as eval-relevant reaches a selection decision", async t => {
  const call = /if ! changed ((?:[^;])*?); then\s+run_skill_eval=false/.exec(evalDetection());
  assert.ok(call, "Missing Skill Eval detection");
  const pathspecs = [...call[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
  assert.ok(pathspecs.length > 0);
  const specs = ["aspire/evals/eval.yaml", "aspireify/evals/eval.yaml", "aspire-init/evals/eval.yaml"];
  for (const pathspec of pathspecs) {
    assert.doesNotMatch(pathspec, /^:|[*?[]/, `Use a plain path that select can mirror: ${pathspec}`);
    // A directory pathspec stands for any file beneath it.
    const examples = pathspec === "skills"
      ? ["skills/aspire-init/references/guide.md"]
      : statSync(join(repoRoot, pathspec)).isDirectory() ? [`${pathspec}/fixture.txt`] : [pathspec];
    for (const path of examples) {
      await t.test(path, st => {
        const result = runSelection(st, [path], specs);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.output, /^has_specs=true\nskills=\["[a-z0-9-]+"(,"[a-z0-9-]+")*\]\n$/);
      });
    }
  }
  await t.test("a skill without eval specs selects nothing and succeeds", st => {
    const result = runSelection(st, ["skills/no-evals/references/guide.md"], specs, ["no-evals"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, "has_specs=false\nskills=[]\n");
  });
});

for (const name of ["Upper", "bad$name", "bad name"]) {
  test(`an invalid skill name fails selection for a changed skill: ${name}`, t => {
    const result = runSelection(t, [`skills/${name}/SKILL.md`], [`${name}/evals/eval.yaml`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /::error::Invalid skill directory name/);
    assert.equal(result.output, "");
  });

  test(`an invalid skill name fails selection of every skill: ${name}`, t => {
    const result = runSelection(t, [".vally.yaml"], ["aspire/evals/eval.yaml", `${name}/evals/eval.yaml`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /::error::Invalid skill directory name/);
    assert.equal(result.output, "");
  });
}

for (const path of ["evals/grade-external-handoff.mjs", "evals/external-dependencies-python/worker.py",
  "evals/external-dependencies-python/settings.json", "evals/external-dependencies-python/requirements.txt"]) {
  test(`external dependency fixture changes select aspireify: ${path}`, t => {
    const detection = evalDetection();
    assert.ok(detection.includes(`'${path}'`) || detection.includes(`'${dirname(path).replaceAll("\\", "/")}'`));
    assert.equal(runChangedSpecSelection(t, [path], ["aspireify/evals/external-safety/eval.yaml"]),
      "has_specs=true\nskills=[\"aspireify\"]\n");
  });
}

test("external helper changes de-duplicate an explicitly changed aspireify spec", t => {
  assert.equal(runChangedSpecSelection(t,
    ["evals/grade-external-handoff.mjs", "skills/aspireify/SKILL.md"],
    ["aspireify/evals/external-safety/eval.yaml"]),
  "has_specs=true\nskills=[\"aspireify\"]\n");
});

test("a nested-only eval selects its owning skill", t => {
  assert.equal(runChangedSpecSelection(t, ["skills/aspireify/evals/safety/eval.yaml"],
    ["aspireify/evals/safety/eval.yaml"]),
  "has_specs=true\nskills=[\"aspireify\"]\n");
});

test("root and nested eval changes select the owning skill once", t => {
  assert.equal(runChangedSpecSelection(t,
    ["skills/aspireify/evals/eval.yaml", "skills/aspireify/evals/safety/eval.yaml"],
    ["aspireify/evals/eval.yaml", "aspireify/evals/safety/eval.yaml"]),
  "has_specs=true\nskills=[\"aspireify\"]\n");
});

for (const [name, failingSpec, expectedStatus] of [
  ["passes when both specs pass", "", 0],
  ["fails when the strict safety spec fails", "skills/aspireify/evals/safety/eval.yaml", 1],
  ["fails when the general spec fails", "skills/aspireify/evals/eval.yaml", 1]
]) {
  test(`scoped PR execution includes root and nested specs and ${name}`, t => {
    const root = mkdtempSync(join(tmpdir(), "aspire-ci-nested-evals-"));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const specs = ["skills/aspireify/evals/eval.yaml", "skills/aspireify/evals/safety/eval.yaml"];
    for (const spec of [...specs, "skills/aspire-init/evals/eval.yaml"]) {
      mkdirSync(dirname(join(root, spec)), { recursive: true });
      writeFileSync(join(root, spec), "");
    }
    const script = getStepRun(readWorkflow("skill-eval.yml"), "Run CI gate evals");
    const result = runBash(`
vally() {
  printf 'argument:%s\\n' "$@"
  for argument; do
    if [[ "$argument" = "${failingSpec}" ]]; then return 1; fi
  done
  return 0
}
${script}`, root, { SKILL: "aspireify" });
    assert.ifError(result.error);
    assert.equal(result.status, expectedStatus, result.stderr);
    const args = [...result.stdout.matchAll(/^argument:(.*)$/gm)].map(match => match[1]);
    const selectedSpecs = args.flatMap((arg, index) => arg === "--eval-spec" ? [args[index + 1]] : []);
    assert.deepEqual(selectedSpecs.sort(), [...specs].sort());
    assert.ok(args.includes("--require-pass"));
  });
}

test("a selected skill without eval specs fails instead of running no evaluations", t => {
  const root = mkdtempSync(join(tmpdir(), "aspire-ci-missing-specs-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const script = getStepRun(readWorkflow("skill-eval.yml"), "Run CI gate evals");
  const result = runBash(`vally() { echo "unexpected-eval"; }\n${script}`, root, { SKILL: "aspireify" });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /no match/);
  assert.doesNotMatch(result.stdout, /unexpected-eval/);
});

for (const [name, to, expected] of [
  ["to a shared path", "docs/guide.md", "[\"aspire-init\"]"],
  ["into another skill", "skills/aspireify/references/guide.md", "[\"aspire-init\",\"aspireify\"]"]
]) {
  test(`a PR that moves a file out of a skill ${name} selects that skill`, t => {
    const result = runSelection(t, [], ["aspire-init/evals/eval.yaml", "aspireify/evals/eval.yaml"], [],
      { renames: [["skills/aspire-init/references/guide.md", to]] });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `has_specs=true\nskills=${expected}\n`);
  });
}

test("PR selection diffs the same three-dot range as ci.yml detection", t => {
  assert.match(evalDetection(), /range="\$\{BASE_SHA:\?[^}]*\}\.\.\.\$\{HEAD_SHA:\?[^}]*\}"/);
  const workflow = readWorkflow("skill-eval.yml");
  assert.match(workflow, /git diff --name-only --no-renames -z "\$base\.\.\.\$head"/);
  assert.match(workflow, /PR_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(workflow, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  // Changes that land on the base branch after the PR forked are not the PR's.
  const repo = createSelectionRepo(t);
  repo.write("skills/aspire/evals/eval.yaml", "");
  repo.write("skills/aspire-init/evals/eval.yaml", "");
  const fork = repo.commit("fork point");
  repo.write("skills/aspire-init/SKILL.md");
  const head = repo.commit("PR change");
  repo.git("checkout", "--quiet", "--detach", fork);
  repo.write("skills/aspire/SKILL.md");
  const base = repo.commit("base branch change");
  repo.git("checkout", "--quiet", head);
  const result = repo.select({ EVENT_NAME: "pull_request", PR_BASE_SHA: base, PR_HEAD_SHA: head });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "has_specs=true\nskills=[\"aspire-init\"]\n");
});

test("pushes evaluate only the skills their diff changes", async t => {
  const repo = createSelectionRepo(t);
  repo.write("skills/aspire/evals/eval.yaml");
  repo.commit("aspire spec");
  repo.write("skills/aspire-init/evals/eval.yaml");
  const base = repo.commit("aspire-init spec");
  repo.write("skills/aspire-init/SKILL.md");
  const head = repo.commit("aspire-init skill");
  const select = env => {
    const result = repo.select(env);
    assert.equal(result.status, 0, result.stderr);
    return result.output;
  };
  await t.test("push", () => {
    assert.equal(select({ EVENT_NAME: "push", PUSH_BASE_SHA: base, PUSH_HEAD_SHA: head }),
      "has_specs=true\nskills=[\"aspire-init\"]\n");
  });
  await t.test("push creating a branch selects every skill with eval specs", () => {
    assert.equal(select({ EVENT_NAME: "push", PUSH_BASE_SHA: "0".repeat(40), PUSH_HEAD_SHA: head }),
      "has_specs=true\nskills=[\"aspire\",\"aspire-init\"]\n");
  });
  await t.test("push with several commits selects every skill they change", () => {
    repo.write("skills/aspire/references/guide.md");
    repo.commit("aspire guide");
    repo.write("skills/aspire-init/references/guide.md");
    const multiHead = repo.commit("aspire-init guide");
    assert.equal(select({ EVENT_NAME: "push", PUSH_BASE_SHA: head, PUSH_HEAD_SHA: multiHead }),
      "has_specs=true\nskills=[\"aspire\",\"aspire-init\"]\n");
  });
});

for (const [name, event, label] of [
  ["push", { EVENT_NAME: "push", PUSH_BASE_SHA: "1".repeat(40) }, "push base"],
  ["pull request", { EVENT_NAME: "pull_request", PR_BASE_SHA: "1".repeat(40) }, "pull request base"]
]) {
  test(`a ${name} whose base commit is not in the checkout fails with a clear error`, t => {
    const repo = createSelectionRepo(t);
    repo.write("skills/aspire-init/evals/eval.yaml");
    const head = repo.commit("head");
    const headKey = event.EVENT_NAME === "push" ? "PUSH_HEAD_SHA" : "PR_HEAD_SHA";
    const result = repo.select({ ...event, [headKey]: head });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`::error::Cannot resolve the ${label} commit 1{40}`));
    assert.equal(result.output, "");
  });
}
test("a global eval config change selects every skill with eval specs", t => {
  assert.equal(runChangedSpecSelection(t, [".vally.yaml"],
    ["aspire/evals/eval.yaml", "aspireify/evals/safety/eval.yaml", "no-evals/SKILL.md"]),
  "has_specs=true\nskills=[\"aspire\",\"aspireify\"]\n");
});

test("a change with no eval-relevant skills selects nothing", t => {
  assert.equal(runChangedSpecSelection(t, ["skills/no-evals/SKILL.md"], ["no-evals/SKILL.md"]),
    "has_specs=false\nskills=[]\n");
});

test("per-skill jobs apply the ci-gate suite filter from .vally.yaml", () => {
  const filter = parse(readFileSync(join(repoRoot, ".vally.yaml"), "utf8")).suites["ci-gate"].filter;
  assert.deepEqual(Object.keys(filter), ["priority"]);
  const script = getStepRun(readWorkflow("skill-eval.yml"), "Run CI gate evals");
  assert.ok(script.includes(`--tag priority=${filter.priority.join(",")}`));
  assert.doesNotMatch(script, /--suite/);
});

test("Skill Eval runs one job per selected skill, named after the skill", () => {
  const { select, eval: evaluate } = parse(readWorkflow("skill-eval.yml")).jobs;
  assert.equal(select.outputs.skills, "${{ steps.changed.outputs.skills }}");
  assert.equal(evaluate.needs, "select");
  assert.equal(evaluate.name, "${{ matrix.skill }}");
  assert.equal(evaluate.strategy["fail-fast"], false);
  assert.equal(evaluate.strategy.matrix.skill, "${{ fromJSON(needs.select.outputs.skills) }}");
  assert.equal(select.permissions, undefined);
  const upload = evaluate.steps.find(step => step.name === "Upload trajectories");
  assert.match(upload.with.name, /\$\{\{ matrix\.skill \}\}/);
});

test("skill lint uses the evaluation workflows' pinned Vally version", () => {
  const script = getStepRun(readWorkflow("skill-lint.yml"), "Install vally CLI");
  assert.deepEqual(script.match(/@microsoft\/vally-cli(?:@[^\s]+)?/g), ["@microsoft/vally-cli@0.16.0"]);
  assert.match(script, /vally --version/);
});

for (const [name, specs, expectedStatus] of [
  ["continues after the first failure", ["a-fail/evals/eval.yaml", "b-pass/evals/eval.yaml"], 1],
  ["reports every failure", ["a-fail/evals/eval.yaml", "b-pass/evals/eval.yaml", "c-fail/evals/eval.yaml"], 1],
  ["succeeds when all specs pass", ["a-pass/evals/eval.yaml", "b-pass/evals/eval.yaml"], 0],
  ["includes nested specs", ["a-pass/evals/eval.yaml", "a-pass/evals/safety/eval.yaml", "b-pass/evals/eval.yaml"], 0],
  ["reports nested failures", ["a-pass/evals/eval.yaml", "a-pass/evals/safety-fail/eval.yaml", "b-pass/evals/eval.yaml"], 1],
  ["rejects an empty spec set", [], 1]
]) {
  test(`eval spec lint ${name}`, () => {
    const root = mkdtempSync(join(tmpdir(), "aspire-eval-lint-"));
    try {
      for (const spec of specs) {
        const path = join(root, "skills", spec);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "");
      }
      const result = runBash(`
cd -- "${basename(root)}" || exit 1
vally() {
  if [[ "$#" -ne 3 || "$1" != lint || "$2" != --eval-spec ]]; then
    echo "Unexpected lint arguments" >&2
    return 64
  fi
  printf 'checked:%s\\n' "$3"
  [[ "$3" != skills/*-fail/evals/eval.yaml && "$3" != */safety-fail/eval.yaml ]]
}
${getStepRun(readWorkflow("skill-lint.yml"), "Validate eval specs")}
`, dirname(root));
      assert.ifError(result.error);
      assert.equal(result.status, expectedStatus, result.stderr);
      const expectedSpecs = specs.map(spec => `skills/${spec}`);
      assert.deepEqual(
        [...result.stdout.matchAll(/^checked:(.*)$/gm)].map(match => match[1]),
        expectedSpecs
      );
      assert.equal(result.stdout.match(/::group::Validating /g)?.length ?? 0, expectedSpecs.length);
      assert.equal(result.stdout.match(/::endgroup::/g)?.length ?? 0, expectedSpecs.length);
      if (specs.length === 0) assert.match(result.stderr, /No eval specs found/);
    }
    finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
