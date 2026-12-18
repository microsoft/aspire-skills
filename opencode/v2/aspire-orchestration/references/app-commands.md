# App Commands

Use this when the task is about app-level lifecycle, bootstrap, or AppHost-wide maintenance.

## Check The Aspire CLI Version

Examples in this skill use the standalone `aspire` CLI on `PATH`. An outdated CLI can lack
commands such as `aspire start`, `aspire resource`, or `aspire wait`, so check it before
lifecycle commands:

1. **Find the AppHost's Aspire version.** For C# AppHosts, read `Aspire.AppHost.Sdk` in the
   project (`<Sdk Name="Aspire.AppHost.Sdk" Version="..." />`) or the `#:sdk` directive in a
   file-based AppHost. For TypeScript and Go AppHosts, read the Aspire package versions under
   `packages` in `aspire.config.json`.
2. **Check the CLI.** Run `aspire --version`, and confirm the required command and options
   with `aspire <command> --help`.
3. **Act on the result.**

   | Result | Action |
   |--------|--------|
   | CLI is at least the AppHost's Aspire version and supports the command | Continue with `aspire` |
   | CLI is older than the AppHost's Aspire version, or lacks the command | Stop, report both versions, and recommend `aspire update --self`; run it only after approval |
   | The AppHost version cannot be determined, but `--help` confirms the command | Continue with `aspire`, and note that the version was not compared |
   | Neither the version nor command support can be established | Report the missing evidence and ask before running lifecycle commands |

   `aspire update --self` updates binary installs and prints the update command for npm,
   .NET tool, and Nix installs. Do not install a different CLI or switch tools without
   approval.

Do not prefer `dotnet aspire` automatically. If the repository pins `aspire.cli` in a .NET
local tool manifest (`.config/dotnet-tools.json`), you may mention that the user can choose
it instead: run `dotnet tool restore`, then `dotnet aspire <command>` from the directory
that contains `.config/`.

## Start The App Safely In The Background

```bash
aspire start
aspire start --isolated
aspire stop
```

- Use `aspire start` for normal background AppHost execution.
- In git worktrees or when another local instance may already be running, use `aspire start --isolated`.
- To restart after AppHost changes, rerun the same start command.
- Use `aspire stop` when cleanup is explicitly requested, ports/locks need to be released, or you are finished with a started instance that the user did not ask to keep running.
- `aspire stop --force` also permanently deletes persistent resource instances without
  another confirmation, but preserves persistent volumes. Require explicit
  data-destructive intent for one exact AppHost; never combine it with `--all`.
- With Aspire CLI 13.6 or later, `aspire stop --force --volumes` additionally deletes
  every named volume Aspire created for that AppHost, which can include several
  databases. Use it only after the user approves that exact AppHost and data scope. It
  leaves anonymous volumes, bind mounts, and pre-existing named volumes intact. See
  [safety-guardrails.md](safety-guardrails.md#destructive-persistent-resource-cleanup).
- Avoid `aspire run` in agent workflows — it blocks the terminal.

### `aspire run` vs `aspire start`

| Command | Mode | Use Case |
|---------|------|----------|
| `aspire run` | Foreground (interactive) | Human developer at terminal |
| `aspire start` | Background (detached) | **AI agents — always prefer** |
| `aspire run --detach` | Background | Alternative to `aspire start` |

New 13.5 C# AppHosts enable `AspireUseCliBundle=true`, so `dotnet run` can delegate to
`aspire run`. Existing projects remain opt-in. Agents still use `aspire start` because it
supports detached, noninteractive, exact-target, and worktree-isolated execution.

## Create A New Aspire App Or Add Aspire To An Existing App

```bash
aspire new
aspire init
aspire init --language typescript
aspire init --language go     # Aspire 17.0 or later
```

- Use `aspire new` when creating a brand-new Aspire app from scratch.
- Use `aspire init` when adding Aspire to an existing application.
- Go AppHosts require Aspire 17.0 or later and a Go toolchain on `PATH`: the CLI runs the
  AppHost with `go run .` (start it with `aspire start`, never `go run .` directly), and the
  scaffold's `go.mod` declares `go 1.26`. Scaffold one with `aspire init --language go`, or
  with `aspire new` and the `aspire-go-empty` or `aspire-go-starter` template.

## After `aspire init` — Hand Off to `aspireify`

`aspire init` drops a minimal AppHost skeleton + AppHost configuration into the
repo and sets up the **`aspireify`** agent skill alongside it. Aspire 13.6 and earlier install
the skill. Aspire 17.0 and later register the aspire-skills plugin, which includes it.
`aspire init` itself does not wire resources, projects, or integrations. Hand off the wiring
step to:

1. The in-plugin sibling skill: [`../../aspireify/SKILL.md`](https://github.com/microsoft/aspire-skills/blob/main/skills/aspireify/SKILL.md), or
2. The project-local `.agents/skills/aspireify/SKILL.md` if Aspire 13.6 or earlier
   installed it (project-local wins, so defer to it and warn the user). On 17.0 and later,
   treat the copy as stale unless the user says they maintain it. Use the in-plugin skill,
   tell the user the copy is stale, and suggest `aspire doctor`, which lists each copy and
   explains how to remove it.

The aspireify workflow:

1. **Scan** the repository — discover .NET projects, Node.js apps, Python/Go services, docker-compose files
2. **Present findings** — confirm with user which services to include
3. **Wire the AppHost** — add resources using 2-tier API preference:
   - Tier 1: First-party `Aspire.Hosting.*` (e.g., `AddPostgres`, `AddRedis`, `AddViteApp`, `AddNextJsApp`; for a Go application, `AddGoApp` from `Aspire.Hosting.Go` via `aspire add go`: preview from 13.4, stable from 17.0; require approval and an explicit compatible preview version on 13.x)
   - Tier 2: Raw fallbacks (`AddExecutable`, `AddDockerfile`, `AddContainer`)
4. **Configure dependencies** — ServiceDefaults for .NET, OTel for non-.NET
5. **Validate** — `aspire start` until all resources are healthy

### Key Init Rules

- **Never install the obsolete Aspire workload** (`dotnet workload install aspire`)
- **Never change the repo's .NET SDK version** (don't modify root `global.json`)
- **Never change existing project target frameworks** (older TFMs work with newer AppHost)
- **Always use `aspire docs search` before writing AppHost code** — don't guess APIs
- **Never hardcode URLs** — use endpoint references (`WithReference`, `WithEnvironment` with expressions)
- **Never overwrite existing files** — augment and merge
- **Adapt the AppHost to the app**, not the other way around

### Init Config: `aspire.config.json`

Read the selected AppHost's `aspire.config.json` for init context. For a Go AppHost
initialized in a subdirectory, use the adjacent configuration there, not the repository
root, and resolve `appHost.path` relative to that file:

| Field | Values | Meaning |
|-------|--------|---------|
| `appHost.language` | `"typescript/nodejs"`, `"csharp"`, or `"go"` (Aspire 17.0 or later) | AppHost syntax to use |
| `appHost.path` | Path to AppHost file/dir | Where to edit |

C# has two sub-modes:
- **Single-file**: `appHost.path` → `apphost.cs` (uses `#:sdk` directive)
- **Full project**: `appHost.path` → directory with `.csproj` + `Program.cs`

## Find The Right AppHost Or Refresh AppHost-Wide Support

```bash
aspire ps
aspire integration list --format Json
aspire integration search <query> --format Json
aspire add <package>
aspire update --self        # upgrades or reports the package-manager-specific update command
aspire update --yes --non-interactive
aspire update --migrate --yes --non-interactive  # legacy apphost.ts -> apphost.mts
aspire restore
```

- Use `aspire ps` first to discover which AppHost is already running.
- Use `aspire integration list --format Json` and `aspire integration search <query> --format Json` for read-only integration discovery.
- Use `aspire add <package>` to add integrations and regenerate AppHost APIs when you are ready to mutate the AppHost.
- Use **`aspire update --self`** to update binary installs. npm, .NET-tool, and Nix
  installs may print the matching package-manager command instead of modifying managed files.
- Use **`aspire update --yes --non-interactive`** to refresh AppHost package references
  only after approval. Update every Aspire SDK/hosting package together; do not mix 13.4
  and 13.5 package families.
- Use **`aspire update --migrate --yes --non-interactive`** only after approval for both
  parts of the operation: it updates Aspire packages first, then migrates `apphost.ts`,
  config, tsconfig, generated imports, and the entry point to `apphost.mts`.
- Use `aspire restore` after pulls, cleans, or missing generated files.
- Use `--apphost <path>` when the workspace has multiple AppHosts. The CLI's global config validates configured AppHost paths to catch typos early.
- In 13.5, `aspire doctor --format Json` includes a structured `operating-system` check,
  detects VS Code, and runs DCP health checks.
- In 17.0+, it also checks the selected Go AppHost's Go toolchain: missing Go fails,
  Go 1.26+ passes, and older toolchains may fail or warn depending on `GOTOOLCHAIN`.
  A warning about toolchain switching is not proof that restore or execution will work.

## Key Rules

- **Never install the obsolete Aspire workload** (`dotnet workload install aspire`). Use `aspire add`, `aspire init`, or `aspire new` instead.
- **Never edit `.aspire/modules/` directly** in TypeScript or Go AppHosts. Use `aspire add <package>` to regenerate APIs, `aspire restore` if files are missing.
- For unfamiliar C# AppHost APIs, use `aspire docs search` as primary reference. If the `dotnet-inspect` skill is available, use it to inspect local symbols and overloads — but keep docs as the source of truth.
- For custom dashboard or resource commands (`WithCommand`), always run `aspire docs search "custom resource commands"` before implementing.

## Look Up API Reference Before Editing AppHost Code

```bash
aspire docs search <query>
aspire docs get <slug>
aspire docs api search <query> --language csharp
aspire docs api search <query> --language typescript
aspire docs api search <query> --language go     # Aspire 17.0 or later
aspire docs api list <scope>
aspire docs api get <id>
```

- Use `aspire docs search` and `aspire docs get` for workflow guidance and documented patterns.
- Use `aspire docs api search` when you need the C#, TypeScript, or Go API reference entry for a resource builder, extension method, or member.
- Use `aspire docs api list <scope>` to browse children under a language, package, module, type, or symbol.
- Always specify `--language csharp`, `--language typescript`, or `--language go` (Aspire 17.0 or later) to get the correct API surface.
