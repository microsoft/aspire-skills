---
name: aspire-diagnose
description: >-
  **WORKFLOW SKILL** - Find the root cause when a running local Aspire app is
  slow, failing, unhealthy, or stuck, then verify the fix.
  USE FOR: slow, failing, or hung requests, errors under an HTTP 200, or
  unhealthy resources in a running local app; a bounded `aspire otel traces`
  sample; read-only PostgreSQL or Redis checks inside the resource's container.
  DO NOT USE FOR: plain log/trace/metric retrieval, telemetry export or OTLP
  setup, dashboards, or deployed apps (aspire-monitoring), start/stop/wait
  (aspire-orchestration), deployment (aspire-deployment), or AppHost code and
  wiring (aspireify).
  INVOKES: Aspire CLI, `docker exec` or `podman exec`.
license: MIT
metadata:
  author: Microsoft
  version: "0.0.7"
---

# Diagnose a running Aspire app

Use the running AppHost. If the target is ambiguous, identify it with
`aspire ps` and pass `--apphost <path>` to the inspection commands.

## 1. Locate the failure

Pick one bounded trace query for the symptom:

```shell
aspire otel traces -n 15 --search "duration:>500"
aspire otel traces -n 15 --search "status:error"
```

Use the table to pick one representative request. For an unhealthy resource
or a stuck request with no completed trace, go straight to `aspire describe`
and `aspire logs <resource> --tail 30`. Use the same fallback if the trace
sample is empty; missing telemetry does not rule out a failure.

## 2. Explain one trace

If the table shows a shortened ID, rerun the same bounded query with
`--format json` and read the matching entry's full `traceId`.

```shell
aspire otel traces --trace-id <full-trace-id> --format json
```

Follow `spanId` and `parentSpanId` in `spans`. Compare `durationMs` and timing
without summing overlapping spans.

| Span pattern | What to check next |
|---|---|
| One child accounts for most of the delay | Inspect that dependency or operation. |
| Many similar children run in sequence | Check for repeated work, such as N+1 queries or retries. |
| Much of the parent time isn't covered by children | Check for local work, waits, or missing instrumentation. |
| A child errors under an HTTP 200 | Check for a caught failure, fallback, or retry; HTTP success doesn't rule it out. |

## 3. Confirm at the dependency

Run `aspire describe <resource> --format json` for the implicated container
resource and read `properties["container.id"]` from the matching `resources`
entry. If PostgreSQL is a logical database resource, describe its server.
Use that ID as `CONTAINER` below. Use `podman exec` instead of `docker exec`
when Aspire uses Podman. The examples assume standard Aspire integration
settings and keep credentials inside the container. If the check can't run,
report what the available evidence establishes and what remains unconfirmed.

**PostgreSQL:** Set `DB` to the affected database name:

```bash
docker exec "$CONTAINER" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -w -h 127.0.0.1 -U "$POSTGRES_USER" "$@"' sh \
  -d "$DB" -c 'SHOW transaction_read_only;'
```

For rejected writes, compare this session's read-only setting against the
app's role and transaction settings. For slow SQL, use the same client to
sample active sessions and wait events in `pg_stat_activity`.

**Redis:** Start with a five-second plaintext `PING` on loopback port 6379:

```bash
docker exec "$CONTAINER" sh -c '
  if [ -n "$REDIS_PASSWORD" ]; then export REDISCLI_AUTH="$REDIS_PASSWORD"; fi
  exec timeout 5 redis-cli -e -h 127.0.0.1 "$@"
' sh -p 6379 PING
```

If the probe fails quickly (6379 may be TLS-only), try 6380. A timeout (exit
124) leaves Redis unconfirmed; don't try another port on that evidence. If
the image lacks `timeout`, enforce the deadline on the container exec
command from the host instead.

Keep the port that returned `PONG` and replace `PING` with `SLOWLOG GET 10`
and `CLIENT LIST`. An empty slowlog does not rule out client blocking; inspect
the relevant client rows. Don't copy sensitive command arguments into the report.

## 4. Fix and verify

Make the smallest authorized change that removes the confirmed cause. Don't
restart, flush, or clear data by default. Observe the same operation on fresh
traffic (reproduce it once if safe) and repeat the same trace filter or
resource check. Ignore pre-fix matches. An empty symptom filter doesn't prove
recovery, because it also hides the fixed request. Find that request without
the filter, for example `aspire otel traces <resource> -n 15 --format json`,
and confirm a post-fix trace for the same operation succeeded within the
expected latency, or that the resource is healthy.
Report what caused the symptom and whether the fix was verified.
