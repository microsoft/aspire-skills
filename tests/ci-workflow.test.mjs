import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const readWorkflow = name => parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"));
const ci = readWorkflow("ci.yml");
const detector = ci.jobs.changes.steps.find(step => step.id === "detect");
const gate = ci.jobs.results.steps[0];
const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const bash = process.platform === "win32" && existsSync(gitBash) ? gitBash : "bash";
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

function runBash(script, cwd, env) {
  const result = spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", "-s"], {
    cwd, encoding: "utf8", input: script, timeout: 30_000,
    env: { ...cleanEnv, BASH_ENV: "", ...env }
  });
  if (result.error) throw result.error;
  return result;
}

test("CI runs only for PRs into protected branches and calls each check only through ci.yml", () => {
  assert.deepEqual(ci.on.pull_request, { branches: ["main", "dev", "release/**"] });
  for (const job of ["tests", "catalogs", "skill-lint", "skill-eval"]) {
    const callee = readWorkflow(ci.jobs[job].uses.replace("./.github/workflows/", ""));
    assert.deepEqual(Object.keys(callee.on), ["workflow_call"], job);
  }
});

test("Final Results always runs after every check", () => {
  const results = ci.jobs.results;
  assert.equal(results.name, "Final Results");
  assert.equal(results.if, "always()");
  assert.deepEqual(new Set(results.needs), new Set(Object.keys(ci.jobs).filter(job => job !== "results")));
});

test("Final Results checks the result of every job it needs", () => {
  const required = new Set([...gate.run.matchAll(/^\s*require "[^"]+" \S+ "\$(\w+)"$/gm)].map(match => match[1]));
  for (const job of ci.jobs.results.needs) {
    const resultVars = Object.entries(gate.env)
      .filter(([, value]) => value === `\${{ needs.${job}.result }}`)
      .map(([key]) => key);
    assert.equal(resultVars.length, 1, `${job} result must be passed to the gate exactly once`);
    assert.ok(required.has(resultVars[0]), `${job} result must be checked with require`);
  }
});

test("CI detects which checks each event needs", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-workflow-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args) => execFileSync("git", args, { cwd, env: cleanEnv, encoding: "utf8" }).trim();
  const commit = path => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "fixture\n");
    git("add", "--", path);
    git("-c", "user.name=CI Test", "-c", "user.email=ci@example.test",
      "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", path);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  const common = commit("common.txt");
  const base = commit("base-only.yaml");
  const detect = env => {
    const output = join(cwd, "github-output.txt");
    writeFileSync(output, "");
    const result = runBash(detector.run, cwd, { GITHUB_OUTPUT: output, ...env });
    return { ...result, output: readFileSync(output, "utf8").trim().split(/\r?\n/).filter(Boolean) };
  };
  const sameRepo = { HEAD_REPO: "microsoft/aspire-skills", BASE_REPO: "microsoft/aspire-skills", ACTOR: "maintainer" };
  const pullRequest = (path, env = {}) => {
    git("checkout", "--quiet", "--detach", common);
    return detect({ EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: commit(path), ...sameRepo, ...env });
  };

  for (const [path, runCatalogs, runSkillLint, runSkillEval] of [
    ["README.md", false, false, false],
    ["skills/example/SKILL.md", true, true, true],
    ["skills/example/evals/scenario/eval.yaml", true, true, true],
    ["skills/example/evals/fixture.yaml", true, true, true],
    ["skills/example/references/guide.md", true, false, true],
    ["skills/example/assets/template.json", true, false, true],
    // The plugin mirror only holds symlinks to skills/, and select never maps
    // it to a skill, so a mirror-only change does not need Skill Eval.
    [".github/plugins/aspire-skills/skills/example/SKILL.md", false, true, false],
    [".vally.yaml", false, true, true],
    [".github/workflows/skill-lint.yml", false, true, false],
    [".github/workflows/ci.yml", true, true, false],
    [".github/workflows/skill-eval.yml", false, false, true],
    ["scripts/redact-eval-artifacts.mjs", false, false, true],
    ["scripts/check-eval-results.mjs", false, false, true],
    ["evals/grade-routing-entry.mjs", false, false, true],
    ["evals/grade-external-handoff.mjs", false, false, true],
    ["evals/external-dependencies-python/worker.py", false, false, true],
    ["opencode/v1/index.json", true, false, false],
    ["package.json", true, false, false],
    ["scripts/build-opencode-catalog.mjs", true, false, false],
    ["scripts/check-opencode-catalog.mjs", true, false, false],
    ["scripts/release-catalog.mjs", true, false, false],
    ["scripts/release-git.mjs", true, false, false],
    [".github/workflows/catalog-check.yml", true, false, false]
  ]) {
    await t.test(`PR changing ${path}`, () => {
      const result = pullRequest(path);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, [
        `run_catalogs=${runCatalogs}`, `run_skill_lint=${runSkillLint}`, `run_skill_eval=${runSkillEval}`
      ]);
      if (!runCatalogs) assert.match(result.stdout, /::notice::.*skipping OpenCode catalogs/);
      if (!runSkillLint) assert.match(result.stdout, /::notice::.*skipping Skill Lint/);
      if (!runSkillEval) assert.match(result.stdout, /::notice::.*skipping Skill Eval/);
    });
  }

  for (const [name, env] of [
    ["fork PR", { HEAD_REPO: "contributor/aspire-skills" }],
    ["Dependabot-triggered PR", { ACTOR: "dependabot[bot]" }]
  ]) {
    await t.test(`${name} skips Skill Eval`, () => {
      const result = pullRequest("skills/example/SKILL.md", env);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, ["run_catalogs=true", "run_skill_lint=true", "run_skill_eval=false"]);
      assert.match(result.stdout, /::notice::.*fork PRs or Dependabot; skipping Skill Eval/);
    });
  }

  for (const ref of ["refs/heads/dev", "refs/heads/main", "refs/heads/release/1.2.3"]) {
    await t.test(`push to ${ref}`, () => {
      const result = detect({ EVENT_NAME: "push", GITHUB_REF: ref });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, ["run_catalogs=true", "run_skill_lint=true", "run_skill_eval=true"]);
      assert.doesNotMatch(result.stdout, /::notice::/);
    });
  }

  await t.test("invalid PR comparison fails", () => {
    const result = detect({ EVENT_NAME: "pull_request", BASE_SHA: "no-such-revision", HEAD_SHA: common });
    assert.ok(result.status > 1, result.stderr);
    assert.match(result.stdout, /::error::Could not compare/);
    assert.deepEqual(result.output, []);
  });

  await t.test("missing PR base fails", () => {
    const result = detect({ EVENT_NAME: "pull_request", BASE_SHA: "", HEAD_SHA: common });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing pull request base SHA/);
    assert.deepEqual(result.output, []);
  });
});

test("Final Results passes only when every needed check succeeded", async t => {
  const passing = {
    CHANGES_RESULT: "success",
    RUN_CATALOGS: "false", CATALOGS_RESULT: "skipped",
    TESTS_RESULT: "success",
    RUN_SKILL_LINT: "false", SKILL_LINT_RESULT: "skipped",
    RUN_SKILL_EVAL: "false", SKILL_EVAL_RESULT: "skipped"
  };
  for (const [name, overrides, expected] of [
    ["all needed checks succeed", {}, 0],
    ["skill lint ran and passed", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "success" }, 0],
    ["skill lint needed but failed", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "failure" }, 1],
    ["skill lint needed but skipped", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "skipped" }, 1],
    ["skill eval ran and passed", { RUN_SKILL_EVAL: "true", SKILL_EVAL_RESULT: "success" }, 0],
    ["skill eval needed but failed", { RUN_SKILL_EVAL: "true", SKILL_EVAL_RESULT: "failure" }, 1],
    ["skill eval needed but skipped", { RUN_SKILL_EVAL: "true", SKILL_EVAL_RESULT: "skipped" }, 1],
    ["skill eval needed but cancelled", { RUN_SKILL_EVAL: "true", SKILL_EVAL_RESULT: "cancelled" }, 1],
    ["tests failed", { TESTS_RESULT: "failure" }, 1],
    ["tests cancelled", { TESTS_RESULT: "cancelled" }, 1],
    ["tests skipped", { TESTS_RESULT: "skipped" }, 1],
    ["catalogs ran and passed", { RUN_CATALOGS: "true", CATALOGS_RESULT: "success" }, 0],
    ["catalogs needed but failed", { RUN_CATALOGS: "true", CATALOGS_RESULT: "failure" }, 1],
    ["catalogs needed but skipped", { RUN_CATALOGS: "true", CATALOGS_RESULT: "skipped" }, 1],
    ["detection succeeded without the catalog output", { RUN_CATALOGS: "" }, 1],
    ["detection failed with no outputs", { CHANGES_RESULT: "failure", RUN_CATALOGS: "", RUN_SKILL_LINT: "", RUN_SKILL_EVAL: "" }, 1],
    ["detection succeeded without outputs", { RUN_SKILL_LINT: "" }, 1],
    ["detection succeeded without the eval output", { RUN_SKILL_EVAL: "" }, 1],
    ["unneeded check failed", { RUN_SKILL_LINT: "false", SKILL_LINT_RESULT: "failure" }, 1],
    ["unneeded check cancelled", { RUN_SKILL_LINT: "false", SKILL_LINT_RESULT: "cancelled" }, 1]
  ]) {
    await t.test(name, () => {
      const result = runBash(gate.run, tmpdir(), { ...passing, ...overrides });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      if (expected) assert.match(result.stdout, /::error::/);
    });
  }
});
