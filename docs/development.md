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

The **CI** workflow (`ci.yml`) runs on PRs into main, dev, or release branches,
on pushes to those branches, and on merge-queue candidates. PRs into other
branches, such as stacked PRs, get no CI run. Editing a PR's title or
description doesn't start a run. Retargeting a PR to main, dev, or a release
branch doesn't itself queue a run either. `Final Results` may already have a
result from an earlier run, or may wait until you push a commit.

The first CI job decides which checks the run needs, then CI calls these
reusable workflows:

- **Tests** runs its three-OS matrix on every CI run.
- **OpenCode catalogs** runs on every CI run.
- **Skill Lint** validates skills and eval specs on pushes, merge-queue
  candidates, and PRs that change `SKILL.md`, a `.yaml` file, `ci.yml`, or the
  lint workflow.
- **Changelog check** runs on PRs into `dev`, `dev` pushes, and merge-queue
  candidates for `dev`.
- **Release branch check** runs on PRs into `main`, `main` pushes, and
  merge-queue candidates for `main`.

The **Detect required checks** job logs a notice for each check it skips.
**Final Results** always runs and fails unless every check the run needed
succeeded. Branch rulesets require only `Final Results`, so gating a new check
means adding it to `ci.yml` and to `Final Results`, not to the ruleset.

The **Changelog check** rejects edits to published or shipped changelog
entries, and new entries under a version that has a release branch once `dev`
has moved past it.

The **Release branch check** fails any PR into main unless its head is a
`release/<version>` branch in this repository. It also requires the branch
name, coordinated versions, and newest changelog heading to agree on a version
newer than main's, finalized notes for that version, and unchanged entries for
published releases.

## Release flow

1. **Prepare.** Run **Prepare release** from `main` with a full `dev` commit
   SHA and the next dev version. It opens a `release/<version>` PR to `main`
   at that commit, using that commit's version, and a `bump-dev/<next>` PR that
   advances `dev`. Until the bump PR merges, keep adding entries under the
   release version. After each merge into `dev`, **Sync changelog** rebuilds the
   bump PR on the latest `dev` and moves entries added after the cut to the next
   version.
2. **Backport fixes.** Comment `/backport to release/<version>` on merged `dev`
   PRs. Resolve any conflicts manually.
3. **Publish.** Finalize the notes on the release branch and merge the release
   PR. The publisher tags the merged commit and creates the GitHub release.
4. **Merge back.** Open a PR from `main` to `dev`, keep dev's version and newer
   work, and merge it with a merge commit.

After the bump merges, the **Changelog check** rejects PRs that add entries
under an older version. Because `dev` requires branches to be up to date, PRs
that passed before the bump rerun the check when they update.

## Automation setup

Install the Aspire repository GitHub App with write access to contents, pull
requests, and workflows. Add its `ASPIRE_BOT_APP_ID` and
`ASPIRE_BOT_PRIVATE_KEY` as Actions secrets.

**Prepare release**, **Sync changelog**, and the backport workflow use the app
token. Prepare release and backport run from `main`, so prepare the first
release manually: cut `release/<version>` from `dev`, open a PR to `main`, and
advance `dev` with `npm run version:dev -- <next-version>`.

Keep **Final Results** as the only required CI check on `main` and `dev`; it
gates the **Changelog check** and **Release branch check**.
On `dev`, also enable **Require branches to be up to date before merging**.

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
