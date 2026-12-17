# Development

Use Node.js 22 or later, Git, GitHub CLI, and Bash 4 or later available as `bash`
on `PATH`. Workflow-script tests use recursive globs, which macOS's system Bash
does not support. On macOS, install Bash with `brew install bash` and prepend
`$(brew --prefix bash)/bin` to `PATH`. On Windows, use Git Bash.

Create feature branches from `dev` and target contributor PRs at `dev`.
Before opening a PR, run:

```powershell
npm ci --ignore-scripts
npm run ci:local
```

`ci:local` runs `npm test` and `npm run catalog:check` on Windows, macOS, and
Linux, failing on any executed check failure. On Windows it also runs CI's
detached Git symlink-placeholder checkout checks; other platforms explicitly
skip that Windows-only check.

When `gh aw` matches the compiler version pinned in the **Tests** workflow,
the command compiles workflows with the same flags and rejects generated-file
drift. Missing GitHub CLI, missing `gh aw`, or a different compiler version
prints an explicit **skipped** notice with the reason. It does not install or
upgrade tools. Extension detection and compiler execution errors fail rather
than being treated as absence.

The compiler runs in a disposable clone of committed `HEAD`, so `--purge`
cannot overwrite local edits. Like `catalog:check`, it checks the committed
tree, not staged, unstaged, or untracked edits; commit intended source and
generated changes before checking parity. The clone sets
`core.autocrlf=false` locally, so a global `core.autocrlf=true` cannot report
false drift; your Git config is not changed. The temporary compiler clone and
Windows placeholder worktree are removed afterward.

This is a local reproduction, not the three-OS CI matrix. It does not install
prerequisites, run model-billed evals, run `vally lint`, or reproduce other
workflows such as release/publication checks. Browser-dependent tests still
require `CHROME_BIN`; their skips remain visible in `npm test` output.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for skill formatting and agent-host checks.
Set `CHROME_BIN` to a Chromium executable when running `npm test` to include the
AppHosts native-browser number-input regression; without it, that check is skipped.
Provider tests that assert post-command refresh state must await initial stream
delivery before executing the command; a later valid stream snapshot can clear
the refresh error.
Dev retains `CHANGELOG.md` and generated `opencode/` catalogs. Regenerate catalogs
with `npm run catalog` after changing shipped skills, references, or assets,
and commit them with the source changes. Run `npm run catalog:check` to check
the committed tree. CI rejects missing, extra, or stale V1 and V2 catalog files.
Add only consumer-facing changes to the current changelog entry; preserve earlier
entries and the coordinated version.

Canvas extensions serve canonical theme and icon assets directly and retain
relative Git symlinks for packagers. Edit the canonical files directly; no
synchronization step is needed.
See [Shared canvas UI](canvas-ui.md) for token ownership, typography, icons,
standalone packages, plugin mirrors, and visual review.

The **CI** workflow (`ci.yml`) runs on PRs into main, dev, or release branches
and on pushes to those branches. PRs into other
branches, such as stacked PRs, get no CI run. Editing a PR's title or
description doesn't start a run. Retargeting a PR to main, dev, or a release
branch doesn't itself queue a run either. `Final Results` may already have a
result from an earlier run, or may wait until you push a commit.

The first CI job decides which checks the run needs, then CI calls these
reusable workflows:

- **Tests** runs its three-OS matrix on every CI run.
- **OpenCode catalogs** checks that the committed `opencode/` catalogs match
  the skills on pushes and on PRs that change `skills/`, `opencode/`,
  `package.json`, the catalog scripts, `ci.yml`, or the catalog workflow.
- **Skill Lint** validates skills and eval specs on pushes and on PRs that
  change `SKILL.md`, a `.yaml` file, `ci.yml`, or the lint workflow.
- **Skill Eval** runs the model-backed `ci-gate` evals on pushes and on
  same-repository, non-Dependabot PRs that change any file under `skills/`,
  `.vally.yaml`, the eval workflow, or the eval grading, results-check, or
  redaction helpers. Each changed skill that has eval specs gets its own job
  and check, such as `Skill Eval / aspire-init`, so "Re-run failed jobs"
  retries only the skills that failed. A change to only the eval workflow or
  its helpers runs a router smoke eval instead.

The **Detect required checks** job logs a notice for each check it skips.
**Final Results** always runs and fails unless every check the run needed
succeeded. Branch rulesets require only `Final Results`, so gating a new check
means adding it to `ci.yml` and to `Final Results`, not to the ruleset.

The **Release branch check** fails any PR into main unless its head is a
`release/<version>` branch in this repository.

## Expected release flow

1. **Cut the release.** Create `release/<version>` at the chosen dev commit.
2. **Advance dev.** Create `bump-dev/<next-version>` from current dev, run
   `npm run version:dev -- <next-version>`, and open a PR to dev. The command
   updates coordinated versions, adds the new changelog heading without changing
   existing entries, and regenerates catalogs.
3. **Prepare the candidate.** Backport needed fixes, finalize the changelog,
   regenerate catalogs with `npm run catalog`, and run `npm test`.
4. **Release to main.** Open the release PR to main. Maintainers approve and
   merge it; the publisher tags the exact merged commit, creates the GitHub
   release from the approved changelog notes, and uploads no generated archives.
5. **Merge back to dev.** Create `backport/pr-<release-pr>-to-dev` from current
   dev and merge main into it. Keep dev's next version and newer work, preserve
   non-version manifest changes and dev's current changelog entry, update earlier
   entries from main's approved changelog, and regenerate catalogs. Open a PR to dev
   and merge it with a merge commit.

## Publication

`.github/workflows/publish.yml` runs when a same-repository `release/*` PR
merges into main. It uses the event's `merge_commit_sha`, reruns the source,
catalog, and version checks, then tags that commit and creates a source-only
GitHub release from the approved changelog notes.

Publishing uses `GITHUB_TOKEN`; no repo bot or stored automation credentials
are needed. Maintainers create PRs and approve merges. Tags and releases are
published in the same run because workflow-token tag pushes do not trigger
another workflow. Reruns must preserve the tag's commit and approved notes.

## Aspire telemetry maintenance

The [update-aspire workflow](../.github/workflows/update-aspire.yml) generates
Aspire's telemetry catalog from the canonical skills and their references. It runs
when a same-repository PR merges into main and creates or updates a draft PR in
`microsoft/aspire`. If the catalog is unchanged, it closes any open proposal.
It comments on the source PR with the proposal link or a no-change result.
Do not edit the generated `update-aspire-telemetry-catalog` branch by hand.

To run it manually, select main and provide a `pr_number`. A merged PR syncs the
current main snapshot; an unmerged PR requires `dry_run` and previews its head in
the Actions summary. Use a manual run with a merged PR after a fork PR merges, a
direct push to main, or a run that fails because main kept moving during the sync.
