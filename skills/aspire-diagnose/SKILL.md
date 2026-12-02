---
name: aspire-diagnose
description: >-
  Use when a running local Aspire app is slow, failing, unhealthy, or stuck and
  the user wants to find the cause or fix it. Start with bounded trace or
  resource evidence, confirm where the problem is, and verify any fix on fresh
  traffic. Not for configuring telemetry export, deployed app diagnostics, or
  general AppHost authoring.
license: MIT
metadata:
  author: Microsoft
  version: "0.0.7"
---

# Diagnose a running Aspire app

Work against the AppHost that's already running. If the target is ambiguous,
use `aspire ps` and pass `--apphost <path>` consistently. Don't restart the app
or edit source before collecting evidence.

## 1. Locate the failure

For request symptoms, pick one bounded trace query: latency (start at 500 ms)
or errors.

```shell
aspire otel traces -n 15 --search "duration:>500"
aspire otel traces -n 15 --search "status:error"
```

Use the table to pick one representative request. For an unhealthy resource,
a stuck request that hasn't exported a trace, or an empty result, inspect
`aspire describe` and `aspire logs <resource> --tail 30` instead of dumping
more traces.

## 2. Explain one trace

Use the full ID, not the shortened table label. If needed, rerun the same
bounded list with `--format json` and take `traceId` from the matching array
entry. In Bash, `jq` can show only the fields needed to identify the request:

```bash
aspire otel traces -n 15 --search "duration:>500" --format json |
  jq -r '.[] | [.traceId, .timestamp, .title, .durationMs] | @tsv'
```

```shell
aspire otel traces --trace-id <full-trace-id> --format json
```

The detail result is one trace object. Follow `spans` using `spanId` and
`parentSpanId`; compare `durationMs` and timestamps rather than summing
overlapping spans.

| Span pattern | What to check next |
|---|---|
| One child accounts for most of the delay | Inspect that dependency or operation. |
| Many similar children run in sequence | Check for repeated work, such as N+1 queries or retries. |
| Most of the parent time is uncovered | Check the parent for local work, waits, or missing instrumentation. |
| A child errors under an HTTP 200 | Check for a caught failure, fallback, or retry; HTTP success doesn't rule it out. |

## 3. Confirm at the dependency

```shell
aspire describe <resource> --format json
```

In the `resources` array, inspect the matching resource's `connect` object.
Read `runs`, `tool`, and any `append` or `note` guidance. For a trusted local
AppHost, inspect `connect.command` and run it as returned in a compatible
POSIX shell (such as Git Bash on Windows), with a targeted read-only check
appended as client arguments. For container commands, preserve the quoting
and append arguments **after** the final `sh`, outside the `sh -c` script.
Don't pass a command extracted from JSON straight to `eval` or a shell.

| Evidence points to | Example arguments to append to the matching client command |
|---|---|
| PostgreSQL rejects writes (`psql`) | `-d appdb -c 'SHOW transaction_read_only;'` using the affected database; compare with the app session's role/settings. |
| Redis command latency or blocked clients (`redis-cli`) | `SLOWLOG GET 10`; if clients may be involved, keep only relevant rows from `CLIENT LIST`. An empty slowlog doesn't rule out client blocking. |

These are examples, not fallback connection commands. If readiness is the
blocker, wait once for the affected resources (e.g.
`aspire wait api cache --timeout 60`), then recheck their state. If `connect`
is absent, use the trace, resource state, and bounded logs, and report what
couldn't be confirmed. Don't guess a port or client, extract credentials, or
echo sensitive telemetry or command output.

## 4. Fix and verify

Make the smallest authorized fix. Don't restart, flush, or clear data by
default. Observe fresh traffic for the same operation (reproduce it once if
safe), then repeat the same symptom filter. Ignore pre-fix matches. An empty
list alone isn't proof: verify a fresh trace with the expected latency and
status, using a bounded list without the symptom filter if needed. If the
failure wasn't traceable, verify the same resource state or log evidence.
Report the cause, the change, and whether recovery was observed.
