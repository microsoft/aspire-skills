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
blocked from credentialed runs. It does not retain results in the PR checkout.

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

## Live skill activation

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
