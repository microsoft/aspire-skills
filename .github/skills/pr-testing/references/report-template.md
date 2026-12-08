# PR testing report template

Fill in every section that applies; write "Not run" with the reason for a skipped
track rather than deleting it. Use plain status words (Pass, Fail, Mixed, Skipped,
Blocked). Keep evidence concrete: commands, exit codes, loaded paths, quoted output.
Redact tokens, credentials, local user paths, and sensitive fixture content before
posting.

```markdown
# PR testing report

## PR information

- **PR:** [#<number>](<url>) <title>
- **Base:** `<base-branch>` (`<base-sha>`)
- **Tested head:** `<full-head-sha>` (unchanged at end: yes/no)
- **Tested:** <date and time with time zone>
- **Host and runtime:** <OS>, Node <version>, Copilot CLI <version>, model <model>

## Changes analyzed

| Area | Files | Test track |
|---|---|---|
| Skills | `skills/<skill>/SKILL.md` | Live scenarios, Vally lint |
| Evals | `skills/<skill>/evals/eval.yaml` | Model-backed evals, path resolution |
| Extensions | `extensions/<name>/...` | Focused tests, live canvas |
| Scripts, tests, catalogs | `...` | Node tests, catalog check |

## Deterministic checks

| Check | Command | Result | Notes |
|---|---|---|---|
| Catalog | `npm run catalog:check` | Pass | |
| Focused tests | `node --test <files>` | Pass (N pass, N skip) | Skip reason |
| Eval skill paths | resolver from skills-and-evals.md | Pass | |
| Vally lint | `Invoke-PrSkillEval.ps1` | Pass | Vally <version> |

## Live skill scenarios

Source: `<worktree>\skills\` at `<full-head-sha>`, isolated `COPILOT_HOME`.

### <scenario-id>: <Pass/Fail/Mixed> (<passes>/<runs>)

- **Why:** <diff hunk or behavior exercised>
- **Prompt and follow-ups:** <turns>
- **Pass criteria:** <falsifiable checks>
- **Loaded skill:** `skills/<skill>/SKILL.md` (activationVerified: true)
- **Observed:** <commands named, tool calls and outcomes, per-turn fixture changes>
- **Verdict reasoning:** <which criteria passed or failed, with evidence>

## Model-backed evals

- **Specs and tags:** <specs>, `priority=p0,p1`
- **Result:** <per stimulus and grader, not only aggregate>
- **Integrity and redaction:** <result>
- If not run: <declined by user, or blocker with exact command and exit code>

## Live canvas

- **Host loaded source:** <path and revision, or why provenance could not be verified>
- **Scenarios and observations:** <actions and screenshots>

## CI

| Check | Status | Checked-out SHA | Notes |
|---|---|---|---|
| Lint skills and eval specs | Pass | `<sha>` (synthetic merge) | |
| ci-gate eval suite | Fail | `<sha>` (synthetic merge) | <failing stimulus and grader> |

## Findings

1. **<Severity>: <title>.** <evidence, file:line, and whether a base run exists>

## Summary

| Track | Result |
|---|---|
| Deterministic | Pass |
| Live skill scenarios | N/M pass |
| Model-backed evals | Skipped (declined) |
| Live canvas | Not applicable |

## Overall result

<Verified / Verified with findings / Not fully verified>, with the skipped or blocked
tracks named.

### Recommendations

- <actionable fix or follow-up>

## Limitations

- <environment differences, skipped tracks, no baseline comparison>
```
