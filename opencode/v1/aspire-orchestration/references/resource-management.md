# Resource Management

Use this when the task is scoped to one resource, or depends on one resource, several
resources or the whole app becoming ready.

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

## Wait For Several Resources Or The Whole App

Aspire CLI 17.1 and later (dev channel builds today):

```bash
aspire wait api cache
aspire wait --all
aspire wait --all --status up --timeout 300
aspire wait --all --format Json
```

- Name only the resources the task needs. Use `--all` when the task needs the whole app
  ready, such as before end-to-end tests or when asked whether the app is up.
- `--all` waits for every resource the AppHost starts. It skips hidden resources,
  resources without a lifetime (state `Active`), and explicit-start resources that are
  not starting or running. Add `--include-hidden` to wait for hidden resources too; it
  is valid only with `--all`. To include an explicit-start resource, start it with
  `aspire resource <resource> start`, then wait for it by name.
- Resource names and `--all` can't be combined.
- `--status` and `--timeout` apply to every resource. The defaults are `healthy` and 120
  seconds; with `--all`, discovering the resources spends part of the same timeout. A
  resource that exits with code 0 counts as done.
- A non-zero exit code means at least one resource failed, timed out or stopped without
  an exit code. The result table, or `--format Json`, lists each resource's outcome,
  state, exit code and URLs, so no follow-up `aspire describe` is needed.

### Older Aspire CLIs

Aspire CLI 17.0 and earlier accept exactly one resource name and have no `--all`,
`--include-hidden` or `--format` on `aspire wait`. If `aspire wait --help` doesn't list
`--all`, get the resource names from `aspire describe` and run `aspire wait <resource>`
once for each resource the task needs. For whole-app readiness, skip resources that
`aspire describe` shows as `NotStarted`: they wait for an explicit start.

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

## What Changed Determines the Action

| What Changed | Action | Command |
|--------------|--------|---------|
| AppHost project (Program.cs, .csproj) | Full restart | `aspire stop` → edit → `aspire start` |
| .NET service project (.cs files) | Rebuild/refresh resource if exposed | `aspire resource <name> rebuild` or the resource's IDE/watch workflow |
| JavaScript/Python/Go files | Usually no Aspire action | File watchers/HMR handle it automatically |
| Configuration (appsettings.json) | Check first | `aspire describe` then decide |
| TypeScript or Go AppHost deps | Restore | `aspire restore` |
