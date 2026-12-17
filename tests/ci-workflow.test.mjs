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
  assert.ok(Object.hasOwn(ci.on, "merge_group"));
  assert.equal(ci.jobs.catalogs.if, undefined);
  for (const job of ["tests", "catalogs", "skill-lint", "changelog", "release-branch"]) {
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
  const pullRequest = (path, target = "refs/heads/dev") => {
    git("checkout", "--quiet", "--detach", common);
    return detect({ EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: commit(path), TARGET_REF: target });
  };
  const outputs = (skillLint, target) => [
    `run_skill_lint=${skillLint}`,
    `run_changelog_check=${target === "refs/heads/dev"}`,
    `run_release_branch_check=${target === "refs/heads/main"}`
  ];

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
      assert.deepEqual(result.output, outputs(runSkillLint, "refs/heads/dev"));
      if (!runSkillLint) assert.match(result.stdout, /::notice::.*skipping Skill Lint/);
    });
  }

  for (const target of ["refs/heads/main", "refs/heads/release/1.2.3"]) {
    await t.test(`PR into ${target} selects that branch's release checks`, () => {
      const result = pullRequest("README.md", target);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, outputs(false, target));
    });
  }

  for (const ref of ["refs/heads/dev", "refs/heads/main", "refs/heads/release/1.2.3"]) {
    await t.test(`push to ${ref}`, () => {
      const result = detect({ EVENT_NAME: "push", TARGET_REF: ref });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, outputs(true, ref));
      assert.doesNotMatch(result.stdout, /skipping Skill Lint/);
      assert.equal(/skipping Changelog check/.test(result.stdout), ref !== "refs/heads/dev");
      assert.equal(/skipping Release branch check/.test(result.stdout), ref !== "refs/heads/main");
    });
  }

  for (const ref of ["refs/heads/dev", "refs/heads/main"]) {
    await t.test(`merge group into ${ref}`, () => {
      const result = detect({ EVENT_NAME: "merge_group", TARGET_REF: ref });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.output, outputs(true, ref));
    });
  }

  await t.test("missing target branch fails", () => {
    const result = detect({ EVENT_NAME: "push", TARGET_REF: "" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing target branch ref/);
    assert.deepEqual(result.output, []);
  });

  await t.test("invalid PR comparison fails", () => {
    const result = detect({ EVENT_NAME: "pull_request", BASE_SHA: "no-such-revision", HEAD_SHA: common, TARGET_REF: "refs/heads/dev" });
    assert.ok(result.status > 1, result.stderr);
    assert.match(result.stdout, /::error::Could not compare/);
    assert.deepEqual(result.output, []);
  });

  await t.test("missing PR base fails", () => {
    const result = detect({ EVENT_NAME: "pull_request", BASE_SHA: "", HEAD_SHA: common, TARGET_REF: "refs/heads/dev" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing pull request base SHA/);
    assert.deepEqual(result.output, []);
  });
});

test("Final Results passes only when every needed check succeeded", async t => {
  const passing = {
    CHANGES_RESULT: "success", CATALOGS_RESULT: "success",
    TESTS_RESULT: "success",
    RUN_SKILL_LINT: "false", SKILL_LINT_RESULT: "skipped",
    RUN_CHANGELOG_CHECK: "true", CHANGELOG_RESULT: "success",
    RUN_RELEASE_BRANCH_CHECK: "false", RELEASE_BRANCH_RESULT: "skipped"
  };
  for (const [name, overrides, expected] of [
    ["all needed checks succeed", {}, 0],
    ["skill lint ran and passed", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "success" }, 0],
    ["skill lint needed but failed", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "failure" }, 1],
    ["skill lint needed but skipped", { RUN_SKILL_LINT: "true", SKILL_LINT_RESULT: "skipped" }, 1],
    ["changelog check failed", { CHANGELOG_RESULT: "failure" }, 1],
    ["changelog check needed but skipped", { CHANGELOG_RESULT: "skipped" }, 1],
    ["release branch check ran and passed", {
      RUN_CHANGELOG_CHECK: "false", CHANGELOG_RESULT: "skipped",
      RUN_RELEASE_BRANCH_CHECK: "true", RELEASE_BRANCH_RESULT: "success"
    }, 0],
    ["release branch check needed but failed", { RUN_RELEASE_BRANCH_CHECK: "true", RELEASE_BRANCH_RESULT: "failure" }, 1],
    ["release branch check needed but skipped", { RUN_RELEASE_BRANCH_CHECK: "true", RELEASE_BRANCH_RESULT: "skipped" }, 1],
    ["tests failed", { TESTS_RESULT: "failure" }, 1],
    ["tests cancelled", { TESTS_RESULT: "cancelled" }, 1],
    ["tests skipped", { TESTS_RESULT: "skipped" }, 1],
    ["catalogs failed", { CATALOGS_RESULT: "failure" }, 1],
    ["detection failed with no outputs", { CHANGES_RESULT: "failure", RUN_SKILL_LINT: "" }, 1],
    ["detection succeeded without outputs", { RUN_SKILL_LINT: "" }, 1],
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
