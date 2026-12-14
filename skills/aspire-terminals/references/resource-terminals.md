# Resource terminals and built-in REPLs

## Give the resource's process a PTY

Use this for an existing interactive CLI/TUI, not to open an extra shell inside
a service. Keep the resource's existing command, arguments, dependencies and
environment. For example, given an existing `worker` resource builder:

```csharp
worker.WithTerminal();
```

In Aspire 13.5 and 13.6, narrowly bracket this call with
`#pragma warning disable ASPIRETERMINAL001` and
`#pragma warning restore ASPIRETERMINAL001`. Aspire 17.0 does not require this
suppression for `WithTerminal` or `TerminalOptions`.

This applies to executable, project and container execution paths. The generic
constraint accepts `IResource`, but that does not give arbitrary non-compute
resources a process. Don't add a second `WithTerminal` call: duplicates fail.

In 13.5 and 13.6, `TerminalOptions` has `Columns`, `Rows` and
`ShowTerminalHost`; 17.0 removes `ShowTerminalHost`. Dimensions must be
positive. There is no `Shell`. To select a shell, configure the resource's
executable/entry point using its ordinary API, after resolving the OS and path.
Defaults are 120x30 in `v13.5.0`, 132x50 in 13.6.

In 17.0, the resource's dashboard Terminal view automatically fits when neither
dimension is explicitly set. Setting either dimension, even to its default,
keeps the producer's grid until the viewer requests a resize. A no-op callback
still permits automatic fitting.

TypeScript is deliberately smaller:

```ts
await worker.withTerminal();
```

In Aspire 13.5 and 13.6, only parameterless `withTerminal()` is exported to
TypeScript. The C# `TerminalOptions` callback is not exported, so TypeScript
cannot set rows or columns in those versions. Aspire 17.0 accepts an options
object with an optional `configure` callback:

```ts
await worker.withTerminal({
    configure: async options => {
        options.columns = 132;
        options.rows = 50;
    }
});
```

Pass the callback as the `configure` property, not directly as the argument.
Do not pass `{ columns, rows }` or a shell option. Read the installed generated
declarations; never edit them or add C#-style warning suppressions to TS.

## Replicas and lifecycle

Every replica receives its own terminal and hidden helper process. Calling
`WithReplicas` before or after `WithTerminal` is supported. Select the intended
replica when interacting; don't broadcast input or assume replica zero.

The resource lifecycle owns the producer. Detaching a viewer, disconnecting CLI
automation or disposing a resource-owned automation handle does not stop the
workload. Use resource lifecycle commands to stop/restart it.

PTY execution forces process execution and cannot be combined with the current
IDE-launched debugger execution path. Explain this tradeoff instead of promising
simultaneous debugger launch and terminal hosting.

Hidden terminal helpers are run-mode infrastructure and excluded from publishing.
In 13.6, `ShowTerminalHost = true` makes helpers visible and opts them into
diagnostic telemetry. Use it for investigation, not by default. In 17.0 the
option was removed; use **Show hidden resources** in the dashboard to see them.
With the dashboard enabled, 17.0 terminal hosts export diagnostic logs, metrics
and traces regardless of visibility. Terminal-host telemetry is disabled when
`DistributedApplicationOptions.DisableDashboard` is `true`.

## Dashboard behavior

Dashboard navigation depends on the version and selected experience:

- **Aspire 17.0, redesigned dashboard:** Select one terminal-enabled resource
  or replica and open its **Terminal** tab for the interactive process. Use
  the separate **Console logs** tab for startup and exit messages.
- **Aspire 17.0, legacy dashboard:** Open **Terminals** and select the resource
  or replica. **Console logs** is a separate page; its Settings menu does not
  switch between the two.
- **Aspire 13.6.5 dashboard:** Open **Console logs**, select the resource, and
  use the toolbar's **Settings** menu to choose **Terminal** or **Console
  logs**. On selection, a running terminal resource defaults to Terminal; a
  non-running one defaults to Console logs. Filter or clear refreshes preserve
  the chosen view, and later state changes do not switch it automatically.
- **All layouts:** Switching between Terminal and Console logs views neither
  stops nor restarts the resource.

Interactive resource terminals need a live connection to the AppHost resource
service. They are unavailable in historical read-only runs and standalone
telemetry-only dashboards without that service. Check a dashboard connected to
the live AppHost before deciding terminals are unsupported. Historical console
logs are available only if captured for that run. The per-viewer read-only
setting is separate: it keeps output visible but disables input for that viewer,
not other viewers or automation.

`aspire logs <resource>` reads console logs; it is not an interactive terminal
or a substitute for the terminal screen.

The Terminal view connects to the resource's own process; it does not open a
new shell in an existing container. A separate resource shell needs an
explicitly configured command that launches an available shell inside the
running container. Do not assume a generic shell action exists in the dashboard.
The [container-exec example](https://aspire.dev/dashboard/ephemeral-terminals/#open-a-container-exec-session)
shows the custom command pattern and its runtime, container ID, permissions and
cleanup requirements. A local shell launched by `TerminalService` instead runs
on the AppHost machine unless explicitly configured for container exec.

For a supported database or cache integration, `WithRepl()` adds a **REPL**
resource action instead: open the resource's **Actions** menu and choose
**REPL**. It starts a separate authenticated client in the terminal dock, not a
general shell or the resource's Terminal view. The action is opt-in and
available only when that integration and running resource support it.

Resource and dock terminals support separate browser windows without creating
another workload, shared viewers, reconnect/state replay, scrollback/reflow,
selection/copy/paste, font controls and grid/fit sizing. Primary-viewer ownership
controls resizing; the per-viewer read-only setting is not a global terminal lock.
The renderer supports OSC 8 hyperlinks and Sixel/Kitty graphics, with WebGPU/WebGL2
rendering. These display capabilities do not imply screenshot/video tape outputs.

## Prefer built-in client commands

Aspire 13.6.5 exposes opt-in `WithRepl()` / `withRepl()` for:

| Integration | Client | Package |
|-------------|--------|---------|
| PostgreSQL | `psql` | `Aspire.Hosting.PostgreSQL` |
| Redis | `redis-cli` | `Aspire.Hosting.Redis` |
| Valkey | `valkey-cli` | `Aspire.Hosting.Valkey` |
| MongoDB | `mongosh` | `Aspire.Hosting.MongoDB` |
| MySQL | `mysql` | `Aspire.Hosting.MySql` |
| SQL Server | `sqlcmd` | `Aspire.Hosting.SqlServer` |

For example, opt in on the existing typed PostgreSQL **server** resource:

```csharp
postgres.WithRepl();
```

```ts
await postgres.withRepl();
```

These methods add a run-mode resource command opening an authenticated docked
client. They do not require `WithTerminal` on the database server, nor experimental
warning suppression just for the `WithRepl` call. Verify the particular integration
package supports it; it is not a universal method on every resource.

The built-in helper resolves Docker/Podman and the current container ID at
invocation. The command is disabled until the resource is Running and has an ID.
Prefer it over custom exec with hard-coded container names (which breaks replicas,
restarts and isolated worktrees). `ContainerReplCommand` is internal, not an API
to copy into generated code.

In 13.6.5, the SQL Server REPL probes for the tools 18 `sqlcmd` path and falls
back to `/opt/mssql-tools/bin/sqlcmd`. In 17.0, it invokes
`/opt/mssql-tools18/bin/sqlcmd` directly by default and does not probe the older
path. For a container with the older client, configure
the existing SQL Server resource:

```csharp
sqlServer.WithRepl(options => options.Command = SqlServerReplCommand.Version17);
```

```ts
import { SqlServerReplCommand } from "./.aspire/modules/aspire.mjs";

await sqlServer.withRepl({
    configure: async options => {
        await options.command.set(SqlServerReplCommand.Version17);
    }
});
```

Choose the client installed in the image, or configure its custom path; this option
does not install tools or change the image.

Passwords are forwarded through environment variables rather than argv values.
This is still privileged authenticated access for trusted dashboard users;
the SQL Server client uses `sa`. Quit the client before closing the tab:
terminating the local container-exec process need not stop the remote client.

## Source evidence

- [13.6 resource extensions and TS export](https://github.com/microsoft/aspire/blob/34db30a7d3733229da64a403dfc4e4e4d7a1a43b/src/Aspire.Hosting/TerminalResourceBuilderExtensions.cs)
- [17.0 resource extensions and TS export](https://github.com/microsoft/aspire/blob/v17.0.0/src/Aspire.Hosting/TerminalResourceBuilderExtensions.cs)
- [13.6.5 dashboard Console logs view and access gating](https://github.com/microsoft/aspire/blob/v13.6.5/src/Aspire.Dashboard/Components/Pages/ConsoleLogs.razor.cs)
- [17.0 dashboard terminal design](https://github.com/microsoft/aspire/blob/v17.0.0/docs/specs/with-terminal.md#terminals-page)
- [17.0 redesigned dashboard navigation and access gating](https://github.com/microsoft/aspire/blob/v17.0.0/src/Aspire.Dashboard/Components/Layout/ResourcesLayout.razor.cs)
- [17.0 legacy dashboard terminal page](https://github.com/microsoft/aspire/blob/v17.0.0/src/Aspire.Dashboard/Components/Legacy/Pages/Terminals.razor.cs)
- [17.0 terminal API changes](https://aspire.dev/whats-new/aspire-17/)
- [13.6.5 REPL resource command](https://github.com/microsoft/aspire/blob/v13.6.5/src/Shared/ContainerReplCommand.cs)
- [17.0 SQL Server REPL options](https://github.com/microsoft/aspire/blob/v17.0.0/src/Aspire.Hosting.SqlServer/README.md)
- [REPL feature and integration changes](https://github.com/microsoft/aspire/pull/20231)
- [13.6 REPL backport](https://github.com/microsoft/aspire/pull/20419)

Tagged GitHub sources describe the named versions. Aspire.dev links show current
docs, not a fixed version. Installed packages, especially previews, can differ.
