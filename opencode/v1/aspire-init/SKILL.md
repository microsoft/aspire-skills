---
name: aspire-init
description: >-
  **WORKFLOW SKILL** - Scaffold an Aspire AppHost or set up Aspire coding-agent guidance.
  USE FOR: `aspire new` and starter templates, adding Aspire to a repo without an
  AppHost (`aspire init`), setting up or refreshing Aspire skills (`aspire agent init`),
  or explicitly opting in to Aspire MCP.
  DO NOT USE FOR: wiring an AppHost (aspireify), start/stop/wait (aspire-orchestration),
  deploy/publish (aspire-deployment), logs/traces (aspire-monitoring), or generic
  coding-agent or CI setup.
  INVOKES: Aspire CLI, then aspireify for wiring a new skeleton.
license: MIT
metadata:
  author: Microsoft
  version: "0.0.7"
---

# Aspire Init

> This skill owns template choice, the skeleton drop, and Aspire-specific agent setup.
> Once the skeleton is in place, hand off to
> [`aspireify`](https://github.com/microsoft/aspire-skills/blob/main/skills/aspireify/SKILL.md) for the actual resource wiring.

## Prerequisites

| Requirement | Install |
|-------------|---------|
| .NET 10.0 SDK | https://dotnet.microsoft.com/download |
| Node.js `^20.19.0`, `^22.13.0`, or `>=24` (TypeScript AppHost) | https://nodejs.org |
| Go 1.26 or later (Go AppHost, Aspire 17.0 or later) | https://go.dev/dl/ |
| Aspire CLI (curl installer) | `curl -sSL https://aspire.dev/install.sh \| bash` |
| Aspire CLI (npm) | `npm install -g @microsoft/aspire-cli` |
| Aspire CLI (NativeAOT global tool) | `dotnet tool install -g Aspire.Cli` (.NET 10 required) |
| Diagnose missing prerequisites | `aspire doctor` |

> Aspire also supports Nix, Homebrew, WinGet, mise, and the curl/PowerShell installers.
> Use the installation method already owned by the user's environment.

## Detection

For agent guidance on an existing AppHost, use [Agent setup](#agent-setup), not
`aspire init`. Before running `aspire init` to scaffold an AppHost, confirm ALL of the following:

| Signal | How to Detect | Meaning |
|--------|---------------|---------|
| No C# AppHost | No `.csproj` containing `Aspire.AppHost.Sdk` | OK to init |
| No file-based AppHost | No `apphost.cs` with `#:package Aspire.Hosting.AppHost` or legacy `#:sdk Aspire.AppHost.Sdk` | OK to init |
| No TypeScript AppHost | No current `apphost.mts` or legacy `apphost.ts` in the repo | OK to init |
| No Go AppHost | No `apphost.go` in the repo (a Go service with only `main.go` and `go.mod` is not an AppHost) | OK to init |
| No Aspire config | No `aspire.config.json` in repo root | OK to init |
| User intent | Explicit "add Aspire", "scaffold Aspire", "aspire init" | OK to init |

If **any** AppHost signal is already present, **do not run `aspire init`**. Route to
[`aspireify`](https://github.com/microsoft/aspire-skills/blob/main/skills/aspireify/SKILL.md) (re-wire) or
[`aspire-orchestration`](https://github.com/microsoft/aspire-skills/blob/main/skills/aspire-orchestration/SKILL.md) (lifecycle).

## Agent setup

For Aspire-specific guidance, use `aspire agent init`, not generic CI or agent setup
files. Check `aspire --version` first:

- **Aspire 13.6 and earlier:** setup installs local copies of the Aspire agent skills.
- **Aspire 17.0 and later:** setup registers skill sources in agent settings instead.
  Missing local skill files are expected; [reload the client](references/init-workflow.md#aspireify-skill)
  to load the plugin.
  See [Project-Local Skill Override](#project-local-skill-override) for older copies.

Use `aspire agent init --non-interactive` for agent execution. In 13.6 and later,
`aspire new` and `aspire init` do not offer MCP configuration; standalone agent
setup leaves it off by default. Do not add `--mcp` for normal setup or missing-skill
recovery. If the user explicitly asks for MCP, use `aspire agent init --mcp
--non-interactive` on 13.6 or later, keeping the existing setup flags and scope.
On 13.5, have the user select MCP in interactive `aspire agent init` instead.

## Decision: `aspire new` vs `aspire init`

| Situation | Command | Why |
|-----------|---------|-----|
| Empty directory or brand-new project | `aspire new <template>` | Generates a full starter solution |
| Existing repo with services to model | `aspire init` | Drops minimal skeleton + `aspire.config.json` next to existing code |
| User wants a sample to learn from | `aspire new aspire-starter` | Includes ApiService + Web + ServiceDefaults |
| User wants the smallest possible scaffold | `aspire new aspire-empty` (C#), `aspire new aspire-ts-empty` (TS), or `aspire new aspire-go-empty` (Go, Aspire 17.0 or later) | No resources pre-wired |
| User wants Python services | `aspire new aspire-py-starter` (TypeScript AppHost drives Python) | **Not** `dotnet new` — that template was removed in 13.3 |
| User wants a Go AppHost with a Go API | `aspire new aspire-go-starter` (Aspire 17.0 or later) | Go AppHost + Redis + a Go `api` service; needs the Go toolchain |

See [references/templates.md](references/templates.md) for the complete template list and
options.

## Workflow A — `aspire new <template>` (new project)

For brand-new projects in an empty or non-existent directory:

1. Confirm prerequisites with `aspire doctor` if the CLI install is uncertain.
2. Pick a template from [references/templates.md](references/templates.md).
3. Run the template, append `--non-interactive` for agent flows:
   ```bash
   aspire new aspire-starter --name MyApp --output ./MyApp --non-interactive
   ```
4. The new directory is fully wired by the template — **no aspireify handoff needed**.
5. Route to [`aspire-orchestration`](https://github.com/microsoft/aspire-skills/blob/main/skills/aspire-orchestration/SKILL.md) for first run
   (`aspire start`).

## Workflow B — `aspire init` (existing repo)

For repositories that already contain services (Express API, .NET API, Python service, etc.)
and need an AppHost added alongside them:

1. Verify the [Detection](#detection) table — confirm **no** AppHost is present.
2. Choose the language explicitly. Before C# init, check whether the applicable
   `Directory.Packages.props` enables `ManagePackageVersionsCentrally`. If it
   does, flag the `NU1008` risk from inline versions and follow the
   [CPM steps](references/init-workflow.md#central-package-management) instead of
   the default C# command below.

   ```bash
   aspire init --language csharp --non-interactive
   # or
   aspire init --language typescript --non-interactive
   # or (Aspire 17.0 or later)
   aspire init --language go --non-interactive
   ```
3. `aspire init` drops:
   - The AppHost skeleton (`apphost.cs` or a C# project, **or** `apphost.mts` with the
     generated `.aspire/modules/` folder, **or** `apphost.go` with a `go.mod` and the generated
     `.aspire/modules/` Go SDK)
   - AppHost configuration describing language + AppHost path
   - The **`aspireify`** agent skill. Aspire 13.6 and earlier install it into the project's
     skill directory (same one `aspire agent init` uses). Aspire 17.0 and later register the
     aspire-skills plugin, which includes it. See
     [init-workflow.md](references/init-workflow.md#aspireify-skill). In 13.6+, the chained
     agent setup preselects the recommended skills, including `aspireify`, and does **not**
     offer Aspire MCP server configuration. If MCP config is missing after a successful
     init, that is expected and isn't a defect. MCP is a separate opt-in; see
     [Agent setup](#agent-setup).
4. **Hand off to `aspireify`** — `aspire init` does **not** wire resources, projects, or
   integrations on its own.
5. After `aspireify` finishes wiring, validate via `aspire start`
   ([`aspire-orchestration`](https://github.com/microsoft/aspire-skills/blob/main/skills/aspire-orchestration/SKILL.md)).

In 13.5, a TypeScript init inside a repo that already has a root `package.json` creates a
nested `aspire-apphost/` package and points the root `aspire.config.json` at
`aspire-apphost/apphost.mts`. A solution-backed C# repo can receive a project-based AppHost;
new C# AppHosts enable `AspireUseCliBundle=true` by default. Preserve these generated choices.

A Go init (Aspire 17.0 or later) writes `apphost.go` and `go.mod` into the current directory
and stops because it would overwrite existing files when a `go.mod` is already there; there
is no output option. In a repo with a root `go.mod`, run it from a new subdirectory such as
`apphost/`. `aspire.config.json` then sits next to `apphost.go`, not at the repo root.
Choose `--language` for the language the user wants to write the AppHost in, not the language
of the services it orchestrates: a Go service in a C# or TypeScript repo does not call for a
Go AppHost. `aspireify` wires that service, preferring `AddGoApp` (`Aspire.Hosting.Go`):
preview from 13.4, stable from 17.0. A 13.x project needs approval to add a compatible
preview package; do not silently change its package family or channel.

See [references/init-workflow.md](references/init-workflow.md) for the full sequence
including what `aspire.config.json` contains and what to do if `aspire init` fails partway.

## Handoff Rules

| After `aspire init` / `aspire new` finishes... | Route To |
|------------------------------------------------|----------|
| Skeleton dropped, resources need wiring | → `aspireify` skill (in-plugin or project-local) |
| Skeleton dropped, validate it starts | → `aspire-orchestration` (run `aspire start`) |
| New project from template, ready to run | → `aspire-orchestration` |
| User asks to deploy after init | → `aspire-deployment` |
| User asks for logs/traces after init | → `aspire-monitoring` |
| Existing AppHost detected — do NOT run init | → `aspireify` (re-wire) or `aspire-orchestration` (lifecycle) |

## Project-Local Skill Override

If `.agents/skills/aspire-init/SKILL.md` or a project-local `aspireify` skill exists, check
`aspire --version`.

- **Aspire 13.6 and earlier:** A project-local `aspire-init` skill is a legacy install from
  an older `aspire init` run. **Warn the user and defer to it**. The legacy project-local
  skill may carry repo-specific guidance that should not be overridden by this in-plugin
  skill. The project-local `aspireify` skill, installed by `aspire init`, takes precedence
  over the in-plugin `aspireify` for the same reason. Defer to that copy and warn.
- **Aspire 17.0 and later:** Aspire registers this plugin instead, so treat copies as
  stale unless the user says they maintain them. Use the plugin's skills, tell the user the
  copies are stale, and suggest `aspire doctor`, which lists each copy and explains how to
  remove it.

## Error Handling

| Symptom | Cause | Action |
|---------|-------|--------|
| `aspire init` reports AppHost already exists | Repo already has an AppHost | Stop. Route to `aspireify` (re-wire) or `aspire-orchestration` (lifecycle) |
| `aspire init` fails in non-interactive mode without `--language` | Multiple language paths available | Re-run with `--language csharp`, `--language typescript`, or `--language go` (Aspire 17.0 or later) |
| `aspire init --language go` stops because it would overwrite existing files | The directory already has a `go.mod`, for example a Go service at the repo root | Run it from a new subdirectory such as `apphost/`; leave the existing `go.mod` alone |
| `aspire new` rejects `--output` path | Path exists and is non-empty | Use a different `--output` or empty the directory |
| `aspire` command not found | CLI not installed | `dotnet tool install -g Aspire.Cli` (.NET 10) or `curl -sSL https://aspire.dev/install.sh \| bash` |
| `aspire doctor` reports missing .NET 10 | SDK missing | Install .NET 10 SDK before retrying |
| Aspire 13.6 or earlier: `aspire init` succeeded but no `aspireify` skill installed | Agent skill directory not detected, or `aspireify` not selected (13.5 doesn't preselect it) | Run `aspire agent init --non-interactive --skills aspireify` (append `aspireify` to any explicit `--skills` list, keep any `--skill-locations`, and don't add `--mcp`), then continue wiring |
| Aspire 17.0+: the agent cannot use `aspireify` | The client has not loaded the plugin, or Aspire `skillSources` settings point elsewhere | [Reload the client](references/init-workflow.md#aspireify-skill) and check Aspire `skillSources`. Don't pass `--skills aspireify` |
| `aspire init` succeeded but no MCP config was written | Expected in 13.6+ — chained agent setup does not offer MCP | Don't repair it. Configure MCP only when the user explicitly asks for it (`aspire agent init --mcp` on 13.6+) |
| Skeleton dropped but resources not wired | Expected — `aspire init` does not wire | Hand off to `aspireify` |
| Existing TypeScript AppHost still uses `apphost.ts` | Legacy entry point and package graph | Hand off to `aspire-orchestration`, which owns approval and `aspire update --migrate --yes --non-interactive`; return to aspireify only for later source authoring |

## References

- [templates.md](references/templates.md) — `aspire new` templates and options
- [init-workflow.md](references/init-workflow.md) — `aspire init` flow, `aspire.config.json`
  layout, and `aspireify` handoff
- [aspire-13-5-breaking-changes.md](https://github.com/microsoft/aspire-skills/blob/main/skills/aspire-orchestration/references/aspire-13-5-breaking-changes.md) —
  13.5 migrations, CLI-bundle behavior, and fixes for affected releases
