import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";

const workflowText = readFileSync(
  new URL("../.github/workflows/pr-docs-check.md", import.meta.url),
  "utf8"
);
const workflow = parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(workflowText)[1]);
const generatedWorkflow = parse(readFileSync(
  new URL("../.github/workflows/pr-docs-check.lock.yml", import.meta.url),
  "utf8"
));
const resolverStep = workflow.jobs.resolve_source_pr.steps.find(
  step => step.name === "Resolve source PR"
);
const checkoutStep = workflow["pre-agent-steps"].find(
  step => step.name === "Check out the selected documentation target"
);
const notificationStep = workflow.jobs["notify-source-pr"].steps.find(
  step => step.name === "Report documentation outcome on source PR"
);
const targetResolverStep = workflow.jobs.resolve_docs_target.steps.find(
  step => step.name === "Resolve aspire.dev target branch"
);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const dispatchedPullRequest = number => ({
  number,
  title: `PR ${number}`,
  merged_at: "2026-11-02",
  base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
  head: { repo: { full_name: "microsoft/aspire-skills" } }
});

async function runSourceResolver(pullRequests, commitSha = "merge-sha", dispatch, dispatchOverrides = {}) {
  const outputs = {};
  const failures = [];
  const notices = [];
  let request;
  const github = {
    rest: {
      repos: {
        listPullRequestsAssociatedWithCommit: async value => {
          request = value;
          return { data: pullRequests };
        }
      },
      pulls: {
        get: async value => {
          request = value;
          return { data: { ...dispatchedPullRequest(value.pull_number), ...dispatchOverrides } };
        }
      }
    }
  };
  const core = {
    notice: message => notices.push(message),
    setFailed: message => failures.push(message),
    setOutput: (name, value) => { outputs[name] = value; }
  };
  const context = { repo: { owner: "microsoft", repo: "aspire-skills" } };
  const process = {
    env: dispatch
      ? { EVENT_NAME: "workflow_dispatch", INPUT_PR_NUMBER: dispatch }
      : { COMMIT_SHA: commitSha, EVENT_NAME: "push" }
  };
  const execute = new AsyncFunction("github", "core", "context", "process", resolverStep.with.script);
  await execute(github, core, context, process);
  return { failures, notices, outputs, request };
}

test("notification handles requested drafts and failures without issue fallback", () => {
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.ok(workflow.on.workflow_dispatch);
  assert.equal(workflow.on.pull_request, undefined);
  assert.equal(
    workflow.if,
    "(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.repository == 'microsoft/aspire-skills' && (github.event_name != 'workflow_dispatch' || github.ref == 'refs/heads/main')"
  );
  assert.match(workflow.jobs.agent.if, /resolve_source_pr\.outputs\.pr_number/);
  assert.match(workflow.jobs["notify-source-pr"].if, /create_pull_request/);
  assert.deepEqual(workflow.jobs.agent.needs, ["resolve_source_pr", "resolve_docs_target"]);
  assert.deepEqual(workflow.jobs["notify-source-pr"].needs, [
    "pre_activation", "activation", "agent", "resolve_source_pr", "resolve_docs_target",
    "detection", "safe_outputs"
  ]);
  assert.deepEqual(
    new Set(generatedWorkflow.jobs["notify-source-pr"].needs),
    new Set(workflow.jobs["notify-source-pr"].needs)
  );
  const tokenStep = workflow.jobs["notify-source-pr"].steps.find(
    step => step.name === "Mint aspire.dev read token"
  );
  assert.equal(tokenStep.if, "${{ needs.safe_outputs.outputs.created_pr_url != '' }}");
  assert.equal(tokenStep["continue-on-error"], true);
  const generatedNotification = generatedWorkflow.jobs["notify-source-pr"].steps.find(
    step => step.name === notificationStep.name
  );
  assert.equal(generatedNotification.with.script, notificationStep.with.script);
  assert.deepEqual(generatedNotification.env, notificationStep.env);
  assert.equal(
    workflow["safe-outputs"]["create-pull-request"]["base-branch"],
    "${{ needs.resolve_docs_target.outputs.target_branch }}"
  );
  assert.equal(
    workflow["safe-outputs"]["add-comment"].target,
    "${{ needs.resolve_docs_target.outputs.source_pr_number }}"
  );
  assert.equal(workflow["safe-outputs"]["create-pull-request"]["allowed-base-branches"], undefined);
  assert.equal(workflow["safe-outputs"]["create-pull-request"]["fallback-as-issue"], false);
  assert.match(workflowText, /call `report_incomplete`\s+with the blocker/);
});

function evaluateNotificationExpression(condition, {
  sourcePrNumber = "163",
  outputTypes = "",
  activated = "true",
  results = {},
  detectionConclusion = "",
  failedItems = "",
  appTokenFailed = "",
  cancelled = false
} = {}) {
  const needs = Object.fromEntries(
    ["pre_activation", "activation", "agent", "resolve_source_pr", "resolve_docs_target",
      "detection", "safe_outputs"].map(name => [name, {
      result: results[name] ?? "success",
      outputs: {}
    }])
  );
  needs.pre_activation.outputs.activated = activated;
  needs.agent.outputs.output_types = outputTypes;
  needs.resolve_source_pr.outputs.pr_number = sourcePrNumber;
  needs.detection.outputs.detection_conclusion = detectionConclusion;
  needs.safe_outputs.outputs.process_safe_outputs_items_failed = failedItems;
  needs.safe_outputs.outputs.app_token_minting_failed = appTokenFailed;
  const expression = condition
    .replace(/^\s*\${{\s*/, "")
    .replace(/\s*}}\s*$/, "")
    .replaceAll("needs.*.result", "Object.values(needs).map(job => job.result)");
  const evaluate = new Function("needs", "contains", "cancelled", `return (${expression});`);
  return evaluate(needs, (value, item) => value.includes(item), () => cancelled);
}

test("authored and generated notification conditions cover failures without duplicate no-docs comments", () => {
  for (const job of [
    workflow.jobs["notify-source-pr"],
    generatedWorkflow.jobs["notify-source-pr"]
  ]) {
    const condition = job.if;
    const failureExpression = job.steps.find(step => step.name === notificationStep.name).env.RUN_FAILED;
    const check = (input, expectedNotification, expectedFailure) => {
      assert.equal(evaluateNotificationExpression(condition, input), expectedNotification);
      assert.equal(evaluateNotificationExpression(failureExpression, input), expectedFailure);
    };
    check({ outputTypes: "create_pull_request" }, true, false);
    check({ outputTypes: "report_incomplete" }, true, true);
    check({ outputTypes: "missing_data" }, true, true);
    check({ outputTypes: "missing_tool" }, true, true);
    for (const failedJob of ["pre_activation", "activation", "agent", "resolve_docs_target", "detection", "safe_outputs"]) {
      check({ results: { [failedJob]: "failure" } }, true, true);
    }
    check({ results: { agent: "skipped" } }, true, false);
    check({ detectionConclusion: "failure" }, true, true);
    check({ failedItems: "1" }, true, true);
    check({ appTokenFailed: "true" }, true, true);
    check({ outputTypes: "add_comment" }, false, false);
    check({ outputTypes: "noop" }, false, false);
    check({ failedItems: "0" }, false, false);
    check({ results: { agent: "skipped" }, activated: "false" }, false, false);
    assert.equal(evaluateNotificationExpression(condition, {
      outputTypes: "report_incomplete", sourcePrNumber: ""
    }), false);
    assert.equal(evaluateNotificationExpression(condition, {
      outputTypes: "create_pull_request", cancelled: true
    }), false);
  }
});

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

function checkoutFixture(t, { shallow = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pr-docs-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const docsRemote = join(root, "aspire.dev.git");
  const docsSeed = join(root, "docs");
  const source = join(root, "aspire-skills");
  const workspace = join(root, "workspace");
  mkdirSync(docsSeed);
  mkdirSync(source);
  git(root, "init", "--bare", "--initial-branch=main", docsRemote);
  for (const directory of [docsSeed, source]) {
    git(directory, "init", "--initial-branch=main");
    git(directory, "config", "user.name", "Docs workflow test");
    git(directory, "config", "user.email", "docs-workflow@example.test");
  }

  const docWriter = join(".agents", "skills", "doc-writer", "SKILL.md");
  mkdirSync(join(docsSeed, ".agents", "skills", "doc-writer"), { recursive: true });
  writeFileSync(join(docsSeed, "page.mdx"), "main docs\n");
  writeFileSync(join(docsSeed, docWriter), "main doc writer\n");
  git(docsSeed, "add", "page.mdx", docWriter);
  git(docsSeed, "commit", "--quiet", "-m", "Main docs");
  git(docsSeed, "remote", "add", "origin", pathToFileURL(docsRemote).href);
  git(docsSeed, "push", "--quiet", "origin", "main");
  git(docsSeed, "switch", "--quiet", "-c", "release/17.1");
  writeFileSync(join(docsSeed, "page.mdx"), "release docs\n");
  writeFileSync(join(docsSeed, docWriter), "release doc writer\n");
  git(docsSeed, "commit", "--quiet", "-am", "Release docs");
  git(docsSeed, "push", "--quiet", "origin", "release/17.1");

  writeFileSync(join(source, "source-only.txt"), "aspire-skills\n");
  git(source, "add", "source-only.txt");
  git(source, "commit", "--quiet", "-m", "Source repository");
  git(source, "branch", "release/17.1");
  git(source, "branch", "release/99.9");

  git(root, "clone", "--quiet", ...(shallow ? ["--depth=1", "--single-branch"] : []),
    "--branch", "main", pathToFileURL(docsRemote).href, workspace);
  git(workspace, "config", "user.name", "Docs workflow test");
  git(workspace, "config", "user.email", "docs-workflow@example.test");
  git(workspace, "remote", "set-url", "origin", pathToFileURL(source).href);
  git(workspace, "fetch", "--quiet", "--no-tags", "origin",
    "+refs/heads/main:refs/remotes/origin/main",
    "+refs/heads/release/17.1:refs/remotes/origin/release/17.1");

  return { root, docsRemote, docsSeed, source, workspace };
}

function runTargetCheckout(fixture, {
  target = "release/17.1",
  sourcePrNumber = "163",
  rationale = "Targeting release/17.1.\nA \"quoted\" explanation."
} = {}) {
  const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
  const bash = process.platform === "win32" && existsSync(gitBash) ? gitBash : "bash";
  const contextPath = join(fixture.root, "target.json");
  const result = spawnSync(bash, ["-s"], {
    cwd: fixture.workspace,
    encoding: "utf8",
    input: checkoutStep.run,
    timeout: 30_000,
    env: {
      ...process.env,
      BASH_ENV: "",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(fixture.docsRemote).href}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/microsoft/aspire.dev.git",
      GITHUB_SERVER_URL: "https://github.com",
      GH_TOKEN: "read-only-fixture-token",
      SOURCE_PR_NUMBER: sourcePrNumber,
      TARGET_BRANCH: target,
      TARGET_RATIONALE: rationale,
      TARGET_CONTEXT_PATH: contextPath
    }
  });
  if (result.error) throw result.error;
  return { ...result, contextPath };
}

test("target checkout uses the docs repository even when source refs collide", t => {
  for (const target of ["main", "release/17.1"]) {
    const fixture = checkoutFixture(t);
    const docsCommit = git(fixture.docsSeed, "rev-parse", target);
    const sourceCommit = git(fixture.source, "rev-parse", target);
    assert.notEqual(docsCommit, sourceCommit);

    const rationale = `Targeting ${target}.\nA "quoted" explanation.`;
    const result = runTargetCheckout(fixture, { target, rationale });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(fixture.workspace, "rev-parse", "HEAD"), docsCommit);
    assert.equal(git(fixture.workspace, "rev-parse", `refs/remotes/gh-aw-target/${target}`), docsCommit);
    assert.equal(git(fixture.workspace, "rev-parse", `refs/remotes/origin/${target}`), docsCommit);
    assert.equal(git(fixture.workspace, "branch", "--show-current"), "docs/aspire-skills-163");
    assert.equal(git(fixture.workspace, "rev-parse", "--is-shallow-repository"), "true");
    assert.equal(readFileSync(join(fixture.workspace, "page.mdx"), "utf8").trim(),
      target === "main" ? "main docs" : "release docs");
    assert.equal(readFileSync(join(fixture.workspace, ".agents", "skills", "doc-writer", "SKILL.md"), "utf8").trim(),
      target === "main" ? "main doc writer" : "release doc writer");
    assert.equal(existsSync(join(fixture.workspace, "source-only.txt")), false);
    assert.deepEqual(JSON.parse(readFileSync(result.contextPath, "utf8")), {
      target_branch: target,
      target_rationale: rationale,
      docs_work_branch: "docs/aspire-skills-163"
    });
    writeFileSync(join(fixture.workspace, "page.mdx"), "updated docs\n");
    git(fixture.workspace, "add", "page.mdx");
    assert.equal(git(fixture.workspace, "diff", "--cached", "--name-only",
      `refs/remotes/origin/${target}`), "page.mdx");
    git(fixture.workspace, "commit", "--quiet", "-m", "Update documentation");
    const patch = git(fixture.workspace, "format-patch",
      `refs/remotes/origin/${target}..HEAD`, "--stdout");
    assert.match(patch, /^diff --git a\/page\.mdx b\/page\.mdx$/m);
    assert.doesNotMatch(patch, /source-only\.txt/);
  }
});

test("target checkout preserves full history and fails for a missing docs branch", t => {
  const full = checkoutFixture(t, { shallow: false });
  const result = runTargetCheckout(full);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(full.workspace, "rev-parse", "--is-shallow-repository"), "false");
  assert.equal(git(full.workspace, "rev-list", "--count", "HEAD"), "2");

  const missing = checkoutFixture(t);
  const failed = runTargetCheckout(missing, { target: "release/99.9" });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Failed to fetch aspire\.dev target branch: release\/99\.9/);
  assert.equal(git(missing.workspace, "branch", "--show-current"), "main");
  assert.equal(existsSync(failed.contextPath), false);
});

test("target checkout rejects invalid or incomplete inputs", t => {
  const fixture = checkoutFixture(t);
  for (const input of [{ target: "../main" }, { sourcePrNumber: "0" }, { rationale: "" }]) {
    const result = runTargetCheckout(fixture, input);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr,
      /Invalid documentation target branch|Invalid source PR number|target rationale is missing/);
    assert.equal(git(fixture.workspace, "branch", "--show-current"), "main");
    assert.equal(existsSync(result.contextPath), false);
  }
});

test("resolved target reaches the agent and the draft PR handler", () => {
  const tokenStep = workflow["pre-agent-steps"].find(
    step => step.name === "Mint aspire.dev target checkout token"
  );
  assert.equal(tokenStep.with.repositories, "aspire.dev");
  assert.equal(tokenStep.with["permission-contents"], "read");
  assert.equal(checkoutStep.env.GH_TOKEN, "${{ steps.target-checkout-token.outputs.token }}");
  assert.match(checkoutStep.run, /credential\.helper=!gh auth git-credential/);
  assert.ok(generatedWorkflow.jobs.agent.needs.includes("resolve_docs_target"));
  const generatedCheckout = generatedWorkflow.jobs.agent.steps.find(
    step => step.name === "Check out the selected documentation target"
  );
  assert.equal(generatedCheckout.env.GH_TOKEN, "${{ steps.target-checkout-token.outputs.token }}");
  assert.ok(generatedWorkflow.jobs.safe_outputs.needs.includes("resolve_docs_target"));
  assert.equal(
    workflow.jobs.resolve_docs_target.outputs.source_pr_number,
    "${{ needs.resolve_source_pr.outputs.pr_number }}"
  );
  const handler = generatedWorkflow.jobs.safe_outputs.steps.find(
    step => step.name === "Process Safe Outputs"
  );
  const config = JSON.parse(handler.env.GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG);
  assert.equal(config.create_pull_request.base_branch,
    "${{ needs.resolve_docs_target.outputs.target_branch }}");
  assert.equal(config.add_comment.target,
    "${{ needs.resolve_docs_target.outputs.source_pr_number }}");
  assert.equal(config.create_pull_request.allowed_base_branches, undefined);
  assert.match(workflowText, /Read `\/tmp\/gh-aw\/agent\/aspire-skills-docs-target\.json`/);
  assert.match(workflowText, /Stage and commit only the documentation paths you edited/);
  assert.doesNotMatch(workflowText.split(/^---\s*$/m).at(-1),
    /\$\{\{\s*needs\.resolve_docs_target\.outputs/);
});

test("main push resolution selects only its merged, same-repository main PR", async () => {
  const result = await runSourceResolver([
    {
      number: 162, title: "Not this commit", merged_at: "2026-11-01",
      merge_commit_sha: "other-sha",
      base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "microsoft/aspire-skills" } }
    },
    {
      number: 163, title: "Docs workflow", merged_at: "2026-11-02",
      merge_commit_sha: "merge-sha",
      base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "microsoft/aspire-skills" } }
    },
    {
      number: 164, title: "Fork PR", merged_at: "2026-11-02",
      merge_commit_sha: "merge-sha",
      base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "contributor/aspire-skills" } }
    },
    {
      number: 165, title: "Unmerged PR", merged_at: null,
      merge_commit_sha: "merge-sha",
      base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "microsoft/aspire-skills" } }
    },
    {
      number: 166, title: "Non-main PR", merged_at: "2026-11-02",
      merge_commit_sha: "merge-sha",
      base: { ref: "dev", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "microsoft/aspire-skills" } }
    }
  ]);

  assert.deepEqual(result.request, {
    owner: "microsoft", repo: "aspire-skills", commit_sha: "merge-sha"
  });
  assert.deepEqual(result.outputs, {
    pr_number: "163",
    pr_title: "Docs workflow"
  });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.notices, []);
});

test("main pushes without a matching PR skip documentation analysis", async () => {
  const result = await runSourceResolver([]);

  assert.deepEqual(result.outputs, {});
  assert.deepEqual(result.failures, []);
  assert.equal(result.notices.length, 1);
});

test("manual dispatch resolves the requested PR and rejects invalid numbers", async () => {
  const result = await runSourceResolver([], undefined, "168");
  assert.deepEqual(result.request, { owner: "microsoft", repo: "aspire-skills", pull_number: 168 });
  assert.deepEqual(result.outputs, {
    pr_number: "168",
    pr_title: "PR 168"
  });

  const invalid = await runSourceResolver([], undefined, "abc");
  assert.deepEqual(invalid.outputs, {});
  assert.deepEqual(invalid.failures, ["Invalid PR number: abc"]);
});

test("manual dispatch rejects PRs that are not same-repository merges to main", async () => {
  for (const overrides of [
    { merged_at: null },
    { base: { ref: "dev", repo: { full_name: "microsoft/aspire-skills" } } },
    { head: { repo: { full_name: "contributor/aspire-skills" } } },
    { head: { repo: null } }
  ]) {
    const result = await runSourceResolver([], undefined, "168", overrides);
    assert.deepEqual(result.outputs, {});
    assert.deepEqual(result.failures, ["PR #168 is not a same-repository PR merged to main."]);
  }
});

async function runTargetResolver({ branches, pages = [{ branches, next: "" }] }) {
  const outputs = {};
  const failures = [];
  const logs = [];
  const requests = [];
  const core = {
    info: message => logs.push(message),
    setFailed: message => failures.push(message),
    setOutput: (name, value) => { outputs[name] = value; }
  };
  const process = { env: {} };
  const fetch = async url => {
    requests.push(url);
    const page = pages[requests.length - 1];
    return {
      ok: true,
      json: async () => page.branches.map(name => ({ name })),
      headers: { get: () => page.next ? `<${page.next}>; rel="next"` : "" }
    };
  };
  const execute = new AsyncFunction(
    "core", "process", "fetch", targetResolverStep.with.script
  );
  await execute(core, process, fetch);
  return { failures, logs, outputs, requests };
}

test("target resolver follows branch pagination", async () => {
  const nextPage = "https://api.github.com/repos/microsoft/aspire.dev/branches?per_page=100&page=2";
  const result = await runTargetResolver({
    pages: [
      { branches: ["main", "release/17.1"], next: nextPage },
      { branches: ["release/18.0"], next: "" }
    ]
  });

  assert.deepEqual(result.outputs, {
    target_branch: "release/18.0",
    target_rationale: "Targeting `release/18.0`, the latest aspire.dev release branch."
  });
  assert.deepEqual(result.requests, [
    "https://api.github.com/repos/microsoft/aspire.dev/branches?per_page=100",
    nextPage
  ]);
  assert.deepEqual(result.failures, []);
});

test("target resolver selects the latest numeric release branch", async () => {
  const result = await runTargetResolver({
    branches: ["main", "release/9.10", "release/17.1", "release/17.0", "release/17.0-preview"]
  });

  assert.deepEqual(result.outputs, {
    target_branch: "release/17.1",
    target_rationale: "Targeting `release/17.1`, the latest aspire.dev release branch."
  });
  assert.deepEqual(result.failures, []);
});

test("target resolver uses main when aspire.dev has no release branches", async () => {
  const result = await runTargetResolver({
    branches: ["main", "release/17-preview"]
  });

  assert.deepEqual(result.outputs, {
    target_branch: "main",
    target_rationale: "Targeting `main` because aspire.dev has no release/* branches."
  });
  assert.deepEqual(result.failures, []);
});

test("ambiguous merged PR matches fail instead of selecting arbitrarily", async () => {
  const makePullRequest = number => ({
    number, title: `PR ${number}`, merged_at: "2026-11-02",
    merge_commit_sha: "merge-sha",
    base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
    head: { repo: { full_name: "microsoft/aspire-skills" } }
  });
  const result = await runSourceResolver([makePullRequest(163), makePullRequest(164)]);

  assert.deepEqual(result.outputs, {});
  assert.match(result.failures[0], /multiple merged source PRs/);
});

async function runNotification({
  draftPrUrl = "https://github.com/microsoft/aspire.dev/pull/42",
  sourcePrNumber = "163",
  comments = [],
  events = [],
  failListing = false,
  failCreate = false,
  failMinimization = false,
  draftRequested = true,
  runFailed = false,
  token = "test-token",
  fetchStatus = 200,
  fetchError,
  draftPrBase = "release/17.1",
  draftPrBody = "## Documentation summary\nUpdated the skills guide for the new integration.\n\n## Trigger\nA new consumer-facing integration changed the setup flow."
} = {}) {
  const createdComments = [];
  const minimizedIds = [];
  const warnings = [];
  const failures = [];
  const github = {
    paginate: async () => {
      events.push("list");
      if (failListing) throw new Error("listing failed");
      return comments;
    },
    graphql: async (_query, { id }) => {
      events.push("minimize");
      if (failMinimization) throw new Error("minimization failed");
      minimizedIds.push(id);
    },
    rest: {
      issues: {
        listComments: {},
        createComment: async comment => {
          events.push("create");
          if (failCreate) throw new Error("creation failed");
          createdComments.push(comment);
        }
      }
    }
  };
  const core = {
    warning: message => warnings.push(message),
    setFailed: message => failures.push(message)
  };
  const context = { repo: { owner: "microsoft", repo: "aspire-skills" } };
  const fetch = async () => {
    if (fetchError) throw new Error(fetchError);
    return {
      ok: fetchStatus === 200,
      status: fetchStatus,
      json: async () => ({ number: 42, base: { ref: draftPrBase }, body: draftPrBody })
    };
  };
  const process = {
    env: {
      DRAFT_PR_URL: draftPrUrl,
      SOURCE_PR_NUMBER: sourcePrNumber,
      TARGET_BRANCH: "release/17.1",
      TARGET_RATIONALE: "Targeting `release/17.1`, the latest aspire.dev release branch.",
      DRAFT_PR_REQUESTED: String(draftRequested),
      RUN_FAILED: String(runFailed),
      ASPIRE_DEV_TOKEN: token,
      WORKFLOW_RUN_URL: "https://github.com/microsoft/aspire-skills/actions/runs/99"
    }
  };
  const execute = new AsyncFunction(
    "github", "core", "context", "process", "fetch", notificationStep.with.script
  );
  await execute(github, core, context, process, fetch);
  return { createdComments, minimizedIds, warnings, failures };
}

test("draft and failure notifications use the marker gh-aw uses to hide older comments", async () => {
  for (const input of [{}, { draftPrUrl: "" }]) {
    const result = await runNotification(input);

    assert.equal(result.createdComments.length, 1);
    assert.ok(result.createdComments[0].body.includes("<!-- gh-aw-workflow-id: pr-docs-check -->"));
  }
});

test("draft and failure notifications minimize previous no-docs and legacy comments", async () => {
  const comments = [
    {
      id: 1, node_id: "no-docs-footer",
      body: "No documentation update needed.\n<!-- gh-aw-agentic-workflow: PR documentation check, workflow_id: pr-docs-check, run: https://github.com/microsoft/aspire-skills/actions/runs/1 -->"
    },
    {
      id: 2, node_id: "no-docs-marker",
      body: "No documentation update needed.\n<!-- gh-aw-workflow-id: pr-docs-check -->"
    },
    { id: 3, node_id: "legacy", body: "<!-- pr-docs-check:notify-source-pr --> old" },
    {
      id: 4, node_id: "different-workflow",
      body: "<!-- gh-aw-agentic-workflow: Another workflow, workflow_id: pr-docs-check-other, run: https://example.com -->"
    },
    {
      id: 5, node_id: "reaction",
      body: "<!-- gh-aw-comment-type: reaction -->\n<!-- gh-aw-workflow-id: pr-docs-check -->"
    },
    { id: 6, node_id: "human", body: "An unrelated comment." },
    {
      id: 7, node_id: "no-docs-footer-last",
      body: "<!-- gh-aw-agentic-workflow: PR documentation check, workflow_id: pr-docs-check -->"
    }
  ];

  for (const input of [{}, { draftPrUrl: "" }]) {
    const result = await runNotification({ ...input, comments });

    assert.deepEqual(result.minimizedIds, ["no-docs-footer", "no-docs-marker", "legacy", "no-docs-footer-last"]);
    assert.equal(result.createdComments.length, 1);
  }
});

test("notification continues when minimizing an older comment fails", async () => {
  const result = await runNotification({
    comments: [{ id: 1, node_id: "comment-node", body: "<!-- pr-docs-check:notify-source-pr --> old" }],
    failMinimization: true
  });

  assert.equal(result.warnings.length, 1);
  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /https:\/\/github\.com\/microsoft\/aspire\.dev\/pull\/42/);
  assert.match(result.createdComments[0].body, /targeting `release\/17\.1`/);
  assert.match(result.createdComments[0].body, /latest aspire\.dev release branch/);
  assert.match(result.createdComments[0].body, /Updated the skills guide/);
  assert.match(result.createdComments[0].body, /Triggered by: A new consumer-facing integration/);
  assert.deepEqual(result.failures, []);
});

test("notification reports a missing docs PR and marks the run failed", async () => {
  const result = await runNotification({ draftPrUrl: "" });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /no draft PR was created/);
  assert.match(result.createdComments[0].body, /actions\/runs\/99/);
  assert.deepEqual(result.failures, ["Documentation was needed, but no draft PR was created."]);
});

test("notification reports incomplete runs without claiming docs were needed", async () => {
  const result = await runNotification({ draftPrUrl: "", draftRequested: false, runFailed: true });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /documentation check did not complete/);
  assert.doesNotMatch(result.createdComments[0].body, /Documentation was needed/);
  assert.deepEqual(result.failures, ["The documentation check did not complete."]);
});

test("invalid draft PR URLs produce a failure comment without echoing the URL", async () => {
  const result = await runNotification({ draftPrUrl: "https://example.com/pull/42" });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /not a microsoft\/aspire\.dev pull request/);
  assert.doesNotMatch(result.createdComments[0].body, /example\.com/);
  assert.deepEqual(result.failures, ["Created PR URL is not a microsoft/aspire.dev pull request."]);
});

test("invalid source PR numbers are rejected before comment mutations", async () => {
  const result = await runNotification({ sourcePrNumber: "0" });

  assert.deepEqual(result.createdComments, []);
  assert.deepEqual(result.failures, ["Invalid source PR number: 0"]);
});

test("notification rejects a docs PR with an unexpected target branch", async () => {
  const result = await runNotification({ draftPrBase: "main" });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /targets main; expected release\/17\.1/);
  assert.match(result.createdComments[0].body, /https:\/\/github\.com\/microsoft\/aspire\.dev\/pull\/42/);
  assert.deepEqual(result.failures, [
    "Created PR targets main; expected release/17.1."
  ]);
});

test("notification rejects a docs PR missing its summary or trigger", async () => {
  for (const draftPrBody of [
    "No structured details.",
    "## Documentation summary\n\n## Trigger\nA trigger.",
    "## Documentation summary\nA summary.\n\n## Trigger\n"
  ]) {
    const result = await runNotification({ draftPrBody });

    assert.equal(result.createdComments.length, 1);
    assert.match(result.createdComments[0].body, /https:\/\/github\.com\/microsoft\/aspire\.dev\/pull\/42/);
    assert.deepEqual(result.failures, [
      "Created PR is missing its documentation summary or trigger details."
    ]);
  }
});

test("notification preserves complete multiline sections and stops at the next heading", async () => {
  const result = await runNotification({
    draftPrBody: [
      "## Documentation summary",
      "First summary line.",
      "",
      "### Details",
      "Second summary line.",
      "",
      "## Trigger",
      "First trigger line.",
      "",
      "Second trigger line.",
      "",
      "## Files",
      "Do not include this section."
    ].join("\r\n")
  });

  assert.equal(result.createdComments.length, 1);
  const body = result.createdComments[0].body;
  assert.match(body, /First summary line\.\r?\n\r?\n### Details\r?\nSecond summary line\./);
  assert.match(body, /Triggered by: First trigger line\.\r?\n\r?\nSecond trigger line\./);
  assert.doesNotMatch(body, /Do not include this section/);
  assert.deepEqual(result.failures, []);
});

test("notification reports draft inspection failures and preserves the valid draft link", async () => {
  for (const input of [{ token: "" }, { fetchStatus: 403 }, { fetchError: "network unavailable" }]) {
    const result = await runNotification(input);

    assert.equal(result.createdComments.length, 1);
    assert.match(result.createdComments[0].body, /https:\/\/github\.com\/microsoft\/aspire\.dev\/pull\/42/);
    assert.equal(result.failures.length, 1);
  }
});

test("notification retains draft details when another workflow job fails", async () => {
  const result = await runNotification({ runFailed: true });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /Updated the skills guide/);
  assert.match(result.createdComments[0].body, /workflow reported a failure/);
  assert.match(result.createdComments[0].body, /actions\/runs\/99/);
  assert.deepEqual(result.failures, ["The documentation workflow did not complete successfully."]);
});

test("notification posts before minimizing and preserves old comments if posting fails", async () => {
  const comments = [{ id: 1, node_id: "comment-node", body: "<!-- pr-docs-check:notify-source-pr --> old" }];
  const events = [];
  await runNotification({ comments, events });
  assert.deepEqual(events, ["list", "create", "minimize"]);

  const failedEvents = [];
  await assert.rejects(runNotification({ comments, events: failedEvents, failCreate: true }), /creation failed/);
  assert.deepEqual(failedEvents, ["list", "create"]);
});

test("notification posts when listing older comments fails", async () => {
  const result = await runNotification({ failListing: true });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.warnings[0], /Failed to list older comments: listing failed/);
  assert.deepEqual(result.failures, []);
});
