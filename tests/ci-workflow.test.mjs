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

test("CI reports on every PR and calls each check only through ci.yml", () => {
  assert.deepEqual(Object.keys(ci.on.pull_request), ["types"]);
  assert.ok(ci.on.pull_request.types.includes("edited"));
  assert.ok(Object.hasOwn(ci.on, "merge_group"));
  assert.equal(ci.jobs.catalogs.if, undefined);
  for (const job of ["tests", "catalogs", "skill-lint"]) {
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
  const pullRequest = (path, baseRef = "dev") => {
    git("checkout", "--quiet", "--detach", common);
    return detect({ EVENT_NAME: "pull_request", BASE_REF: baseRef, BASE_SHA: base, HEAD_SHA: commit(path) });
  };

  for (const [path, runSkillLint] of [
    ["README.md", false],
    ["skills/example/SKILL.md", true],
    ["skills/example/evals/scenario/eval.yaml", true],
    [".vally.yaml", true],
    [".github/workflows/skill-lint.yml", true],
    [".github/workflows/ci.yml", true]
  ]) {
    await t.test(`PR changing ${path}`, () => {
      const result = pullRequest(path);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, ["run_tests=true", `run_skill_lint=${runSkillLint}`]);
      if (!runSkillLint) assert.match(result.stdout, /::notice::.*skipping Skill Lint/);
    });
  }

  for (const [baseRef, runTests] of [["main", true], ["release/1.2.3", true], ["feature/stack", false]]) {
    await t.test(`PR into ${baseRef}`, () => {
      const result = pullRequest("README.md", baseRef);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.output[0], `run_tests=${runTests}`);
      assert.equal(/::notice::.*skipping tests/.test(result.stdout), !runTests);
    });
  }

  for (const [ref, runTests] of [["refs/heads/dev", true], ["refs/heads/main", true], ["refs/heads/release/1.2.3", false]]) {
    await t.test(`push to ${ref}`, () => {
      const result = detect({ EVENT_NAME: "push", GITHUB_REF: ref });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, [`run_tests=${runTests}`, "run_skill_lint=true"]);
      assert.equal(/::notice::.*skipping tests/.test(result.stdout), !runTests);
    });
  }

  await t.test("merge group", () => {
    const result = detect({ EVENT_NAME: "merge_group", GITHUB_REF: "refs/heads/gh-readonly-queue/dev/pr-1" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.output, ["run_tests=true", "run_skill_lint=true"]);
  });

  await t.test("invalid PR comparison fails", () => {
    const result = detect({ EVENT_NAME: "pull_request", BASE_REF: "dev", BASE_SHA: "no-such-revision", HEAD_SHA: common });
    assert.ok(result.status > 1, result.stderr);
    assert.match(result.stdout, /::error::Could not compare/);
    assert.deepEqual(result.output, []);
  });

  await t.test("missing PR base fails", () => {
    const result = detect({ EVENT_NAME: "pull_request", BASE_REF: "dev", BASE_SHA: "", HEAD_SHA: common });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing pull request base SHA/);
    assert.deepEqual(result.output, []);
  });
});

test("Final Results passes only when every needed check succeeded", async t => {
  const passing = {
    CHANGES_RESULT: "success", CATALOGS_RESULT: "success",
    RUN_TESTS: "true", TESTS_RESULT: "success",
    RUN_SKILL_LINT: "false", SKILL_LINT_RESULT: "skipped"
  };
  for (const [name, overrides, expected] of [
    ["all needed checks succeed", {}, 0],
    ["skill lint ran and passed", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "success" }, 0],
    ["tests not needed and skipped", { RUN_TESTS: "false", TESTS_RESULT: "skipped" }, 0],
    ["skill lint needed but failed", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "failure" }, 1],
    ["skill lint needed but skipped", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "skipped" }, 1],
    ["tests failed", { TESTS_RESULT: "failure" }, 1],
    ["tests cancelled", { TESTS_RESULT: "cancelled" }, 1],
    ["catalogs failed", { CATALOGS_RESULT: "failure" }, 1],
    ["detection failed with no outputs", { CHANGES_RESULT: "failure", RUN_TESTS: "", TESTS_RESULT: "skipped", RUN_SKILL_LINT: "" }, 1],
    ["detection succeeded without outputs", { RUN_TESTS: "", TESTS_RESULT: "skipped" }, 1],
    ["unneeded check failed", { RUN_TESTS: "false", TESTS_RESULT: "failure" }, 1],
    ["unneeded check cancelled", { RUN_SKILL_LINT: "false", SKILL_LINT_RESULT: "cancelled" }, 1]
  ]) {
    await t.test(name, () => {
      const result = runBash(gate.run, tmpdir(), { ...passing, ...overrides });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      if (expected) assert.match(result.stdout, /::error::/);
    });
  }
});
