# `aspire init` Workflow

Reference for the `aspire init` flow on existing repositories. Source:
https://aspire.dev/reference/cli/commands/aspire-init/.

## What `aspire init` Does

`aspire init` initializes Aspire support in an existing repo or workspace. It scaffolds a
**minimal AppHost skeleton** plus an `aspire.config.json`, then optionally sets up the
**`aspireify`** agent skill so the AI coding agent can complete the wiring. Aspire 13.6 and
earlier install the skill. Aspire 17.0 and later register the aspire-skills plugin, which
includes it.

It does **not**:

- Wire resources, projects, or integrations into the AppHost
- Modify existing project files
- Change the repo's .NET SDK version (`global.json` is left alone)
- Trust the developer certificate (run `aspire certs trust` separately if needed)

## Command and Options

```bash
aspire init [options]
```

| Option | Purpose |
|--------|---------|
| `--language` | `csharp`, `typescript`, or `go` (Aspire 17.0 or later). Required in `--non-interactive` mode if more than one path is available |
| `--channel` | `stable` (default), `staging`, `daily` |
| `--skill-locations` | Aspire 13.6 and earlier. Comma-separated agent skill locations, `all`, or `none` |
| `--skills` | Comma-separated skills, `all`, or `none` |
| `--agents` | Aspire 17.0 and later. Comma-separated agent clients to configure |
| `--scope` | Aspire 17.0 and later. `project` (default) or `global` |
| `--non-interactive` | **Required for agent execution.** Disables prompts and spinners |
| `--nologo` | Suppress startup banner / telemetry notice |
| `--banner` | Show the animated welcome banner |
| `-l, --log-level` | `Critical`, `Debug`, `Error`, `Information`, `None`, `Trace`, `Warning` |
| `--wait-for-debugger` | Pause until a debugger attaches |
| `-?, -h, --help` | Print help |

`--source` and `--version` are deprecated compatibility options and no longer affect
`aspire init`. Do not generate them in new commands.

## What Gets Dropped

### C# Path (`--language csharp`)

- **`apphost.cs`** — single-file AppHost using `#:sdk Aspire.AppHost.Sdk` and `#:package`
  directives. No `.csproj` is created in the file-based mode.
- The generated AppHost opts into the 13.5 CLI bundle with
  `#:property AspireUseCliBundle=true`.
- **`aspire.config.json`** at repo root.

When a `.sln` or `.slnx` exists, `aspire init` can create a project-based AppHost and add it
to the solution instead of creating a single-file AppHost.

### TypeScript Path (`--language typescript`)

- **`apphost.mts`** at repo root, or under `aspire-apphost/` when the repo already has a
 root `package.json`.
- **`.aspire/modules/`** generated folder (do not edit by hand — regenerate with `aspire add`).
- **`aspire.config.json`** at repo root.

### Go Path (`--language go`, Aspire 17.0 or later)

- **`apphost.go`** and **`go.mod`** in the current directory. The `go.mod` has a `replace` that
  points the generated `apphost/modules/aspire` module at `./.aspire/modules`.
- **`.aspire/modules/`** generated Go SDK (do not edit by hand; regenerate with `aspire add`
  or `aspire restore`). The scaffolded `.gitignore` ignores `.aspire/`.
- **`aspire.config.json`** next to `apphost.go`, with `appHost.language` set to `go`.
- Its `packages` includes `Aspire.Hosting.Go` at the selected SDK version. The empty
  template uses the same scaffold; the starter additionally includes Redis. This relies
  on the stable Go hosting package shipping with 17.0, not a nonexistent stable 13.x package.

`aspire init` has no output option, so it writes into the current directory and stops because
it would overwrite existing files when a `go.mod` is already there. In a repo that already has a
root `go.mod` (for example a Go service), run it from a new subdirectory such as `apphost/`.
The existing `go.mod` stays untouched and `aspire.config.json` lands next to `apphost.go`
instead of at the repo root.

### `aspireify` Skill

- **Aspire 13.6 and earlier:** A Markdown skill file is installed into the AI agent's skill
  directory, the same directory chosen by `aspire agent init` (e.g.,
  `.agents/skills/aspireify/`, `.github/skills/aspireify/`, `.claude/skills/aspireify/`, or
  `.opencode/skill/aspireify/`).
- **Aspire 17.0 and later:** Aspire registers the aspire-skills plugin, which includes
  `aspireify`, in the selected clients' settings, such as `.github/copilot/settings.json` or
  `.claude/settings.json`. OpenCode gets a skill catalog URL in `opencode.json`. The client
  fetches the content, so no local `aspireify/SKILL.md` is expected. Reload or restart the
  client before relying on it.
- The skill instructs the agent to scan the repo, propose a resource graph, edit the
  AppHost, and validate via `aspire start`.
- In 13.6+, the chained agent setup preselects the recommended skills (including
  `aspireify`) and does **not** offer Aspire MCP server configuration. No MCP config after a
  successful init is expected. Configure MCP only when the user explicitly asks, via
  standalone `aspire agent init --mcp` (13.6+).

## `aspire.config.json` Layout

| Field | Values | Meaning |
|-------|--------|---------|
| `appHost.language` | `"csharp"`, `"typescript/nodejs"`, or `"go"` | Which AppHost syntax to use |
| `appHost.path` | Path to AppHost file or directory | Where the AppHost lives |

C# has two sub-modes the agent may encounter:

- **Single-file** — `appHost.path` points at `apphost.cs` (uses `#:sdk` directive).
- **Full project** — `appHost.path` points at a directory containing a `.csproj` plus
  `Program.cs`. In solution-backed repos, full project mode lets the AppHost participate in IDE and solution workflows.

## End-to-End Sequence

1. **Pre-flight** — verify no AppHost already exists. If one does, stop and route to
   `aspireify` or `aspire-orchestration`.
2. **Run init**:
   ```bash
   aspire init --language <csharp|typescript|go> --non-interactive
   ```
3. **Confirm artifacts** — verify `aspire.config.json` (at the repo root, or next to
   `apphost.go` when a Go init ran in a subdirectory), resolve its `appHost.path` relative to
   that file, and confirm the selected `apphost.cs`, AppHost project, TypeScript `apphost.mts`,
   or Go `apphost.go` (next to its `go.mod`) exists there. For TypeScript and Go, also confirm
   the adjacent generated `.aspire/modules/`; do not assume the AppHost is at the repo root.
4. **Confirm `aspireify` skill installed**:
   - On Aspire 13.6 and earlier, the agent's skill directory contains `aspireify/SKILL.md`.
     If missing, run `aspire agent init --non-interactive --skills aspireify` to install it.
     If the user already chose an explicit `--skills` list, append `aspireify` to it. Keep
     any `--skill-locations` selection, and don't add `--mcp`.
   - On Aspire 17.0 and later, confirm `aspireify` appears in the agent's skills after a
     reload. If setup skipped Aspire skills, rerun
     `aspire agent init --non-interactive --skills aspire --agents <client> --scope <project|global>`.
5. **Hand off to `aspireify`** for wiring:
   - Scan repo and discover existing projects, services, containers
   - Ask the user clarifying questions (which services to orchestrate, hardcoded ports,
     whether to map env vars or switch to Aspire service discovery)
   - Wire resources with `WithReference`, `WaitFor`, endpoints, volumes
   - Optionally configure OpenTelemetry
   - For a TypeScript AppHost toolchain problem, detect and preserve the repository's
     existing package-manager convention before recommending a dependency command
   - For a Go AppHost toolchain problem, check that `go version` runs and the toolchain
     satisfies the `go` directive in `go.mod` (the scaffold declares `go 1.26`)
   - Validate with a smoke-test `aspire start`
6. **Validate** — once `aspireify` finishes wiring, run `aspire start` (handled by
   `aspire-orchestration`) and confirm resources reach a healthy state.

## Project-Local Skill Precedence

In Aspire 13.6 and earlier, `aspire init` installs `aspireify` into the project's skill
directory when an agent skill location is detected. When a project-local
`.agents/skills/aspireify/SKILL.md` (or equivalent location) is present, **defer to it and
warn the user**. The project-local copy may carry repo-specific guidance.

The same precedence applies to a legacy `.agents/skills/aspire-init/SKILL.md` from older
`aspire init` runs: warn and defer.

On Aspire 17.0 and later, treat these copies as stale unless the user says they maintain
them. Use the plugin's skills, tell the user the copies are stale, and suggest
`aspire doctor`, which lists each copy and explains how to remove it.

## Failure Modes and Recovery

| Symptom | Cause | Recovery |
|---------|-------|----------|
| `aspire init` reports an AppHost already exists | Repo is already an Aspire app | Stop. Route to `aspireify` or `aspire-orchestration` |
| `aspire init` fails without `--language` in `--non-interactive` | CLI needs the language explicitly when prompts are disabled | Re-run with `--language csharp`, `--language typescript`, or `--language go` (Aspire 17.0 or later) |
| `aspire init --language go` stops because it would overwrite existing files | The directory already has a `go.mod`, for example a Go service at the repo root | Run it from a new subdirectory such as `apphost/`; leave the existing `go.mod` alone |
| Aspire 13.6 or earlier: skeleton dropped but no `aspireify` skill | Agent skill directory not detected, or `aspireify` not selected (13.5 doesn't preselect it) | Run `aspire agent init --non-interactive --skills aspireify` (append to any explicit `--skills` list, keep `--skill-locations`, no `--mcp`), then continue |
| Aspire 17.0+: the agent cannot use `aspireify` | The client has not loaded the plugin, or Aspire `skillSources` settings point elsewhere | [Reload the client](#aspireify-skill) and check Aspire `skillSources`. Don't pass `--skills aspireify` |
| No MCP config after a successful init | Expected in 13.6+ — chained agent setup does not offer MCP | Leave as-is unless the user explicitly asks for MCP; then use `aspire agent init --mcp` (13.6+) |
| `apphost.cs` references a missing `#:package` | Channel mismatch or transient feed issue | Re-run with `--channel stable` (or `daily` for pre-release) |
| `aspire start` after wiring fails immediately | Wiring incomplete or wrong AppHost path | Re-invoke `aspireify`; confirm `aspire.config.json` `appHost.path` is correct |
| Existing TypeScript AppHost uses `apphost.ts` | Legacy entry point and package graph | Hand off to `aspire-orchestration`, which owns approval and `aspire update --migrate --yes --non-interactive`; return to aspireify only for later source authoring |

### Partial TypeScript init with pnpm

`ERR_PNPM_IGNORED_BUILDS` can leave a generated `aspire-apphost/apphost.mts`,
`package.json`, lockfile, and modules even when init exits nonzero. Root
`aspire.config.json` may not have been written yet; its absence does **not** make
the directory safe to initialize again. Inspect the generated AppHost and any
available configuration. Preserve those files and `apphost.run.json`; do not
delete them, fabricate missing metadata, or rerun init.

Check the selected pnpm version and applicable build approvals. For a generated
nested AppHost, follow the shared
[pnpm build-policy recovery](https://github.com/microsoft/aspire-skills/blob/main/skills/aspireify/references/typescript-authoring.md#pnpm-build-policy-recovery).
Ask before approving `esbuild` in that isolated package; leave the root workspace
policy unchanged. This repairs dependencies, not the CLI's install behavior.
If a later Aspire command repeats the error, report the remaining failure rather
than treating its exit code as proof of recovery.

After dependency repair, confirm the `aspireify` skill is installed using step 4
above and hand off the still-unwired AppHost. Keep any selected skill locations
and explicit skill list, and do not enable MCP as part of this recovery.

## Don't Do This

- **Don't run `aspire init` if any AppHost signal already exists** — it duplicates the
  skeleton and confuses subsequent tooling.
- **Don't edit `.aspire/modules/`** in TypeScript and Go AppHosts (the generated Go SDK lives
  there). Use `aspire add` to regenerate APIs; use `aspire restore` if files are missing.
- **Don't pick `--language go` because the repo contains Go services.** The AppHost language is
  the one the user wants to write the AppHost in; a Go service in a C# or TypeScript repo does
  not call for a Go AppHost.
- **Don't install the obsolete Aspire workload** (`dotnet workload install aspire`). Use
  `aspire init`, `aspire new`, or `aspire add` instead.
- **Don't perform the resource wiring inside this skill.** Hand off to `aspireify`. This
  skill's job ends when the skeleton + `aspire.config.json` + `aspireify` skill are in
  place.
