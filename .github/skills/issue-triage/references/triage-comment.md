# Triage comment format

Adapted from the collapsed "Aspire triage pass" comment used on `microsoft/aspire`
(for example `microsoft/aspire#23110` and `#23093`). Post exactly one per triage pass.
On a re-triage, post a new comment rather than editing an older one, so the history
stays visible.

Every claim must cite evidence: issue body line numbers (`body lines X-Y`), comment
links, PR links, file paths, or verified repository release metadata. Write
"not specified" or "could not verify" instead of guessing.

```markdown
<details><summary>🤖 aspire-skills triage pass, <YYYY-MM-DD HH:MM> UTC</summary>

**Area**: <area-* label(s)>
**Kind**: <bug | enhancement | documentation | question>
**Repro**: <confirmed | partial | plausible | none>, <evidence citing body lines X-Y, transcript excerpt, or minimal repro>
**Affected version(s)**: aspire-skills <reported or "not specified">; last working <reported or "not applicable">; Aspire CLI <reported or "not specified">; latest published release: **<vX.Y.Z>**, verified from repository release metadata.
**Already addressed?**: <no | open PR #NNN (draft/ready, base <branch>) | yes, by #NNN (merged YYYY-MM-DD) | partially, by #NNN>
**Belongs here?**: <yes | no, Aspire product behavior; suggest transfer to microsoft/aspire>
**Severity**: <S1-S4>, <one-line reason>

**Urgency**: <🔴 release blocker, recommend milestone **X.Y.Z** | 🟡 next release, recommend milestone **X.Y.Z** | ⚪ backlog, no milestone>
Reason: <why this urgency; note that no milestone was applied unless confirmed>

**Suggested owner(s)**: @<login>, score **<N.NNN>**, a <area>-area routing suggestion, not an assignment.
Evidence:
- Across <P> substantive merged <area>-area PRs in the last 90 days and <I> completed <area>-area issues in the last 180 days, @<login> authored <p> PR(s) and was assigned <i> completed issue(s). Latest qualifying merge: <YYYY-MM-DD>; latest qualifying closure: <YYYY-MM-DD>. Examples: [#NNN](...), [#MMM](...).
- [.github/CODEOWNERS](https://github.com/microsoft/aspire-skills/blob/main/.github/CODEOWNERS) <lists @<login> for `<path>` (+1) | uses a repo-wide wildcard rule, so CODEOWNERS contributed 0 to area differentiation>.
- Score = 3 * <prWeight> PR weight + 2 * <issueWeight> completed-issue weight + <0|1> CODEOWNERS match, calculated before rounding. Each event's weight decreases linearly from 1 to 0 over its 90- or 180-day window. Bots and the reporter were excluded.

**Confidence**: <high | medium | low>
**Needs human?**: <no | yes, <specific decision needed>. No milestone was applied.>
**Recommended action**: <keep | needs-author-action | close as duplicate of #NNN | close as completed by #NNN | close as not planned | transfer>
</details>
```

## Severity scale

| Severity | Meaning |
|----------|---------|
| S1 | Unsafe or destructive guidance (data loss, secret exposure, running the wrong command against a live environment), the plugin fails to install or load, or a canvas is unusable for everyone. |
| S2 | Wrong guidance, CI/eval gate breakage, or canvas behavior that breaks a common workflow with no reasonable workaround. |
| S3 | Wrong or missing guidance for a less common scenario, or a workaround exists. |
| S4 | Guidance gap, polish, docs, or internal engineering improvement. No broken behavior. |

## Urgency levels

| Urgency | Milestone action | When |
|---------|------------------|------|
| `🔴 release blocker, recommend milestone **X.Y.Z**` | Recommend release milestone (apply only when confirmed or clearly release-blocking) | S1/S2 bug or active CI/release gate failure |
| `🟡 next release, recommend milestone **X.Y.Z**` | Recommend release milestone; leave unset until maintainer confirms | Active ready PR targeting `dev` for the next release |
| `⚪ backlog, no milestone` | Leave milestone unset (`null`) | Everything else |

## Owner suggestion

Compute owner suggestions deterministically with
[scripts/score-owners.mjs](../scripts/score-owners.mjs) so names and counts are never
guessed:

```powershell
# All areas at once (JSON for local bots or batch triage):
node .github/skills/issue-triage/scripts/score-owners.mjs --format json

# Single area formatted for a triage comment, excluding the issue reporter:
node .github/skills/issue-triage/scripts/score-owners.mjs `
  --area area-canvas --reporter <author-login> --format markdown
```

The script implements the `microsoft/aspire` linear-decay formula:

- **Merged PRs (last 90 days, multiplier 3):** Substantive merged PRs touching the
  area's paths (excluding release, `bump-dev`, and `backport` PRs, plugin mirrors,
  generated `opencode/` catalogs, and `CHANGELOG.md`). Each PR's weight decreases
  linearly from 1 to 0 over 90 days.
- **Completed issues (last 180 days, multiplier 2):** Closed issues with the matching
  `area-*` label (excluding `NOT_PLANNED` and `DUPLICATE`) credited to each assignee.
  Each closure's weight decreases linearly from 1 to 0 over 180 days.
- **CODEOWNERS (+1):** Awarded only for path-specific rules matching the area. Repo-wide
  wildcard entries (`*`) do not differentiate areas and contribute `0`.
- **Exclusions:** Bots and the issue reporter are excluded. Never assign anyone without
  explicit maintainer approval.
