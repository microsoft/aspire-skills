---
name: pr-testing
description: >-
  Test pull requests targeting microsoft/aspire-skills against the exact PR head.
  Use when asked to test a PR, verify changed Aspire skills or evals, dogfood a
  canvas extension, or validate this repository's catalogs, manifests, tests, or
  GitHub Actions. Covers source-backed live canvas and skill checks as well as
  deterministic and model-backed evals. This is a testing workflow, not a PR
  review; use pr-review when the user asks for findings or merge-readiness review.
license: MIT
metadata:
  author: Microsoft
  version: "0.0.1"
  internal: true
  audience: repo-authors
---

# PR testing for aspire-skills

Test the behavior changed by the PR, using the exact current head commit. Distinguish
automated checks, live host tests, and untested claims: a green unit test or a canvas
that opened from an installed release does not prove the PR's live behavior.

This author skill belongs under `.github/skills/`, outside the published plugin and
its lint/eval discovery. Do not copy it into `skills/` or the published plugin mirror.

## 1. Identify and pin the PR

Resolve the PR from its URL or number. If the user says "this PR", inspect the current
branch's PR. If none is linked or discoverable, ask for the PR URL. Use `gh` for GitHub
metadata and capture the repository, title, base, head branch, full head SHA, changed
files, description, and current checks:

```powershell
gh pr view <number> --repo microsoft/aspire-skills --json number,title,url,baseRefName,headRefName,headRefOid,body,isDraft
gh pr diff <number> --repo microsoft/aspire-skills --name-only
gh pr checks <number> --repo microsoft/aspire-skills
```

Contributors normally target `dev`; a release PR may target `main`. Do not assume a
base branch or treat CI status as proof that the changed behavior works.

Test the exact head, not a stale local copy. If the current isolated checkout is not
already at the PR head, create a disposable worktree from the PR ref or head SHA.
Never switch or overwrite the user's current branch or dirty files. Confirm the
worktree `HEAD` equals the captured full PR head SHA before running tests. If the PR
head changes during testing, stop, refresh the evidence, and rerun affected checks.
Do not test a fork's code with secrets or privileged credentials.

On Windows, the bundled `scripts/Initialize-PrTest.ps1` can fetch the PR head into a
detached worktree under the system temp directory and report Node.js and plugin
symlink preflight results. It does not repair symlinks or prove that a live host
loaded the worktree source; follow the source-provenance checks in the references.
After testing, `scripts/Remove-PrTestWorktree.ps1` removes only that recorded,
clean worktree. It refuses to delete a checkout with changes, including ignored
files such as installed dependencies; inspect and remove those explicitly first.

## 2. Scope the test plan

Read the diff and relevant repository instructions. Select only tracks touched by the
change; a mixed PR can need more than one.

| Change area | Test track |
|---|---|
| `skills/**`, references, skill metadata | Skill source, routing, focused evals, and diff-derived live scenarios run from the PR source |
| `extensions/**`, shared canvas UI, extension manifests | Focused `npm test` coverage, plugin mirror checks, and source-backed live canvas when available |
| `skills/*/evals/**`, `.vally.yaml`, eval graders or fixtures | Vally lint, relevant model-backed evals, and result-integrity checks |
| Scripts, tests, manifests, catalogs, docs | Relevant Node tests, `npm run catalog:check`, and docs/contract checks as appropriate |
| `.github/workflows/**` or evaluation automation | Inspect triggers, permissions, fork behavior, changed-file selection, failure handling, and artifacts; run the affected local checks and inspect applicable PR checks |

Use the affected test file(s) when a focused test exists. The repository's broader
deterministic check is `npm test`; run `npm ci --ignore-scripts` first only when
dependencies are absent. `npm run catalog:check` verifies generated OpenCode catalogs.
On Windows without file-symlink privileges, the bootstrap execution test can fail
with `EPERM`; report the local failure and its cause, not a local pass. Browser
tests that need Chromium can be skipped if `CHROME_BIN` is unset; report the skip.
Canvas source tests exercise provider, renderer, model, UI, and mirror contracts, but
do not start or deploy a real Aspire application. Consult [live canvas testing](references/live-canvases.md)
and [skill and eval testing](references/skills-and-evals.md) for those separate tracks.

Do not add a changelog entry for internal testing, CI, or test-only changes. For an
actual consumer-facing change, follow the current changelog entry's existing rules.

## 3. Generate scenarios and get approval

When the PR changes a skill, generate concrete live scenarios from the diff before
running anything billed: each with exact prompts and follow-ups, fixture, required
and disallowed skills, falsifiable pass criteria, allowed tools, model, cost
estimate, and side effects. Follow [live skill scenarios](references/skills-and-evals.md#live-skill-scenarios).
Passing CI evals do not replace this step; evals replay fixed stimuli and can miss
what the diff changed.

Read-only inspection, source analysis, deterministic local tests, and static checks
do not need scenario approval. Before running a live skill scenario, starting an
AppHost, interacting with a live canvas, invoking a user-visible command, or spending
model-evaluation requests, show the user the proposed scenarios and ask whether to
proceed. Include the target host,
source revision, expected side effects, approximate model cost or duration when
known, and any scenario choices. Keep live testing to disposable local fixtures.
Never deploy, publish, alter shared services, submit forms, or exercise destructive
operations without explicit user authorization.

If the user declines or the required host, credentials, or exact source loading cannot
be verified, continue with independent safe checks and report the live track as
skipped or blocked, not passed.

## 4. Execute the selected tracks

Run the smallest useful tests first, then expand only when results or the change scope
requires it:

1. Reconfirm `HEAD` is the recorded PR SHA.
2. Run focused automated tests and static/format/schema checks relevant to changed
   files. For repository-wide regression confidence, run `npm test`.
3. For changed skills or evals, follow the Vally and source-provenance guidance in
   [skill and eval testing](references/skills-and-evals.md). Run each approved live
   scenario with `scripts/Invoke-PrSkillScenario.ps1`, confirm `activationVerified`,
   and judge the result against the scenario's written pass criteria.
4. For changed extensions, run source-backed tests and, only when the running host
   loads the exact PR source, follow [live canvas testing](references/live-canvases.md).
5. Inspect applicable CI checks and state which were not run or could not be verified.

For Vally checks, `scripts/Invoke-PrSkillEval.ps1` can run the pinned lint checks
and optionally the PR-gate model evals. Model evals require the explicit
`-RunModelEvals` switch and a `ShouldProcess` confirmation; use `-WhatIf` to preview.

Separate a product failure from an environment/setup failure. Capture the exact
command, exit code, relevant output, and environment blocker. Do not repair or retry
around a failure in a way that changes what a user would actually test.

## 5. Record evidence and report

Keep temporary projects, logs, screenshots, and eval output in a temporary test
directory, not in the PR source tree. Redact model transcripts or artifacts before
sharing; never include tokens, credentials, private user data, or sensitive fixture
content. Preserve useful artifacts until the report is complete, then clean only the
specific temporary paths created for this run. Ask before retaining them.

Write the report to `pr-<number>-testing-report.md` in the temporary test directory,
following [the report template](references/report-template.md). The report must cover:

- PR URL, base, tested full head SHA, and test time.
- The full SHA each inspected CI run checked out. If it is a synthetic merge commit,
  label it separately from the PR head SHA; it is not an exact-head local test.
- For a failed eval, whether the grader expectation is consistent with the fixture
  (for example, a capability-blocked case graded as an approval request), and
  whether a baseline run exists before calling it a regression.
- Changed areas and the scenarios actually run, each with its pass criteria, verdict,
  loaded `SKILL.md` path, and the evidence behind the verdict.
- Each command or live action with a clear pass, fail, skipped, or blocked status.
- Evidence paths or artifact links and the observed behavior, not just "green".
- Which source revision and host/runtime loaded for any claimed live test.
- CI status separately from local results; list material checks not inspected.
- Environment failures and residual limitations.

Do not claim the whole PR is verified if a relevant track was skipped.

## 6. Offer to post the report

After the report file is written, ask the user whether to post it as a comment on the
PR. Default the question to yes, but post only after explicit confirmation, and never
post a review or approval. Before posting, reread the file for tokens, credentials,
local user paths, private data, and sensitive fixture content, and replace any with
placeholders. If the user confirms:

```powershell
gh pr comment <number> --repo microsoft/aspire-skills --body-file <report-path>
```

If the user declines, or no PR was resolved, do not post. In the final response, give
a short summary, the report path, and the comment status: posted (with the comment
URL), declined, skipped, or failed (with the error).
