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

The goal is end-to-end proof: use the PR's exact head to do what a user would do
with the changed skill or canvas, against a real disposable Aspire app, and check
the outcome independently. Unit tests, catalog checks, Vally lint, and CI are
supporting context, not the deliverable. A green unit test, a passing eval replay,
a correct-sounding plan, or a canvas that opened from an installed release does not
prove the PR works for a user.

Spend most of the effort on E2E scenarios. Run only the deterministic checks that
the diff makes relevant, and skip broad suites unless helper code, scripts, or
shared infrastructure changed.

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

Read the diff and relevant repository instructions. Pick the E2E track for each
changed area first, then add only the supporting checks that area needs.

| Change area | Primary E2E track | Supporting checks |
|---|---|---|
| `skills/**`, references, skill metadata | Execute the changed workflow with the PR's skill in a disposable Aspire app (`aspire` CLI, AppHost, containers as needed) and verify the resulting app state independently | Routing check; focused evals only if `evals/**` changed |
| `extensions/**`, shared canvas UI, extension manifests | Load the PR's extension in a real host, point it at a running disposable AppHost, and exercise the changed UI path | Focused tests for the changed provider or renderer; mirror check if manifests changed |
| `skills/*/evals/**`, `.vally.yaml`, graders, fixtures | Run the changed skill against the eval's fixture as an execution scenario, so the stimulus is tested beyond the grader | Vally lint, eval path resolver, relevant model-backed evals |
| Scripts, tests, manifests, catalogs, docs | Exercise the script or generated artifact the way its consumer does | Affected Node test file; `npm run catalog:check` if catalogs changed |
| `.github/workflows/**` or evaluation automation | Inspect triggers, permissions, fork behavior, and failure handling; read the PR's own check run | Affected local checks |

Treat deterministic checks as fast guards, not proof. Run the affected test file
when one exists; run the full `npm test` only when helpers, scripts, or shared test
infrastructure changed (`npm ci --ignore-scripts` first if dependencies are absent).
On Windows without file-symlink privileges, the bootstrap execution test can fail
with `EPERM`; report that cause instead of a pass. Browser tests skip when
`CHROME_BIN` is unset; report the skip. If local npm or Vally installs are blocked
by the environment, note it and move on; do not let it displace the E2E work.
See [live canvas testing](references/live-canvases.md) and
[skill and eval testing](references/skills-and-evals.md) for how to run each track.

### E2E prerequisites

Check these before proposing scenarios, because they decide what can actually run:

```powershell
aspire --version; dotnet --version; docker info --format '{{.ServerVersion}}'; copilot --version
```

If a prerequisite is missing, say which scenarios it blocks and ask whether the user
can provide it. Fall back to advice-only scenarios only for the behaviors that
cannot be executed, and label them clearly as not executed.

Do not add a changelog entry for internal testing, CI, or test-only changes. For an
actual consumer-facing change, follow the current changelog entry's existing rules.

## 3. Generate E2E scenarios and get approval

Turn each changed user-facing behavior into a scenario that a user would actually
run, from the diff, not from the skill's generic purpose. Default every scenario to
**execution** mode: the agent with the PR's skill performs the workflow in a
disposable Aspire app, and you then verify the outcome yourself with independent
commands (for example `aspire describe`, `aspire otel`, an HTTP request to the
endpoint, or reading the edited files), never by trusting the agent's own summary.
Cover the happy path plus the diff-specific unhappy or boundary paths that the
change is meant to handle. Use advice-only mode only when executing would be
destructive, needs unavailable credentials or services, or deploys; state why.

Each scenario needs exact prompts and follow-ups, the fixture app and how it is
created, required and disallowed skills, allowed tools, falsifiable pass criteria
for both the agent's behavior and the independently verified end state, model, cost
estimate, and side effects. Follow [live skill scenarios](references/skills-and-evals.md#live-skill-scenarios).
Passing CI evals do not replace this step; evals replay fixed stimuli, are graded by
a model, and usually stop at the advice.

Read-only inspection, source analysis, and deterministic local tests do not need
approval. Before running a scenario, starting an AppHost, interacting with a live
canvas, invoking a user-visible command, or spending model requests, show the user
the scenario table and ask whether to proceed. Include the target host, source
revision, prerequisites, expected side effects (containers started, ports used,
files written), and approximate cost or duration. Keep everything in disposable
local fixtures. Never deploy, publish, alter shared services, submit forms, or
exercise destructive operations without explicit user authorization.

If the user declines or a prerequisite or source provenance cannot be verified,
report those scenarios as skipped or blocked, not passed, and continue with what
can run.

## 4. Execute

1. Reconfirm `HEAD` is the recorded PR SHA.
2. Create or copy the fixture app outside the worktree. Prefer the smallest app
   that exercises the change: an existing eval fixture, or one generated with
   `aspire new` from a pinned template. Record how it was created.
3. Run each approved E2E scenario with `scripts/Invoke-PrSkillScenario.ps1`, confirm
   `activationVerified`, then run your independent verification commands against
   `summary.fixtureDirectory` (and any AppHost it started) before judging.
4. For changed extensions, load the PR's extension into the native Copilot host
   with `scripts/Enable-PrCanvasExtension.ps1`, restart the session, verify it with
   `scripts/Test-PrCanvasExtension.ps1` and `extensions_manage inspect`, then run
   the canvas E2E from [live canvas testing](references/live-canvases.md) against a
   running fixture AppHost. Run `scripts/Restore-PrCanvasExtension.ps1` afterwards.
   The installed release's canvas is never evidence for the PR.
5. Run the supporting checks selected in step 2, and read the PR's CI results for
   anything you did not run locally.
6. Stop every AppHost and container the scenarios started.

For eval changes, `scripts/Invoke-PrSkillEval.ps1` runs pinned Vally lint and,
with `-RunModelEvals` and `ShouldProcess` confirmation, the PR-gate model evals.

Separate a product failure from an environment/setup failure. Capture the exact
command, exit code, relevant output, and environment blocker. Do not repair or retry
around a failure in a way that changes what a user would actually experience.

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
  loaded `SKILL.md` path, and the evidence behind the verdict. Lead with the E2E
  results. Classify each scenario as execution, advice-only, or both; for execution
  scenarios give the independent verification commands and the observed end state.
  Report commands recommended separately from commands actually run and their
  outcomes; advice-only results do not verify that the workflow works.
- Each command or live action with a clear pass, fail, skipped, or blocked status.
- Evidence paths or artifact links and the observed behavior, not just "green".
- Which source revision and host/runtime loaded for any claimed live test.
- CI status separately from local results; list material checks not inspected.
- Environment failures and residual limitations.

Do not claim the PR is verified unless every changed user-facing behavior has a
passing execution scenario. If only advice-only, deterministic, or CI evidence
exists for a behavior, say that behavior is not verified end to end.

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
