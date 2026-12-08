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
| Skills | `skills/<skill>/SKILL.md` | E2E execution scenarios |
| Evals | `skills/<skill>/evals/eval.yaml` | Model-backed evals, path resolution |
| Extensions | `extensions/<name>/...` | Live canvas against fixture AppHost |
| Scripts, tests, catalogs | `...` | Node tests, catalog check |

## End-to-end scenarios

Source: `<worktree>\skills\` at `<full-head-sha>`, isolated `COPILOT_HOME`.
Fixture app: <how it was built, for example `aspire new` template and edits>.
Prerequisites: Aspire CLI <version>, .NET <version>, container runtime <version>.

### <scenario-id>: <Pass/Fail/Mixed> (<passes>/<runs>)

- **Behavior and why:** <behavior inventory item and diff hunk exercised>
- **Mode:** <execution, both, or advice-only with reason>
- **Prompt and follow-ups:** <turns>
- **Pass criteria:** <falsifiable checks>
- **Loaded skill:** `skills/<skill>/SKILL.md` (activationVerified: true)
- **Recommended:** <commands or steps in the assistant's advice, or not applicable>
- **Executed:** <commands/actions actually attempted, tool outcomes, or not run>
- **Independent verification:** <commands you ran after the agent, and their output>
- **Result:** <end state of the app: files, resources, endpoints, logs>
- **Verdict reasoning:** <which criteria passed or failed, with evidence>

## Live canvas

- **Host loaded source:** <path and revision, or why provenance could not be verified>
- **Fixture AppHost:** <how it was started and stopped>
- **Scenarios and observations:** <actions, screenshots, and matching `aspire describe` output>

## Supporting checks

Only checks the diff made relevant; these do not verify behavior end to end.

| Check | Command | Result | Notes |
|---|---|---|---|
| Focused tests | `node --test <files>` | Pass (N pass, N skip) | Skip reason |
| Eval skill paths | resolver from skills-and-evals.md | Pass | |

## Model-backed evals

- **Specs and tags:** <specs>, `priority=p0,p1`
- **Result:** <per stimulus and grader, not only aggregate>
- **Integrity and redaction:** <result>
- If not run: <declined by user, or blocker with exact command and exit code>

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
| E2E scenarios | N/M pass (N execution, N advice-only) |
| Live canvas | Not applicable |
| Supporting checks | Pass |
| Model-backed evals | Skipped (declined) |

## Overall result

<Verified / Verified with findings / Not fully verified>. Verified requires a passing
execution scenario for every changed user-facing behavior; name any behavior that
has only advice-only, test, or CI evidence.

### Recommendations

- <actionable fix or follow-up>

## Limitations

- <environment differences, skipped tracks, no baseline comparison>
```
