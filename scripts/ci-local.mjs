import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const compilerVersion = "v0.91.8";
export const compileArgs = [
  "aw", "compile", "--purge", "--validate",
  "--action-mode", "action", "--action-tag", "866158eb5c6cbfd3c614104e3d3d6634e246d220",
  "--no-check-update", "--schedule-seed", "microsoft/aspire-skills"
];
export const driftPaths = [
  ".github/aw/actions-lock.json",
  ".github/dependabot.yml",
  ".github/workflows/*.lock.yml",
  ".github/workflows/agentics-maintenance*.yml"
];
export const placeholderChecks = [
  ["--test", "tests/canvas-ui.test.mjs"],
  ["--experimental-vm-modules", "--test",
    "--test-name-pattern=shared canvas assets are served locally",
    "tests/fixtures/aspire-apphosts-provider-boundary.mjs"]
];

export function execute(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8", stdio: "inherit", ...options
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal ?? result.status}).`);
  }
  return result.stdout;
}

function npmRun(script, cwd, run) {
  // npm exposes its JS entry point; invoking it with Node avoids cmd.exe quoting.
  if (!process.env.npm_execpath) throw new Error("Run this command through npm run ci:local.");
  run(process.execPath, [process.env.npm_execpath, ...script], { cwd });
}

export function checkWorkflows(root, run = execute, log = console.log, spawn = spawnSync) {
  const probe = spawn("gh", ["extension", "list"], { cwd: root, encoding: "utf8" });
  if (probe.error?.code === "ENOENT") {
    log("Workflow compile/drift check skipped: GitHub CLI is not installed.");
    return;
  }
  if (probe.error) throw probe.error;
  if (probe.status !== 0) throw new Error(`Cannot inspect gh extensions: ${probe.stderr.trim()}`);
  if (!probe.stdout.split(/\r?\n/).some(line => /\bgithub\/gh-aw\b/.test(line))) {
    log("Workflow compile/drift check skipped: gh aw is not installed.");
    return;
  }
  const version = run("gh", ["aw", "--version"], { cwd: root, stdio: "pipe" }).trim();
  if (!version.split(/\s+/).includes(compilerVersion)) {
    log(`Workflow compile/drift check skipped: CI requires gh aw ${compilerVersion}; found ${version}.`);
    return;
  }

  const temporary = mkdtempSync(join(tmpdir(), "aspire-ci-compile-"));
  const checkout = join(temporary, "checkout");
  try {
    // Compile only the committed tree, like catalog:check, never the working copy.
    // Pin line endings in the clone so a contributor's core.autocrlf cannot cause false drift.
    run("git", [
      "clone", "--quiet", "--no-hardlinks", "--no-checkout", "--config", "core.autocrlf=false", root, checkout
    ], { cwd: root });
    const head = run("git", ["rev-parse", "HEAD"], { cwd: root, stdio: "pipe" }).trim();
    run("git", ["-c", `core.symlinks=${process.platform !== "win32"}`, "checkout", "--quiet", "--detach", head], { cwd: checkout });
    run("gh", compileArgs, { cwd: checkout });
    const changes = run("git", [
      "status", "--porcelain", "--untracked-files=all", "--", ...driftPaths
    ], { cwd: checkout, stdio: "pipe" });
    if (changes.trim()) {
      throw new Error(`Generated agentic workflow files are not up to date:\n${changes}`);
    }
    log("Committed workflow compile/drift check passed.");
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function checkPlaceholders(root, run = execute) {
  const temporary = mkdtempSync(join(tmpdir(), "aspire-ci-placeholder-"));
  const checkout = join(temporary, "checkout");
  let added = false;
  try {
    run("git", ["-c", "core.symlinks=false", "worktree", "add", "--detach", checkout, "HEAD"], { cwd: root });
    added = true;
    for (const check of placeholderChecks) {
      const args = [...check];
      args[args.length - 1] = join(checkout, ...args.at(-1).split("/"));
      run(process.execPath, args, { cwd: checkout });
    }
  } finally {
    try {
      if (added) {
        // Disposable checkout: tests may dirty it, so force removal to avoid stale registrations.
        run("git", ["-c", "core.symlinks=false", "worktree", "remove", "--force", checkout], { cwd: root });
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export function runLocalCi({
  root = process.cwd(), platform = process.platform,
  run = execute, workflows = checkWorkflows, placeholders = checkPlaceholders,
  log = console.log
} = {}) {
  npmRun(["test"], root, run);
  npmRun(["run", "catalog:check"], root, run);
  workflows(root, run, log);
  if (platform === "win32") {
    placeholders(root, run);
  } else {
    log("Windows Git placeholder check skipped: Windows-only CI check.");
  }
  log("Local CI checks passed (see explicit skips above).");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    runLocalCi();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
