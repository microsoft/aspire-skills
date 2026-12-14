# Development

Use Node.js 22 or later, Git, GitHub CLI, and Bash 4 or later available as `bash`
on `PATH`. Workflow-script tests use recursive globs, which macOS's system Bash
does not support. On macOS, install Bash with `brew install bash` and prepend
`$(brew --prefix bash)/bin` to `PATH`. On Windows, use Git Bash.

Create feature branches from `dev` and target contributor PRs at `dev`.
Before opening a PR, run:

```powershell
npm ci --ignore-scripts
npm test
```

See [CONTRIBUTING.md](../CONTRIBUTING.md) for skill formatting and agent-host checks.
Set `CHROME_BIN` to a Chromium executable when running `npm test` to include the
AppHosts native-browser number-input regression; without it, that check is skipped.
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

The **Tests** workflow runs its three-OS matrix on PRs targeting main, dev, or
release branches, and on pushes to main or dev. Release-branch pushes rely on PR
checks instead of triggering a duplicate matrix.

The **OpenCode catalog check** runs on every PR, including stacked PRs, on
main/dev/release pushes, and on merge-queue candidates.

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

## Issue triage

Issue triage follows the `microsoft/aspire` model:

- Issue forms in `.github/ISSUE_TEMPLATE/` ask for the affected skill or canvas,
  agent host, plugin version, and `aspire doctor` output.
- GitHub Policy Service rules in `.github/policies/` add `untriaged` to new
  issues. When `needs-author-action` sees 14 idle days on an issue or PR, they
  add `no-recent-activity` with a warning, then close it 7 days later. An author
  reply removes `needs-author-action`. These rules become active once the
  repository is onboarded to Microsoft's GitHub Policy Service and the files are
  on `main`.
- The triage pass posts a collapsed triage summary comment, adds
  `triage:bot-seen`, an `area-*` label, and a kind label, removes `untriaged`,
  and adds `triage:needs-human` when a maintainer decision is needed. Backlog
  issues stay unmilestoned; release milestones are applied only for release
  blockers or confirmed release work.
- The internal [issue-triage skill](../.github/skills/issue-triage/SKILL.md)
  gathers evidence, computes deterministic owner scores with
  [score-owners.mjs](../.github/skills/issue-triage/scripts/score-owners.mjs),
  proposes labels, severity, urgency, and an owner, and changes GitHub only for
  the items a maintainer approves. Its
  [label reference](../.github/skills/issue-triage/references/labels.md) is the
  source of truth for the taxonomy and includes the setup commands.
