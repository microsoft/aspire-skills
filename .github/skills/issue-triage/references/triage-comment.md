# Triage comment format

Adapted from the collapsed "Aspire triage pass" comment used on `microsoft/aspire`.
Post exactly one per triage pass. On a re-triage, post a new comment rather than
editing an older one, so the history stays visible.

Every claim must cite evidence: issue body lines, comment links, PR links, file paths,
or commands that were run. Write "not specified" or "could not verify" instead of
guessing.

```markdown
<details><summary>🤖 aspire-skills triage pass, <YYYY-MM-DD HH:MM> UTC</summary>

**Area**: <area-* label(s)>
**Kind**: <bug | enhancement | documentation | question>
**Repro**: <confirmed | plausible | none> (<evidence: body lines, transcript excerpt, or a minimal repro you ran>)
**Affected version(s)**: aspire-skills <reported or "not specified">; latest release **<vX.Y.Z>**; Aspire CLI <reported or "not specified">.
**Already addressed?**: <no | yes, by #NNN (merged YYYY-MM-DD) | partially, by #NNN>
**Belongs here?**: <yes | no, Aspire product behavior; suggest transfer to microsoft/aspire>
**Severity**: <S1-S4> (<one-line reason>)

**Milestone**: <Backlog | X.Y.Z | none>
Reason: <why this milestone, or why none>

**Suggested owner(s)**: @<login> (<evidence>), a routing suggestion, not an assignment.

**Confidence**: <high | medium | low>
**Needs human?**: <no | yes, and the specific decision needed>
**Recommended action**: <keep | needs-author-action | close as duplicate of #NNN | close as completed by #NNN | close as not planned | transfer>
</details>
```

## Severity scale

| Severity | Meaning |
|----------|---------|
| S1 | Unsafe or destructive guidance (data loss, secret exposure, running the wrong command against a live environment), the plugin fails to install or load, or a canvas is unusable for everyone. |
| S2 | Wrong guidance or canvas behavior that breaks a common workflow with no reasonable workaround. |
| S3 | Wrong or missing guidance for a less common scenario, or a workaround exists. |
| S4 | Guidance gap, polish, docs, or internal engineering improvement. No broken behavior. |

## Owner suggestion

`.github/CODEOWNERS` lists the same maintainers for every path, so it does not
distinguish owners. Base the suggestion on recent activity instead:

1. Merged PRs in the last 90 days touching the area's paths (see
   [labels.md](labels.md)):
   `git log --since=90.days --format=%an -- <paths> | Sort-Object | Group-Object | Sort-Object Count -Descending`
2. Issues with the same `area-*` label closed in the last 180 days and their assignees.
3. Exclude bots and the reporter.

Report the counts and two or three example PRs or issues. Never assign anyone without
explicit maintainer approval.
