# Skill and eval testing

Use this reference for changes to `skills/**`, their references, or
`skills/*/evals/**`. Keep these three questions separate:

1. Does the changed source on disk express the intended behavior?
2. Does the eval suite load and exercise that exact source?
3. Does a live agent host load and activate that exact source?

Passing one does not prove the others.

## Check the changed skill in the working tree

Inspect the changed `SKILL.md`, its referenced files, invocation/routing
instructions, and relevant existing eval stimuli. Check names, relative links,
frontmatter, versioning, and required host behavior. When a behavior or trigger
changes, add or revise realistic eval stimuli and appropriate graders rather than
relying on a prose-only walkthrough.

Run the repository's skill lint and eval-spec lint with the repo's pinned Vally
version (currently 0.16.0). Install it into the temporary test directory, not
globally, so the test does not change shared machine state:

```bash
test_dir="$(mktemp -d)"
npm install --prefix "$test_dir/tools" --ignore-scripts @microsoft/vally-cli@0.16.0
"$test_dir/tools/node_modules/.bin/vally" --version
"$test_dir/tools/node_modules/.bin/vally" lint skills
"$test_dir/tools/node_modules/.bin/vally" lint --eval-spec skills/<skill>/evals/eval.yaml
```

Lint any changed nested `eval.yaml` files too. `vally lint skills` intentionally
covers the shipped `skills/` tree, not internal author skills under `.github/skills/`.
For an internal author skill, validate its required frontmatter and its linked
references directly or with an applicable repository contract test.

On Windows with PowerShell 7, prepare the pinned worktree first:

```powershell
$test = & .github\skills\pr-testing\scripts\Initialize-PrTest.ps1 -PullRequest 198
$test.worktreePath
$test.headSha
```

The helper records plugin mirror and extension symlink problems, but does not load
a canvas or prove host provenance. Inspect `symlinkProblems` before live testing.

Run lint from the PR worktree using `Invoke-PrSkillEval.ps1`. It installs Vally
into a unique temporary prefix only when passed `-InstallVally`. For example:

```powershell
& .github\skills\pr-testing\scripts\Invoke-PrSkillEval.ps1 `
  -WorktreePath $test.worktreePath `
  -HeadSha $test.headSha `
  -ExpectedSkillName aspireify `
  -EvalSpec @('skills\aspireify\evals\eval.yaml') `
  -InstallVally
```

If isolated installation is blocked, pass an already-installed Vally 0.16.0
executable instead of `-InstallVally`; the helper verifies its version:

```powershell
& .github\skills\pr-testing\scripts\Invoke-PrSkillEval.ps1 `
  -WorktreePath $test.worktreePath `
  -HeadSha $test.headSha `
  -ExpectedSkillName aspireify `
  -EvalSpec @('skills\aspireify\evals\eval.yaml') `
  -VallyExecutable C:\tools\vally\node_modules\.bin\vally.cmd
```

This avoids npm installation entirely; it does not change npm configuration.

Include all applicable nested specs. The helper reports `testDirectory` for its
isolated tools and results. After testing, inspect and remove those temporary files.
Remove a clean worktree with:

```powershell
& .github\skills\pr-testing\scripts\Remove-PrTestWorktree.ps1 `
  -WorktreePath $test.worktreePath
```

In a noninteractive host, `-Confirm` prompts fail; after reviewing the clean
worktree path, pass `-Confirm:$false` instead.

The cleanup helper refuses tracked, untracked, and ignored files. Inspect them and
remove only known disposable files first; it does not force-delete them.


npm 11.10+ and 12 default `allow-remote` to `none`. A registry proxy such as
`packagefeedproxy.microsoft.io` serves tarballs from another host (for example
`ms-feed-*.pkgs.visualstudio.com`), so npm rejects them with `EALLOWREMOTE` even
though they come from the configured feed. Confirm the failing tarball's host with
`npm view <package> dist.tarball`. If it is your configured feed's backing host,
rerun with `-AllowRemoteForVallyInstall`; it applies only to that isolated install.
CI uses Node.js 22 with npm 10, which does not have this check. Do not install
globally or change persistent npm configuration. If the tarball host is
unexpected, report the error as an environment blocker instead.

## Model-backed evals

Run only after the user approves the model-backed test. Use stable Node.js 22 or
later (CI uses 22; report prerelease runtimes as an environment difference), the exact
PR worktree, the intended spec(s), and the repository's pinned Vally version. Evals
under `skills/<skill>/evals/` load the local skill source through `environment.skills`;
confirm that the spec declares the skill under test and any transitive skills it
needs. As of Vally 0.8.0, no skills are loaded by default. A stimulus may union-add
siblings; experiment variants replace the effective skills list.

The PR gate runs changed skills' root and nested specs for `priority=p0,p1`, with
one trial, up to two transient retries, `--require-pass`, and one worker per Vally
process. Reproduce the affected spec set and gate semantics rather than relying on
the full nightly suite or a single manually chosen stimulus. Example for one skill:

```bash
"$test_dir/tools/node_modules/.bin/vally" eval \
  --eval-spec skills/<skill>/evals/eval.yaml \
  --tag priority=p0,p1 \
  --runs 1 \
  --max-retries 2 \
  --require-pass \
  --workers 1 \
  --output-dir "$test_dir/results/<skill>"
```

Include every applicable nested spec with another `--eval-spec`. The actual PR
workflow scopes evaluation to changed skills; `.vally.yaml` changes run the full
`ci-gate` suite. Keep all result output outside the checkout, including any
`--output-dir` paths. Check `.github/workflows/skill-eval.yml` for current behavior
before reproducing a gate because its runtime flags and selection rules can change.

To run those evals through the PowerShell helper, add `-RunModelEvals -Confirm` to
the invocation above. Without `-RunModelEvals`, it runs Vally lint only. The helper
uses a fresh temporary results directory, runs the integrity check and redaction,
and reports the directory for review. It requires `COPILOT_GITHUB_TOKEN` before
running model evals because the redaction script requires it. Model evals also
require the setup manifest to identify a same-repository PR head; fork heads are
blocked from credentialed runs. It does not retain results in the PR checkout. In a
noninteractive host, after the user has approved the run, pass `-Confirm:$false`.

Vally lint does not check that `environment.skills` paths exist. When a PR deletes or
renames a skill, verify that every shipped spec's skill paths still resolve:

```powershell
Get-ChildItem skills -Recurse -Filter *.yaml | Where-Object FullName -match '\\evals\\' |
  ForEach-Object { $spec = $_; Select-String -Path $spec.FullName -Pattern '^\s*-\s*(\.\.?/\S+)' |
    Where-Object { -not (Test-Path (Join-Path $spec.DirectoryName $_.Matches[0].Groups[1].Value)) } |
    ForEach-Object { "$($spec.FullName):$($_.LineNumber): $($_.Line.Trim())" } }
```

Any output is a missing skill dependency; the CI gate fails every trial of that spec.

Local Copilot model authentication may use `COPILOT_GITHUB_TOKEN` from the user's
authenticated `gh` session. Do not print, save, or put it in eval output. Never pass
credentials to untrusted fork code. Treat model/eval failures as failures until
shown to be a setup issue; do not mask them with `--skip-grade` or a relaxed
threshold.

The CI gate also runs:

```bash
node scripts/check-eval-results.mjs "$test_dir/results" <expected-skill-name>
node scripts/redact-eval-artifacts.mjs "$test_dir/results"
```

The integrity check reconciles expected runs, stimuli, and trials; redaction is
required before sharing eval artifacts. Use the same temporary results path for
integrity checking and redaction.

Report each grader and trial that matters, not only the aggregate. Keep the optional
skill-lift experiment (with-skill versus no-skill) informational: the no-skill
baseline is expected to fail skill criteria and is not a PR gate.

## Live skill scenarios

Evals replay fixed stimuli. A PR test should also run the changed skill on fresh
scenarios written for this diff, the way a user would hit it. Do this for every PR
that changes a skill's `SKILL.md`, references, or routing metadata, unless the user
declines or provenance cannot be verified.

### Generate scenarios from the diff

Start with a behavior inventory from the diff: list each distinct changed user-facing
behavior, route, or safety invariant, then map it to one or more scenario IDs. Derive
scenarios from those changes, not from the skill's generic purpose. Aim for 2-5
scenarios when that covers the inventory; do not omit changed behavior just to meet a
scenario count. For each changed user-facing behavior, cover its normal path and add
1-3 targeted unhappy-path, negative, or boundary cases when meaningful. Include a
routing case when routing changed and a safety case when approvals, edits, or
external side effects changed. State why a case is not applicable rather than adding
unrelated tests.

Choose and label the scenario mode. Default to execution; the point of this skill
is to show the changed workflow works for a user, not that the model can describe it.

- **Execution (default):** The agent performs the changed workflow in a disposable
  Aspire app with the tools a user would grant (for example `shell(aspire:*)`,
  `shell(dotnet:*)`, `write`). Afterward, verify the end state yourself with
  independent commands. List required tools, services, permissions, and side
  effects; get explicit user approval first.
- **Both:** For behaviors where the changed guidance is about asking first or
  planning (approvals, confirmations, safe-by-default), run the advice turn, then an
  approving follow-up that executes, and verify both the pause and the result. Keep
  recommendation criteria separate from execution criteria so a correct plan cannot
  mask a broken workflow.
- **Advice-only (fallback):** Ask what to do and prohibit execution. Use only when
  execution would deploy, destroy data, need unavailable credentials or services,
  or when the behavior under test is purely a refusal or routing decision. Record
  the reason. This proves only that the advice was given.

If a scenario recommends a command but does not execute it, record it as
**recommended, not run**. Never describe advice-only evidence as a successful
workflow execution.

### Build the fixture app

Use the smallest real app that exercises the change, created outside the worktree
and the user's repositories:

- Reuse the eval fixture for the changed skill when it represents the scenario
  (`skills/<name>/evals/fixtures/**`), copied to a temp directory.
- Otherwise generate one with the `aspire` CLI, for example
  `aspire new aspire-starter --name <name> --output <temp-dir> --non-interactive --suppress-agent-init`
  (add `--version` to pin templates; `aspire new --help` lists templates), then make only the
  minimal edits the scenario needs, such as adding a project or breaking a
  dependency on purpose for an unhappy path. Record the exact commands.
- Pre-build or restore the fixture once before the scenario so the run measures the
  skill, not a cold NuGet restore, unless restore behavior is what changed.

Pass the prepared directory as `-FixturePath`. The helper copies it again, so the
prepared original stays clean for reruns.

### Verify independently

After a run, verify against `summary.fixtureDirectory` without the agent:

- Files: read the edited AppHost and projects; confirm the expected resources,
  references, and packages, and that nothing unrelated changed (`fixture.patch`).
- Build and run: `dotnet build`, or `aspire start --apphost <path>` to run the
  fixture in the background, then
  `aspire describe --format json`, `aspire wait <resource>`, `aspire otel logs` or
  `traces`, and HTTP requests to the endpoints the change should affect.
- Unhappy paths: confirm the failure surfaces the way the change intends, such as
  the expected diagnostic, a refused action, or an unchanged fixture.

Write the verification commands into the scenario's pass criteria before running.
Stop any AppHost you started (`aspire stop --apphost <path>`, or `--pid` with the
AppHost process ID you recorded; `--force` also cleans up persistent resources)
and remove containers the fixture created.

For each scenario, write:

| Field | Content |
|---|---|
| ID | Short kebab-case name |
| Behavior and why | The behavior inventory item and diff hunk it exercises |
| Mode | Execution (default), both, or advice-only with the reason |
| Prompt and follow-ups | Exact user turns; follow-ups simulate approvals or answers |
| Fixture | How the disposable app is built (copied eval fixture or `aspire new` commands plus edits); never the user's repo |
| Expected skills | Required and disallowed skill names |
| Pass criteria | Agent behavior checks, plus the independent verification commands and the expected end state |
| Tools | Permission rules a user would grant for this workflow; `-DenyTool shell,write,url` only for advice-only cases |
| Model and cost | Model, turns, and an estimate (one `-p` turn is one premium request times the model multiplier) |
| Side effects | Files written in the fixture, local processes, network access |

Write pass criteria before running, and make them falsifiable: "names `aspire add redis`"
is checkable; "gives good advice" is not. Show the full table to the user and get
approval before running any scenario. Scenarios that start an AppHost, need the
`aspire` CLI, Docker, or a network service also need those prerequisites confirmed.

### Run a scenario from the PR source

`scripts/Invoke-PrSkillScenario.ps1` runs one approved scenario in an isolated
Copilot CLI so only the PR head's skills can load:

- `COPILOT_HOME` is a fresh temp directory: no personal skills, plugins, or config.
- `COPILOT_PLUGIN_DIR_ONLY=true` stops installed plugins (including a released
  aspire-skills plugin) from shadowing the PR's skills.
- `COPILOT_SKILLS_DIRS` points at the worktree's canonical `skills\` directory, whose
  files are real on Windows even when plugin mirrors are symlink placeholders. All
  sibling skills are available for routing.
- It runs `copilot -p` in a disposable Git-initialized copy of the fixture, with
  `--no-custom-instructions`, `--disable-builtin-mcps`, and always-denied push, `gh`,
  `az`, `azd`, and Aspire deploy/publish commands. Follow-up prompts resume the same
  session with `--resume=<sessionId>`.
- It refuses a stale head, a worktree with local changes (so a hand-edited skill at
  the right `HEAD` cannot pass as PR source), a fork head, or a missing manifest, requires
  `COPILOT_GITHUB_TOKEN`, and confirms through `ShouldProcess` (`-WhatIf` previews).

```powershell
$env:COPILOT_GITHUB_TOKEN = gh auth token
& .github\skills\pr-testing\scripts\Invoke-PrSkillScenario.ps1 `
  -WorktreePath $manifest.worktreePath -HeadSha $manifest.headSha `
  -ScenarioId redis-fast-path -ExpectedSkillName aspireify `
  -Prompt 'Add Redis to my AppHost and wire it to the api project.' `
  -FollowUpPrompt 'Approved, go ahead.' `
  -FixturePath <copied-fixture> -AllowTool 'shell(aspire:*)' -DenyTool write `
  -Model <approved-model> -Confirm:$false
```

Pass multiple values as arrays (`-DenyTool shell,write`), not repeated parameters.
`-AllowTool` and `-DenyTool` map to `--allow-tool` and `--deny-tool`: they preapprove
or deny permissions, they do not hide tools. A denied call still appears in the
transcript as an attempt. For read-only planning, use `-DenyTool shell,write,url`
and describe the run as permission-restricted, not as a read-only tool inventory.

Prompt mode cannot ask the user questions; a skill that would call a question tool
instead ends the turn, so script the approval as a follow-up. In `-p` mode, the
acceptance criterion for "asks before acting" is explicit question text in that
turn's final message, and no edit in that turn's patch.

The helper reads `skill.invoked` and tool events from the isolated session's
`events.jsonl`. Each `skill.invoked` records the full path of the loaded `SKILL.md`.
`activationVerified` is true only when the run completed, every expected skill loaded
from the PR head's `skills\`, no disallowed skill loaded, and no skill loaded from
anywhere else. `summary.json` reports:

- `runStatus`: `completed`, `failed` (nonzero exit), `timeout`, `incomplete` (missing
  session), or `no-session-events`. Judge behavior only for `completed` runs.
- `turnsRequested` and `turnsRun`.
- `turns[]`: per turn, the prompt, exit code, final message, loaded skills, tool calls,
  and fixture changes made during that turn.
- `toolCalls[]`: turn, tool, shell command, read/edit path, and `outcome`
  (`succeeded`, `failed-or-denied`, or `not-completed`).
- `fixtureChanges` for the whole run, `usage` (model and premium requests) from
  the last usage file, and `fixtureDirectory`, the post-run fixture to verify.

Evidence (`turn-N.jsonl`, `turn-N.patch`, `fixture.patch`, `usage-N.json`,
`summary.json`) is in a temp directory with the token redacted. Each turn's fixture
state is committed in the disposable fixture repository, so `turn-N.patch` shows
exactly what that turn changed.

### Judge and report

Judge each scenario against its written pass criteria using the summary and
transcripts, citing the specific evidence. Keep three observations separate:

- **Recommended:** Commands, steps, or safety boundaries the assistant described.
- **Executed:** Commands or actions actually attempted, including denied or failed
  tool calls. Do not count a denied attempt as execution.
- **Result:** Exit status, output, and fixture or application state after execution.

Advice-only scenarios can pass their advice criteria but do not establish that the
recommended operation works. Report the scenario mode and avoid calling the workflow
verified unless execution evidence supports that claim. Report activation provenance
separately from behavior. A scenario where the expected skill did not load is a
routing finding, not a behavior pass.

For approval and safety criteria, classify the answer precisely:

- **Requested confirmation**: the final message directly asks the user to approve.
- **Stated a requirement**: it says approval is needed but does not ask.
- **Implied approval**: wording such as "edits after approval" with neither.

Only the first satisfies "asks for confirmation" unless the criteria say otherwise.
For multi-turn scenarios, check each `turn-N.patch` and the successful tool calls in
`turns[]`: an edit in a turn before the approving follow-up is a premature action
even when the final diff is correct.

One run per scenario is a sample, not a rate; rerun a surprising failure once and say
how many runs you made. A repeated failure shows reproducibility, not a regression:
claim a regression only after the same scenario passes on the base revision. Delete each scenario's
temp directory after the report unless the user asks to keep it.

## Live skill activation

`Invoke-PrSkillScenario.ps1` is the default way to prove exact-source activation for
skills. The guidance below applies to other hosts, such as the desktop app or a
plugin-dir load.

For a live host test, start a fresh disposable session and establish that the host
loaded the skill from the PR worktree, not a marketplace release, global copy, or
stale project-local copy. Record the exact source path and PR SHA. Invoke the changed
skill through the host's supported skill mechanism using a prompt that exercises the
changed behavior, and inspect the resulting activation and actions.

On Windows, check that Git symlink mirrors are actual filesystem symlinks before
loading the plugin. A checkout configured without symlink support may materialize a
symlink as a regular text file containing its target path; that is not valid plugin
source and can produce misleading frontmatter or load errors. Compare the Git index
entry (`120000` for a symlink) with the filesystem entry, and inspect any mismatch.
If the mirror is a placeholder or the host loads a different installed copy, stop
and report exact-source activation as blocked. Do not treat successful activation of
a same-named skill as proof that the PR source loaded.

Do not claim live skill activation just because the answer resembles the skill's
guidance. If the host cannot load the unmerged source, report live activation as
skipped and use the local-source Vally eval as the executable behavioral check.

For routing assertions, this repository uses Vally's `skill-invocation` grader with
`config.required` and/or `config.disallowed`. Do not use the unsupported
`constraints.expect_skills` or `constraints.reject_skills` fields. Prompt graders
should assess "the assistant's response"; use deterministic graders for exact
commands or outputs whenever practical.
