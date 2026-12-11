---
name: aspire-diagnose
description: >-
  Find the root cause when a running local Aspire app is slow, failing,
  unhealthy, or stuck. Use bounded telemetry and dependency checks, then
  verify any fix. Not for telemetry setup, deployment, or AppHost authoring.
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
Use the ID as `CONTAINER` in the POSIX-shell examples below. They use `docker`;
when Podman is Aspire's container runtime, run `podman exec` with the same
arguments. These checks use
the standard Aspire integration settings and keep credentials inside the
container. If the resource or client is unavailable, report what the trace,
resource state, or logs establish and what remains unconfirmed.

**PostgreSQL:** Set `DB` to the affected database name:

```bash
docker exec "$CONTAINER" sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -w -h 127.0.0.1 -U "$POSTGRES_USER" "$@"' sh \
  -d "$DB" -c 'SHOW transaction_read_only;'
```

For rejected writes, compare this session's read-only setting against the
app's role and transaction settings. For slow SQL, use the same client to
sample active sessions and wait events in `pg_stat_activity`.

**Redis:** Probe plaintext on loopback, first on 6379. `-t` bounds only the
connection, so `timeout 5` bounds the whole probe:

```bash
docker exec "$CONTAINER" sh -c '
  if [ -n "$REDIS_PASSWORD" ]; then export REDISCLI_AUTH="$REDIS_PASSWORD"; fi
  exec timeout 5 redis-cli -e -t 2 -h 127.0.0.1 "$@"
' sh -p 6379 PING
```

If it fails without `PONG` before the timeout (TLS may own 6379), repeat on
6380. Exit code 124 means Redis accepted the connection but didn't reply:
report it as unresponsive and unconfirmed instead of trying another port. If
the image has no `timeout` (exit 127), bound the `docker exec` from the host.

Keep the port that returned `PONG` and replace `PING` with `SLOWLOG GET 10`
and `CLIENT LIST`. An empty slowlog does not rule out client blocking; inspect
the relevant client rows. Don't copy sensitive command arguments into the report.

## 4. Fix and verify

Make the smallest authorized change that removes the confirmed cause. Don't
restart, flush, or clear data by default. Observe the same operation on fresh
traffic (reproduce it once if safe) and repeat the same trace filter or
resource check. Ignore pre-fix matches. An empty symptom filter doesn't prove
recovery; look for a fresh successful request or healthy resource evidence.
Report what caused the symptom and whether the fix was verified.
