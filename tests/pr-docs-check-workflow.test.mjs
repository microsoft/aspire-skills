import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const workflowText = readFileSync(
  new URL("../.github/workflows/pr-docs-check.md", import.meta.url),
  "utf8"
);
const workflow = parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(workflowText)[1]);
const resolverStep = workflow.jobs.resolve_source_pr.steps.find(
  step => step.name === "Resolve source PR"
);
const notificationStep = workflow.jobs["notify-source-pr"].steps.find(
  step => step.name === "Report documentation outcome on source PR"
);
const targetResolverStep = workflow.jobs.resolve_docs_target.steps.find(
  step => step.name === "Resolve aspire.dev target branch"
);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function runSourceResolver(pullRequests, commitSha = "merge-sha", dispatch) {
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
          return {
            data: {
              number: value.pull_number,
              title: `PR ${value.pull_number}`,
              milestone: { title: "17.1" },
              base: { ref: "main" }
            }
          };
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

test("notification handles only requested draft PRs without issue fallback", () => {
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.ok(workflow.on.workflow_dispatch);
  assert.equal(workflow.on.pull_request, undefined);
  assert.match(workflow.jobs.agent.if, /resolve_source_pr\.outputs\.pr_number/);
  assert.match(workflow.jobs["notify-source-pr"].if, /create_pull_request/);
  assert.deepEqual(workflow.jobs.agent.needs, ["resolve_source_pr", "resolve_docs_target"]);
  assert.deepEqual(workflow.jobs["notify-source-pr"].needs, [
    "agent", "resolve_source_pr", "resolve_docs_target", "safe_outputs"
  ]);
  assert.equal(
    workflow["safe-outputs"]["create-pull-request"]["base-branch"],
    "${{ needs.resolve_docs_target.outputs.target_branch || 'main' }}"
  );
  assert.deepEqual(workflow["safe-outputs"]["create-pull-request"]["allowed-base-branches"], [
    "main", "release/*"
  ]);
  assert.equal(workflow["safe-outputs"]["create-pull-request"]["fallback-as-issue"], false);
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
      milestone: { title: "17.1" },
      base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "microsoft/aspire-skills" } }
    },
    {
      number: 164, title: "Fork PR", merged_at: "2026-11-02",
      merge_commit_sha: "merge-sha",
      base: { ref: "main", repo: { full_name: "microsoft/aspire-skills" } },
      head: { repo: { full_name: "contributor/aspire-skills" } }
    }
  ]);

  assert.deepEqual(result.request, {
    owner: "microsoft", repo: "aspire-skills", commit_sha: "merge-sha"
  });
  assert.deepEqual(result.outputs, {
    pr_number: "163",
    pr_title: "Docs workflow",
    pr_milestone: "17.1",
    pr_base_ref: "main"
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
    pr_title: "PR 168",
    pr_milestone: "17.1",
    pr_base_ref: "main"
  });

  const invalid = await runSourceResolver([], undefined, "abc");
  assert.deepEqual(invalid.outputs, {});
  assert.deepEqual(invalid.failures, ["Invalid PR number: abc"]);
});

async function runTargetResolver({ milestone = "", baseRef = "main", branches }) {
  const outputs = {};
  const failures = [];
  const logs = [];
  const core = {
    info: message => logs.push(message),
    setFailed: message => failures.push(message),
    setOutput: (name, value) => { outputs[name] = value; }
  };
  const process = { env: { SOURCE_PR_MILESTONE: milestone, SOURCE_PR_BASE_REF: baseRef } };
  const fetch = async () => ({
    ok: true,
    json: async () => branches.map(name => ({ name })),
    headers: { get: () => "" }
  });
  const execute = new AsyncFunction(
    "core", "process", "fetch", targetResolverStep.with.script
  );
  await execute(core, process, fetch);
  return { failures, logs, outputs };
}

test("target resolver uses a matching source PR milestone", async () => {
  const result = await runTargetResolver({
    milestone: "17.1",
    branches: ["main", "release/17.0", "release/17.1"]
  });

  assert.deepEqual(result.outputs, {
    target_branch: "release/17.1",
    target_rationale: "Targeting `release/17.1` based on the source PR milestone `17.1` (`pr_milestone`, exact match)."
  });
  assert.deepEqual(result.failures, []);
});

test("target resolver falls back to the latest release when there is no milestone match", async () => {
  const result = await runTargetResolver({
    milestone: "",
    branches: ["main", "release/9.10", "release/17.1", "release/17.0-preview"]
  });

  assert.equal(result.outputs.target_branch, "release/17.1");
  assert.match(result.outputs.target_rationale, /no usable release milestone/);
  assert.deepEqual(result.failures, []);
});

test("target resolver falls back to the latest release when the milestone branch is unavailable", async () => {
  const result = await runTargetResolver({
    milestone: "17.0",
    branches: ["main", "release/17.1"]
  });

  assert.equal(result.outputs.target_branch, "release/17.1");
  assert.match(result.outputs.target_rationale, /source PR milestone `17\.0` does not exist/);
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
  failMinimization = false,
  draftPrBase = "release/17.1",
  draftPrBody = "## Documentation summary\nUpdated the skills guide for the new integration.\n\n## Trigger\nA new consumer-facing integration changed the setup flow."
} = {}) {
  const createdComments = [];
  const warnings = [];
  const failures = [];
  const github = {
    paginate: async () => comments,
    graphql: async () => {
      if (failMinimization) throw new Error("minimization failed");
    },
    rest: {
      issues: {
        listComments: {},
        createComment: async comment => createdComments.push(comment)
      }
    }
  };
  const core = {
    warning: message => warnings.push(message),
    setFailed: message => failures.push(message)
  };
  const context = { repo: { owner: "microsoft", repo: "aspire-skills" } };
  const fetch = async () => ({
    ok: true,
    json: async () => ({ number: 42, base: { ref: draftPrBase }, body: draftPrBody })
  });
  const process = {
    env: {
      DRAFT_PR_URL: draftPrUrl,
      SOURCE_PR_NUMBER: sourcePrNumber,
      TARGET_BRANCH: "release/17.1",
      TARGET_RATIONALE: "Targeting `release/17.1` based on the source PR milestone `17.1` (`pr_milestone`, exact match).",
      ASPIRE_DEV_TOKEN: "test-token",
      WORKFLOW_RUN_URL: "https://github.com/microsoft/aspire-skills/actions/runs/99"
    }
  };
  const execute = new AsyncFunction(
    "github", "core", "context", "process", "fetch", notificationStep.with.script
  );
  await execute(github, core, context, process, fetch);
  return { createdComments, warnings, failures };
}

test("notification continues when minimizing an older comment fails", async () => {
  const result = await runNotification({
    comments: [{ id: 1, node_id: "comment-node", body: "<!-- pr-docs-check:notify-source-pr --> old" }],
    failMinimization: true
  });

  assert.equal(result.warnings.length, 1);
  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /https:\/\/github\.com\/microsoft\/aspire\.dev\/pull\/42/);
  assert.match(result.createdComments[0].body, /targeting `release\/17\.1`/);
  assert.match(result.createdComments[0].body, /source PR milestone `17\.1`/);
  assert.match(result.createdComments[0].body, /Updated the skills guide/);
  assert.match(result.createdComments[0].body, /Triggered by: A new consumer-facing integration/);
  assert.deepEqual(result.failures, []);
});

test("notification reports a missing docs PR and marks the run failed", async () => {
  const result = await runNotification({ draftPrUrl: "" });

  assert.equal(result.createdComments.length, 1);
  assert.match(result.createdComments[0].body, /draft PR could not be created/);
  assert.match(result.createdComments[0].body, /actions\/runs\/99/);
  assert.deepEqual(result.failures, ["Documentation was needed, but no draft PR was created."]);
});

test("invalid draft PR URLs are rejected before comment mutations", async () => {
  const result = await runNotification({ draftPrUrl: "https://example.com/pull/42" });

  assert.deepEqual(result.createdComments, []);
  assert.deepEqual(result.failures, ["Created PR URL is not a microsoft/aspire.dev pull request."]);
});

test("invalid source PR numbers are rejected before comment mutations", async () => {
  const result = await runNotification({ sourcePrNumber: "0" });

  assert.deepEqual(result.createdComments, []);
  assert.deepEqual(result.failures, ["Invalid source PR number: 0"]);
});

test("notification rejects a docs PR with an unexpected target branch", async () => {
  const result = await runNotification({ draftPrBase: "main" });

  assert.deepEqual(result.createdComments, []);
  assert.deepEqual(result.failures, [
    "Created PR targets main; expected release/17.1."
  ]);
});

test("notification rejects a docs PR missing its summary or trigger", async () => {
  const result = await runNotification({ draftPrBody: "No structured details." });

  assert.deepEqual(result.createdComments, []);
  assert.deepEqual(result.failures, [
    "Created PR is missing its documentation summary or trigger details."
  ]);
});
