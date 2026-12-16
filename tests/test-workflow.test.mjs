import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { Repository } from "../scripts/release-git.mjs";
import {
  checkPlaceholders, checkWorkflows, compileArgs, compilerVersion,
  driftPaths, execute, placeholderChecks, runLocalCi
} from "../scripts/ci-local.mjs";

test("tests cover release PRs without duplicate release-branch push runs", () => {
  const workflow = parse(readFileSync(new URL("../.github/workflows/test.yml", import.meta.url), "utf8"));

  assert.deepEqual(workflow.on, {
    pull_request: { branches: ["main", "dev", "release/**"] },
    push: { branches: ["main", "dev"] }
  });
  assert.deepEqual(workflow.jobs.test.strategy.matrix.os, [
    "ubuntu-latest", "macos-latest", "windows-latest"
  ]);
});

  test("local CI commands stay aligned with CI run steps, compiler pin and drift scope", () => {
    const workflow = parse(readFileSync(new URL("../.github/workflows/test.yml", import.meta.url), "utf8"));
    const catalog = parse(readFileSync(new URL("../.github/workflows/catalog-check.yml", import.meta.url), "utf8"));
    const steps = workflow.jobs.test.steps;
    const byName = name => steps.find(step => step.name === name);
    assert.equal(byName("Test").run, "npm test");
    assert.ok(catalog.jobs["catalog-check"].steps.some(step => step.run === "npm run catalog:check"));
    assert.equal(byName("Setup pinned workflow compiler").with.version, compilerVersion);
    assert.equal(byName("Compile agentic workflows").run.trim(), ["gh", ...compileArgs].join(" "));
    const drift = byName("Reject generated workflow drift").run;
    assert.ok(drift.includes("git status --porcelain --untracked-files=all --"));
    assert.deepEqual([...drift.split(")")[0].matchAll(/'([^']+)'/g)].map(match => match[1]), driftPaths);
    const placeholders = byName("Test Windows Git placeholder checkout");
    assert.equal(placeholders.if, "runner.os == 'Windows'");
    assert.ok(placeholders.run.includes("git -c core.symlinks=false worktree add --detach"));
    assert.ok(placeholders.run.includes("git -c core.symlinks=false worktree remove"));
    assert.ok(placeholders.run.includes('node --test (Join-Path $checkout "tests\\canvas-ui.test.mjs")'));
    assert.ok(placeholders.run.includes('node --experimental-vm-modules --test --test-name-pattern="shared canvas assets are served locally"'));
    assert.ok(placeholders.run.includes('"tests\\fixtures\\aspire-apphosts-provider-boundary.mjs"'));
    assert.deepEqual(placeholderChecks, [
      ["--test", "tests/canvas-ui.test.mjs"],
      ["--experimental-vm-modules", "--test", "--test-name-pattern=shared canvas assets are served locally",
        "tests/fixtures/aspire-apphosts-provider-boundary.mjs"]
    ]);
    const covered = new Set([
      "Enable Git symlinks on Windows", "Install test dependencies", "Setup Bash on macOS",
      "Compile agentic workflows", "Reject generated workflow drift", "Test",
      "Test Windows Git placeholder checkout"
    ]);
    assert.deepEqual(steps.filter(step => step.run && !covered.has(step.name)), [],
      "New CI run steps require explicit local coverage or documented setup-only exclusion.");
  });

  function localRunner(t, overrides = {}) {
    const previous = process.env.npm_execpath;
    process.env.npm_execpath = "npm-cli.js";
    t.after(() => {
      if (previous === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = previous;
    });
    const calls = [];
    const messages = [];
    const options = {
      root: process.cwd(), platform: "linux",
      run: (command, args) => calls.push([command, args]),
      workflows: () => calls.push(["workflows"]),
      placeholders: () => calls.push(["placeholders"]),
      log: message => messages.push(message), ...overrides
    };
    return { calls, messages, run: () => runLocalCi(options) };
  }

  test("local runner executes both mandatory npm checks and reports platform skips", t => {
    const f = localRunner(t);
    f.run();
    assert.deepEqual(f.calls, [
      [process.execPath, ["npm-cli.js", "test"]],
      [process.execPath, ["npm-cli.js", "run", "catalog:check"]],
      ["workflows"]
    ]);
    assert.ok(f.messages.some(message => /Windows.*skipped/.test(message)));
  });

  test("Windows local runner includes placeholder checks", t => {
    const f = localRunner(t, { platform: "win32" });
    f.run();
    assert.deepEqual(f.calls.at(-1), ["placeholders"]);
    assert.ok(!f.messages.some(message => /Windows.*skipped/.test(message)));
  });

  for (const failed of ["test", "catalog:check"]) {
    test(`local runner fails when ${failed} fails instead of reporting success`, t => {
      const f = localRunner(t, {
        run: (_, args) => {
          if (args.includes(failed)) throw new Error(`${failed} failed`);
        }
      });
      assert.throws(f.run, new RegExp(`${failed} failed`));
      assert.deepEqual(f.messages, []);
    });
  }

  test("process execution propagates nonzero exits and missing executables", () => {
    assert.throws(() => execute(process.execPath, ["-e", "process.exit(7)"]), /failed \(7\)/);
    assert.throws(() => execute("aspire-ci-nonexistent-executable", []), /ENOENT/);
  });

  const installed = () => ({ status: 0, stdout: "gh aw\tgithub/gh-aw\tv0.91.8\n", stderr: "" });

  test("missing and mismatched compilers produce explicit skipped notices", () => {
    for (const probe of [
      () => ({ error: Object.assign(new Error("missing"), { code: "ENOENT" }) }),
      () => ({ status: 0, stdout: "", stderr: "" }),
      installed
    ]) {
      const messages = [];
      checkWorkflows(process.cwd(), () => "gh aw version v1.4.8", message => messages.push(message), probe);
      assert.equal(messages.length, 1);
      assert.match(messages[0], /Workflow compile\/drift check skipped:/);
    }
  });

  test("compiler discovery errors are not silently skipped", () => {
    assert.throws(() => checkWorkflows(process.cwd(), undefined, undefined,
      () => ({ status: 1, stdout: "", stderr: "authentication failed" })), /authentication failed/);
  });

  for (const outcome of ["clean", "drift", "compile failure"]) {
    test(`isolated compiler handles ${outcome} without touching local edits and cleans up`, t => {
      const root = mkdtempSync(join(tmpdir(), "ci-local-test-"));
      t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
      const local = join(root, "local.lock.yml");
      writeFileSync(local, "uncommitted edit");
      let checkout;
      const run = (command, args, options) => {
        if (command === "gh" && args[1] === "--version") return `gh aw version ${compilerVersion}`;
        if (command === "git" && args[0] === "clone") {
          checkout = args.at(-1);
          assert.notEqual(checkout, root);
        }
        if (args[0] === "rev-parse") return "abc123\n";
        if (command === "gh") {
          assert.deepEqual(args, compileArgs);
          assert.equal(options.cwd, checkout);
          if (outcome === "compile failure") throw new Error("compile failed");
        }
        if (args[0] === "status") return outcome === "drift" ? " M .github/workflows/test.lock.yml\n" : "";
        return "";
      };
      const check = () => checkWorkflows(root, run, () => {}, installed);
      if (outcome === "clean") check();
      else assert.throws(check, outcome === "drift" ? /not up to date/ : /compile failed/);
      assert.equal(readFileSync(local, "utf8"), "uncommitted edit");
      assert.ok(!existsSync(checkout));
    });
  }

  test("placeholder test failure removes the detached worktree and propagates", () => {
    const calls = [];
    let checkout;
    assert.throws(() => checkPlaceholders(process.cwd(), (command, args) => {
      calls.push(args);
      if (command === "git" && args.includes("add")) checkout = args.at(-2);
      if (command === process.execPath) throw new Error("placeholder failed");
    }), /placeholder failed/);
    assert.ok(calls.at(-1).includes("remove"));
    assert.ok(calls.at(-1).includes("--force"));
    assert.ok(!existsSync(checkout));
  });

test("workflow drift is checked in a real clone while committed and local files are preserved", t => {
  const root = mkdtempSync(join(tmpdir(), "ci-local-clone-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  execute("git", ["init", "--quiet", root]);
  const repo = new Repository(root);
  writeFileSync(join(root, "workflow.md"), "committed source\n");
  repo.run(["add", "--all"]);
  repo.run(["commit", "--quiet", "-m", "Initial source"]);
  writeFileSync(join(root, "workflow.md"), "local edit\n");
  const before = repo.run(["status", "--porcelain"]);
  let checkout;
  const run = (command, args, options) => {
    if (command === "gh" && args[1] === "--version") return `gh aw version ${compilerVersion}`;
    if (command === "gh") {
      checkout = options.cwd;
      writeFileSync(join(checkout, ".github", "dependabot.yml"), "generated drift\n");
      return "";
    }
    if (args[0] === "clone") {
      const result = execute(command, args, options);
      mkdirSync(join(args.at(-1), ".github"));
      return result;
    }
    return execute(command, args, options);
  };
  assert.throws(() => checkWorkflows(root, run, () => {}, installed), /not up to date/);
  assert.equal(readFileSync(join(root, "workflow.md"), "utf8"), "local edit\n");
  assert.equal(repo.run(["status", "--porcelain"]), before);
  assert.ok(!existsSync(checkout));
});

test("workflow drift check ignores a contributor's global core.autocrlf=true", t => {
  const root = mkdtempSync(join(tmpdir(), "ci-local-autocrlf-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const repoDir = join(root, "repo");
  const globalConfig = join(root, "gitconfig");
  writeFileSync(globalConfig, "[core]\n\tautocrlf = true\n");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig };
  const lockFile = join(".github", "workflows", "test.lock.yml");
  const content = "name: test\non: push\n";
  execute("git", ["init", "--quiet", repoDir]);
  mkdirSync(join(repoDir, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repoDir, lockFile), content);
  const git = args => execute("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: repoDir, env, stdio: "pipe" });
  git(["-c", "core.autocrlf=false", "add", "--all"]);
  git(["commit", "--quiet", "-m", "Initial lockfile"]);
  let checkout;
  const run = (command, args, options) => {
    if (command === "gh" && args[1] === "--version") return `gh aw version ${compilerVersion}`;
    if (command === "gh") {
      checkout = options.cwd;
      // The compiler regenerates identical LF content.
      writeFileSync(join(checkout, lockFile), content);
      return "";
    }
    return execute(command, args, { ...options, env });
  };
  checkWorkflows(repoDir, run, () => {}, installed);
  assert.ok(!existsSync(checkout));
});
