# Validation

End-to-end validation after editing the AppHost. Goal: confirm the wired graph
starts cleanly, every local runnable resource reaches a healthy state, and `aspire describe`
returns the expected shape. After a clean validation, `aspireify` self-deactivates
and hands off to `aspire-orchestration`.

## Flow

```bash
# 1. Start the AppHost in the background, JSON output for parsing
aspire start --non-interactive --format Json

# 2. Inspect the full graph and wait for each local runnable resource
aspire describe --format Json --include-hidden
aspire wait <resource-name>                   # repeat per local runnable resource

# 3. Stop cleanly
aspire stop
```

Keep external-service resources in the graph inspection, but exclude them from
default validation waits and healthy-state hand-off criteria. Only add external
checks or waits after establishing a meaningful readiness contract and explicit
user agreement under the [external modeling policy](apphost-wiring.md#external-dependency-modeling).
A descriptive-only external resource does not prove reachability or health.

## Why `--non-interactive`

Agents must always pass `--non-interactive` to `aspire start` (and other
commands) to suppress prompts and spinners. Without it the command can hang
waiting for input.

## Why `--format Json`

Structured output for parsing. Note: `aspire start` can interleave human-readable
lines with JSON in some scenarios ([#15843](https://github.com/microsoft/aspire/issues/15843)).
Strip non-JSON lines before parsing.

## Why `--include-hidden`

`aspire ps` lists AppHosts in 13.5; it no longer lists resources. `aspire describe`
filters hidden resources (proxies, helper containers, migration jobs) by default. During
validation use `aspire describe --include-hidden` so you do not miss graph resources.

## Why `aspire wait` not curl loops

`aspire wait <name>` blocks until the resource reports healthy via the AppHost's
own health model. Hand-rolled `curl` loops race with startup and don't see
container-internal health.

## Recovery

| Symptom | Action |
|---------|--------|
| Build error in resource | Fix code; re-run `aspire start` |
| File-lock error during edit | Hand off to `aspire-orchestration` → `aspire stop` → retry edit |
| Port conflict on start | `aspire stop` (clears prior instance) → `aspire start` |
| Resource missing from `aspire describe` | Re-run `aspire describe --include-hidden`; if still missing, the AppHost edit is wrong |
| Mixed JSON output from `aspire start` | Strip non-JSON lines before parsing |
| Container-backed resource fails | Confirm Docker / Podman is running; re-run `aspire doctor` |
| TS or Go AppHost change had no effect | You probably edited `.aspire/modules/`. Edit the configured `apphost.mts` (or legacy `apphost.ts`) or `apphost.go` only |

## Hand-off Criteria

Aspireify deactivates when **all** of these hold:

1. `aspire start --non-interactive` exits 0 (or stays healthy in background mode)
2. `aspire wait` returns success for **every** declared, non-hidden local runnable resource, plus any explicitly agreed external readiness checks
3. `aspire describe --format Json` shows the proposed graph (resources, references, endpoints)
4. `aspire stop` cleans up without errors
5. The hand-off lists every remaining `not-assessed` and `deferred` dependency,
   with its unresolved question and next action, or explicitly says "none".
   Confirmation does not approve unassessed dependencies. If any remain, describe
   the approved graph as validated, not the full dependency assessment as complete.

When done, announce:

```
✅ AppHost wired and validated:
   - Resources: pg, cache, api, worker, web
   - References: api → pg + cache; worker → pg; web → api
   - All local runnable resources reached healthy state.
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
