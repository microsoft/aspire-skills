import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repo = fileURLToPath(new URL("..", import.meta.url));
const helpers = join(repo, ".github", "skills", "pr-testing", "scripts");
const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" });
const canRun = process.platform === "win32" && pwsh.status === 0;
const quote = value => `'${value.replaceAll("'", "''")}'`;

function runPowerShell(command, env) {
  return spawnSync("pwsh", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
    cwd: repo,
    env,
    encoding: "utf8"
  });
}

test("PR testing helpers pin lint and evals to a clean worktree and preserve files on cleanup", { skip: !canRun }, t => {
  const temp = mkdtempSync(join(tmpdir(), "pr-testing-helpers-"));
  const runRoot = join(temp, "aspire-skills-pr-testing", `pr-123-0123456789ab-${"a".repeat(32)}`);
  const worktree = join(runRoot, "source");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  mkdirSync(runRoot, { recursive: true });
  execFileSync("git", ["worktree", "add", "--quiet", "--detach", worktree, sha], { cwd: repo });
  t.after(() => {
    rmSync(join(worktree, "keep-this.txt"), { force: true });
    rmSync(join(worktree, "node_modules"), { recursive: true, force: true });
    spawnSync("git", ["worktree", "remove", worktree], { cwd: repo, encoding: "utf8" });
    rmSync(temp, { recursive: true, force: true });
    const listed = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: repo, encoding: "utf8" });
    if (listed.includes(runRoot.split(/[\\/]/).at(-3))) {
      execFileSync("git", ["worktree", "remove", worktree], { cwd: repo });
    }
  });
  const manifestPath = join(runRoot, "pr-test.json");
  const manifest = {
    repository: "microsoft/aspire-skills",
    headRepository: "microsoft/aspire-skills",
    headSha: sha,
    worktreePath: worktree,
    gitRepositoryRoot: repo
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const log = join(temp, "vally-log.jsonl");
  const fake = join(temp, "fake-vally.mjs");
  const executable = join(temp, "vally.cmd");
  writeFileSync(fake, `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
appendFileSync(process.env.TEST_VALLY_LOG, JSON.stringify({ cwd: process.cwd(), args }) + "\\n");
if (args[0] === "--version") console.log("0.16.0");
if (args[0] === "eval") {
  const dir = join(args[args.indexOf("--output-dir") + 1], "run");
  mkdirSync(dir, { recursive: true });
  const evalFilePath = args[args.indexOf("--eval-spec") + 1];
  const trial = { type: "trial-result", evalName: "fixture", evalFilePath, variant: "main",
    stimulus: "fixture", status: "success", gradeResult: { passed: true, score: 1 } };
  const summary = { type: "run-summary", hadExecutionErrors: false, evals: [
    { name: "fixture", evalFilePath, variant: "main", stimuliRun: 1, stimuliTotal: 1 }
  ] };
  writeFileSync(join(dir, "results.jsonl"), [trial, summary].map(JSON.stringify).join("\\n"));
  writeFileSync(join(dir, "transcript.txt"), process.env.COPILOT_GITHUB_TOKEN);
  if (process.env.TEST_EVAL_FAIL) process.exit(2);
}
`);
  writeFileSync(executable, `@"${process.execPath}" "${fake}" %*\r\n`);
  const env = {
    ...process.env,
    TEMP: temp,
    TMP: temp,
    TEST_VALLY_LOG: log,
    COPILOT_GITHUB_TOKEN: "test-token-for-redaction"
  };
  const runner = quote(join(helpers, "Invoke-PrSkillEval.ps1"));
  const cleanup = quote(join(helpers, "Remove-PrTestWorktree.ps1"));
  const args = `-WorktreePath ${quote(worktree)} -HeadSha ${quote(sha)} -ExpectedSkillName aspireify -EvalSpec 'skills\\aspireify\\evals\\eval.yaml' -VallyExecutable ${quote(executable)}`;
  const invoke = extra => runPowerShell(`$ErrorActionPreference='Stop'; & ${runner} ${args} ${extra}`, env);

  const stale = runPowerShell(`$ErrorActionPreference='Stop'; & ${runner} -WorktreePath ${quote(worktree)} -HeadSha ${quote("0".repeat(40))} -ExpectedSkillName aspireify -EvalSpec 'skills\\aspireify\\evals\\eval.yaml' -VallyExecutable ${quote(executable)}`, env);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /not the required PR head/);
  assert.ok(!existsSync(log));

  const lint = invoke("");
  assert.equal(lint.status, 0, lint.stderr);
  let calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(calls.map(call => call.args.slice(0, 2)), [
    ["--version"], ["lint", "skills"], ["lint", "--eval-spec"]
  ]);
  assert.ok(calls.filter(call => call.args[0] === "lint")
    .every(call => statSync(call.cwd).ino === statSync(worktree).ino));
  assert.ok(!calls.some(call => call.args[0] === "eval"));

  const preview = invoke("-RunModelEvals -WhatIf");
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /What if/);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 3);

  const missingToken = runPowerShell(`$ErrorActionPreference='Stop'; & ${runner} ${args} -RunModelEvals -Confirm:$false`, {
    ...env, COPILOT_GITHUB_TOKEN: ""
  });
  assert.notEqual(missingToken.status, 0);
  assert.match(missingToken.stderr, /COPILOT_GITHUB_TOKEN must be set/);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 3);

  writeFileSync(manifestPath, JSON.stringify({ ...manifest, headRepository: "other/aspire-skills" }));
  const fork = invoke("-RunModelEvals -Confirm:$false");
  assert.notEqual(fork.status, 0);
  assert.match(fork.stderr, /Do not pass credentials to fork code/);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 3);
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const model = invoke("-RunModelEvals -Confirm:$false");
  assert.equal(model.status, 0, model.stderr);
  calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  const evaluation = calls.find(call => call.args[0] === "eval");
  assert.ok(evaluation);
  assert.equal(statSync(evaluation.cwd).ino, statSync(worktree).ino);
  const output = evaluation.args[evaluation.args.indexOf("--output-dir") + 1];
  assert.equal(output.split(/[\\/]/).at(-1), "aspireify");
  assert.equal(readFileSync(join(output, "run", "transcript.txt"), "utf8"), "***");

  const failed = runPowerShell(`$ErrorActionPreference='Stop'; & ${runner} ${args} -RunModelEvals -Confirm:$false`, {
    ...env, TEST_EVAL_FAIL: "1"
  });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Vally eval exit code: 2/);
  calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  const failedEval = calls.filter(call => call.args[0] === "eval").at(-1);
  const failedOutput = failedEval.args[failedEval.args.indexOf("--output-dir") + 1];
  assert.equal(readFileSync(join(failedOutput, "run", "transcript.txt"), "utf8"), "***");

  const untracked = join(worktree, "keep-this.txt");
  writeFileSync(untracked, "user work");
  const dirtyLint = invoke("");
  assert.notEqual(dirtyLint.status, 0);
  assert.match(dirtyLint.stderr, /changes or untracked files/);
  let remove = runPowerShell(`$ErrorActionPreference='Stop'; & ${cleanup} -WorktreePath ${quote(worktree)} -Confirm:$false`, env);
  assert.notEqual(remove.status, 0);
  assert.match(remove.stderr, /worktree with changes/);
  assert.ok(existsSync(untracked));
  rmSync(untracked);

  const ignored = join(worktree, "node_modules");
  mkdirSync(ignored);
  writeFileSync(join(ignored, "keep.txt"), "ignored work");
  remove = runPowerShell(`$ErrorActionPreference='Stop'; & ${cleanup} -WorktreePath ${quote(worktree)} -Confirm:$false`, env);
  assert.notEqual(remove.status, 0);
  assert.match(remove.stderr, /ignored files or directories/);
  assert.ok(existsSync(join(ignored, "keep.txt")));
  rmSync(ignored, { recursive: true });

  remove = runPowerShell(`$ErrorActionPreference='Stop'; & ${cleanup} -WorktreePath ${quote(worktree)} -Confirm:$false`, env);
  assert.equal(remove.status, 0, remove.stderr);
  assert.ok(!existsSync(worktree));
});

test("live skill scenario helper isolates Copilot, resumes turns, and verifies PR-head skill provenance", { skip: !canRun }, t => {
  const temp = mkdtempSync(join(tmpdir(), "pr-testing-scenario-"));
  const runRoot = join(temp, "run");
  const worktree = join(runRoot, "source");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  mkdirSync(runRoot, { recursive: true });
  execFileSync("git", ["worktree", "add", "--quiet", "--detach", worktree, sha], { cwd: repo });
  t.after(() => {
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: repo, encoding: "utf8" });
    rmSync(temp, { recursive: true, force: true });
  });
  const manifest = { repository: "microsoft/aspire-skills", headRepository: "microsoft/aspire-skills", headSha: sha, worktreePath: worktree };
  const manifestPath = join(runRoot, "pr-test.json");
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const log = join(temp, "copilot-log.jsonl");
  const fake = join(temp, "fake-copilot.mjs");
  writeFileSync(fake, `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const env = process.env;
appendFileSync(env.TEST_COPILOT_LOG, JSON.stringify({ cwd: process.cwd(), args, home: env.COPILOT_HOME,
  pluginDirOnly: env.COPILOT_PLUGIN_DIR_ONLY, skillsDirs: env.COPILOT_SKILLS_DIRS }) + "\\n");
const resume = args.find(arg => arg.startsWith("--resume="));
const id = resume ? resume.slice(9) : "11111111-2222-3333-4444-555555555555";
const state = join(env.COPILOT_HOME, "session-state", id);
mkdirSync(state, { recursive: true });
mkdirSync(join(env.COPILOT_HOME, "session-state", ".session-operation-locks"), { recursive: true });
const skill = env.TEST_SKILL_PATH || join(env.COPILOT_SKILLS_DIRS, "aspire", "SKILL.md");
const turn = resume ? "b" : "a";
appendFileSync(join(state, "events.jsonl"), [
  { type: "skill.invoked", data: { name: "aspire", path: skill } },
  { type: "tool.execution_start", data: { toolCallId: turn + "1", toolName: "powershell", arguments: { command: "aspire doctor" } } },
  { type: "tool.execution_complete", data: { toolCallId: turn + "1", success: false } },
  { type: "tool.execution_start", data: { toolCallId: turn + "2", toolName: "view", arguments: { path: "apphost.cs" } } },
  { type: "tool.execution_complete", data: { toolCallId: turn + "2", success: true } }
].map(JSON.stringify).join("\\n") + "\\n");
if (!resume) writeFileSync("created.txt", "fixture change");
console.log(JSON.stringify({ type: "assistant.message", data: { content: (resume ? "second " : "first ") + env.COPILOT_GITHUB_TOKEN } }));
console.log(JSON.stringify({ type: "result", sessionId: id, exitCode: 0 }));
process.exit(Number(env.TEST_EXIT || 0));
`);
  const executable = join(temp, "copilot.cmd");
  writeFileSync(executable, `@"${process.execPath}" "${fake}" %*\r\n`);
  const env = { ...process.env, TEMP: temp, TMP: temp, TEST_COPILOT_LOG: log, COPILOT_GITHUB_TOKEN: "scenario-test-token" };
  const runner = quote(join(helpers, "Invoke-PrSkillScenario.ps1"));
  const args = `-WorktreePath ${quote(worktree)} -HeadSha ${quote(sha)} -ScenarioId fixture -Prompt 'first' -FollowUpPrompt 'approve' -ExpectedSkillName aspire -CopilotExecutable ${quote(executable)}`;
  const invoke = (extra, overrides = {}) => runPowerShell(`$ErrorActionPreference='Stop'; & ${runner} ${args} ${extra} | ConvertTo-Json -Depth 6`, { ...env, ...overrides });

  const preview = invoke("-WhatIf");
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(!existsSync(log));

  writeFileSync(manifestPath, JSON.stringify({ ...manifest, headRepository: "other/aspire-skills" }));
  const fork = invoke("-Confirm:$false");
  assert.notEqual(fork.status, 0);
  assert.match(fork.stderr, /Do not pass credentials to fork code/);
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const stray = join(worktree, "skills", "aspire", "local-edit.md");
  writeFileSync(stray, "not at the PR head");
  const dirty = invoke("-Confirm:$false");
  assert.notEqual(dirty.status, 0);
  assert.match(dirty.stderr, /local changes/);
  rmSync(stray);
  assert.ok(!existsSync(log));

  const run = invoke("-Confirm:$false");
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  const calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.pluginDirOnly === "true" && call.skillsDirs === join(realpathSync.native(worktree), "skills")));
  assert.ok(!calls[0].args.some(arg => arg.startsWith("--resume")));
  assert.ok(calls[1].args.includes("--resume=11111111-2222-3333-4444-555555555555"));
  assert.ok(calls[0].args.includes("--deny-tool=shell(git push)"));
  assert.match(calls[0].home, /aspire-skills-pr-testing[\\/]scenario-fixture-[0-9a-f]{32}[\\/]copilot-home$/);
  assert.equal(summary.activationVerified, true, JSON.stringify(summary.invokedSkills));
  assert.equal(summary.runStatus, "completed");
  assert.equal(summary.turnsRun, 2);
  assert.equal(summary.finalMessage, "second ***");
  assert.deepEqual(summary.turns.map(turn => turn.finalMessage), ["first ***", "second ***"]);
  assert.deepEqual(summary.toolCalls.map(call => [call.turn, call.tool, call.command, call.path, call.outcome]), [
    [0, "powershell", "aspire doctor", null, "failed-or-denied"],
    [0, "view", null, "apphost.cs", "succeeded"],
    [1, "powershell", "aspire doctor", null, "failed-or-denied"],
    [1, "view", null, "apphost.cs", "succeeded"]
  ]);
  assert.match(summary.fixtureChanges.join("\n"), /A\s+created\.txt/);
  assert.match(summary.turns[0].fixtureChanges.join("\n"), /A\s+created\.txt/);
  assert.equal(summary.turns[1].fixtureChanges.length, 0);
  assert.ok(existsSync(join(summary.evidenceDirectory, "turn-0.patch")));
  assert.ok(existsSync(join(summary.fixtureDirectory, "created.txt")));
  assert.ok(!readFileSync(join(summary.evidenceDirectory, "turn-1.jsonl"), "utf8").includes("scenario-test-token"));

  const outside = invoke("-Confirm:$false", { TEST_SKILL_PATH: join(temp, "installed", "aspire", "SKILL.md") });
  assert.equal(outside.status, 0, outside.stderr);
  const outsideSummary = JSON.parse(outside.stdout);
  assert.equal(outsideSummary.activationVerified, false);
  assert.deepEqual(outsideSummary.missingExpectedSkills, ["aspire"]);

  const failed = invoke("-Confirm:$false", { TEST_EXIT: "1" });
  assert.equal(failed.status, 0, failed.stderr);
  const failedSummary = JSON.parse(failed.stdout);
  assert.equal(failedSummary.runStatus, "failed");
  assert.equal(failedSummary.turnsRun, 1);
  assert.equal(failedSummary.activationVerified, false);
});

test("PR canvas helpers stage resolved extension files and restore only their own settings change", { skip: !canRun }, t => {
  const temp = mkdtempSync(join(tmpdir(), "pr-canvas-helpers-"));
  const runRoot = join(temp, "run");
  const worktree = join(runRoot, "source");
  const home = join(temp, "copilot-home");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  mkdirSync(join(home, "session-state", "s1"), { recursive: true });
  execFileSync("git", ["worktree", "add", "--quiet", "--detach", worktree, sha], { cwd: repo });
  t.after(() => {
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: repo, encoding: "utf8" });
    rmSync(temp, { recursive: true, force: true });
  });
  writeFileSync(join(runRoot, "pr-test.json"), JSON.stringify({
    repository: "microsoft/aspire-skills", pullRequest: 175, headSha: sha, worktreePath: worktree
  }));
  const settingsPath = join(home, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({ model: "m", extensions: { disabledExtensions: ["plugin:other:x"] } }));
  const env = { ...process.env, TEMP: temp, TMP: temp };
  const run = command => {
    const result = runPowerShell(`$ErrorActionPreference='Stop'; ${command} | ConvertTo-Json -Depth 6`, env);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  const enable = `& ${quote(join(helpers, "Enable-PrCanvasExtension.ps1"))} -WorktreePath ${quote(worktree)} -ExtensionName aspireify -SessionId s1 -CopilotHome ${quote(home)} -Confirm:$false`;

  const loaded = run(enable);
  const staged = join(home, "session-state", "s1", "extensions", "aspireify-pr175");
  assert.equal(loaded.sessionExtensionId, "session:s1:aspireify-pr175");
  assert.equal(loaded.addedDisabledExtension, true);
  const theme = execFileSync("git", ["show", `${sha}:assets/canvas/theme.css`], { cwd: repo, encoding: "utf8" });
  assert.equal(readFileSync(join(staged, "ui", "canvas-theme.css"), "utf8").replaceAll("\r\n", "\n"), theme);
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")).extensions.disabledExtensions,
    ["plugin:other:x", "plugin:aspire:aspireify"]);

  const check = `& ${quote(join(helpers, "Test-PrCanvasExtension.ps1"))} -StatePath ${quote(loaded.statePath)}`;
  assert.equal(run(check).passed, true);
  writeFileSync(join(staged, "extension.mjs"), "tampered");
  const tampered = run(check);
  assert.equal(tampered.passed, false);
  assert.match(tampered.problems.join("\n"), /extension\.mjs/);

  const restored = run(`& ${quote(join(helpers, "Restore-PrCanvasExtension.ps1"))} -StatePath ${quote(loaded.statePath)} -Confirm:$false`);
  assert.equal(restored.reenabledInstalledExtension, true);
  assert.equal(existsSync(staged), false);
  assert.equal(existsSync(loaded.statePath), false);
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(settings.model, "m");
  assert.deepEqual(settings.extensions.disabledExtensions, ["plugin:other:x"]);

  writeFileSync(settingsPath, JSON.stringify({ extensions: { disabledExtensions: ["plugin:aspire:aspireify"] } }));
  const preDisabled = run(enable);
  assert.equal(preDisabled.addedDisabledExtension, false);
  const kept = run(`& ${quote(join(helpers, "Restore-PrCanvasExtension.ps1"))} -StatePath ${quote(preDisabled.statePath)} -Confirm:$false`);
  assert.equal(kept.installedExtensionStillDisabled, true);
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")).extensions.disabledExtensions, ["plugin:aspire:aspireify"]);
});
