# Resource Management

Use this when the task is scoped to one resource or depends on a specific resource becoming healthy.

## Wait For One Resource Before Touching It

```bash
aspire wait <resource>
aspire wait <resource> --status up --timeout 60
```

- Use `aspire wait` before a dependent action when readiness is the blocker.
- Add `--status` and `--timeout` for explicit readiness conditions.
- Treat readiness as resource-scoped — a missing ready signal is not a reason to restart the whole AppHost.
- Use the resource name returned by `aspire describe`; `aspire ps` lists AppHosts, not
  resources, in 13.5.

## Fix Or Operate On One Resource Without Bouncing The Whole App

```bash
aspire resource <resource> start
aspire resource <resource> stop
aspire resource <resource> <command>
```

- Prefer resource-scoped commands when the task doesn't require an AppHost-wide restart.
- If one resource is wedged, use resource-scoped commands such as `stop`, `start`, or `rebuild` when the resource exposes them before escalating to a full AppHost restart.
- Use `aspire resource <resource> <command>` when the AppHost exposes resource-specific dashboard or operational commands.
- Use `aspire resource <resource> --help` to discover available commands. Command
  arguments are named `--<name>` options; use `--` before command arguments that collide
  with Aspire CLI options.
- If the resource's own framework watch/HMR/debug workflow is already handling the change, do not force an Aspire resource command.

## Recover A Project Resource After A File Lock

Keep the AppHost running if only one C# project resource owns the locked
outputs. Use the AppHost's selected filesystem path throughout. For a running
resource that exposes `rebuild`, the command rebuilds and restarts it:

```bash
aspire resource web rebuild --non-interactive --apphost "<filesystem-path>" &&
  aspire wait web --apphost "<filesystem-path>"
```

If you need to build or test separately, use `aspire resource web stop
--non-interactive --apphost "<filesystem-path>"` and confirm the resource is
stopped before building or testing. If it is already stopped, skip the stop.
When the build or test is done and any required build has succeeded, start the
resource explicitly and wait for readiness:

```bash
aspire resource web start --non-interactive --apphost "<filesystem-path>" &&
  aspire wait web --apphost "<filesystem-path>"
```

If you use `rebuild` instead of a separate build while the resource is stopped,
it can succeed and leave the resource `Finished`. Use the same `start` and `wait`
sequence; a successful `rebuild` is not a readiness signal. If a command fails,
report and investigate the failure instead of continuing.

What `rebuild` leaves behind depends on the resource's state when it ran:

| State before `rebuild` | Result after a successful build | Next step |
|------------------------|---------------------------------|-----------|
| Running | Restarts with the new binary | `aspire wait <name>` |
| `Waiting` on dependencies | Stays `Waiting`, then starts with the new binary once its dependencies are ready | `aspire wait <name>`; do not start it manually |
| Stopped (`Finished`/`Exited`) | Stays stopped | `aspire resource <name> start`, then `aspire wait <name>` |
| Any state, build fails | `FailedToStart` | Read the `[build]` lines in `aspire logs <name> --apphost "<filesystem-path>"`, fix the error, and rebuild; do not treat it as a stopped resource that only needs `start` |

If `aspire wait <name>` fails after a rebuild, check the resource state with
`aspire describe --apphost "<filesystem-path>"` before choosing `start` (still
`Finished`) or build diagnosis (`FailedToStart`). Neither case needs an AppHost
restart.

## What Changed Determines the Action

| What Changed | Action | Command |
|--------------|--------|---------|
| AppHost project (Program.cs, .csproj) | Full restart | `aspire stop` → edit → `aspire start` |
| .NET service project (.cs files) | Rebuild a running resource if exposed; explicitly start a stopped one after building | `aspire resource <name> rebuild` or `start`, then `aspire wait <name>`; defer to an active IDE/watch workflow |
| JavaScript/Python/Go files | Usually no Aspire action | File watchers/HMR handle it automatically |
| Configuration (appsettings.json) | Check first | `aspire describe` then decide |
| TypeScript or Go AppHost deps | Restore | `aspire restore` |
