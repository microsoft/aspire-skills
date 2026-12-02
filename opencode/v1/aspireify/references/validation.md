# Validation

For whole-graph wiring, confirm startup, readiness of approved resources, and the
shape of the proposed graph. For a one-off edit, wait only for changed resources
and inspect the graph only if needed for diagnosis.

## Flow

1. Start the selected AppHost using the
   [lifecycle routing](https://github.com/microsoft/aspire-skills/blob/main/skills/aspire-orchestration/SKILL.md#vs-code-apphost-lifecycle).
   The CLI command is `aspire start --non-interactive --apphost <path>`; add
   `--isolated` in a git worktree.
2. Wait once for all approved local runnable resources, using their AppHost
   names: `aspire wait pg cache api worker web --apphost <path>`. Use
   `aspire wait --all --apphost <path>` only when deliberately validating the
   whole AppHost and its auto-start resources are all in scope.
3. Check resources, references, and endpoints with `aspire describe --format Json --apphost <path>`.
   Add `--include-hidden` only if a proposed resource is hidden.
4. Stop the instance started solely for validation through the same lifecycle
   routing. When the CLI fallback is allowed, use `aspire stop --non-interactive --apphost <path>`.

Keep external-service resources in the graph inspection, but exclude them from
default validation waits and healthy-state hand-off criteria. Only add external
checks or waits after establishing a meaningful readiness contract and explicit
user agreement under the [external modeling policy](apphost-wiring.md#external-dependency-modeling).
A descriptive-only external resource does not prove reachability or health.

## Why `aspire wait` not curl loops

`aspire wait <name1> <name2>` uses the AppHost's health model and reports each
named resource's result, including successful completion for one-shot resources.
Hand-rolled `curl` loops race with startup and don't see container-internal health.

## Recovery

| Symptom | Action |
|---------|--------|
| Build error in resource | Fix code; re-run `aspire start` |
| File-lock error during edit | Hand off to `aspire-orchestration` → `aspire stop` → retry edit |
| Port conflict on start | Confirm the owner and stop/restart only the authorized AppHost through lifecycle routing |
| Resource missing from `aspire describe` | Re-run `aspire describe --include-hidden`; if still missing, the AppHost edit is wrong |
| Mixed JSON output from `aspire start --format Json` | Strip non-JSON lines before parsing ([#15843](https://github.com/microsoft/aspire/issues/15843)) |
| Container-backed resource fails | Confirm Docker / Podman is running; re-run `aspire doctor` |
| TS or Go AppHost change had no effect | You probably edited `.aspire/modules/`. Edit the configured `apphost.mts` (or legacy `apphost.ts`) or `apphost.go` only |

## Hand-off Criteria

Aspireify deactivates when **all** of these hold:

1. The selected AppHost starts successfully.
2. The single `aspire wait` succeeds for the local runnable resources in scope and any explicitly agreed external readiness checks pass.
3. `aspire describe --format Json` shows the proposed graph (resources, references, endpoints)
4. Any instance started solely for validation is stopped without errors
5. The hand-off lists every remaining `not-assessed` and `deferred` dependency,
   with its unresolved question and next action, or explicitly says "none".
   Confirmation does not approve unassessed dependencies. If any remain, describe
   the approved graph as validated, not the full dependency assessment as complete.

When done, announce:

```
✅ AppHost wired and validated:
   - Resources: pg, cache, api, worker, web
   - References: api → pg + cache; worker → pg; web → api
   - Approved local resources reached the requested state or completed successfully.
   - External resources: report visibility, wiring and any agreed checks separately.
     Do not claim health from dashboard presence.
   - Outstanding dependencies: none, or list not-assessed/deferred items and next actions.

Handing off to aspire-orchestration for day-to-day start/stop/wait.
The approved graph is complete. Dependency assessment is complete only if none remain.
```

## Optional: Pre-Deploy Smoke Check

If the user plans to deploy next, suggest:

```bash
aspire publish --list-steps
aspire deploy --list-steps
```

Then route them to `aspire-deployment` for the actual `aspire deploy` /
`aspire publish` / `aspire destroy` workflow.
