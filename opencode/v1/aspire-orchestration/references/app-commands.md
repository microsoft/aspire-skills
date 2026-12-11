# App Commands

Use this when the task is about app-level lifecycle, bootstrap, or AppHost-wide maintenance.

## Choose The Aspire CLI

Examples in this skill use bare `aspire`. When the repository pins the CLI as a .NET local
tool, prefer the compatible pinned version, because a global `aspire` on `PATH` may be older and
lack commands such as `aspire start`, `aspire resource`, or `aspire wait`.

1. **Find the manifest.** Search upward from the AppHost directory for
   `.config/dotnet-tools.json` or `dotnet-tools.json`. A manifest with `"isRoot": true`
   stops the search.
2. **Verify it pins the CLI.** Use the manifest only if its `tools` object has an
   `aspire.cli` key (case-insensitive) with a `version` and a `commands` array containing
   `aspire`:

   ```json
   {
     "version": 1,
     "isRoot": true,
     "tools": {
       "aspire.cli": { "version": "<version>", "commands": ["aspire"] }
     }
   }
   ```

   A manifest that lists only other tools does not change CLI selection.
3. **Restore and invoke from the manifest directory.** .NET resolves local tools from the
   current directory upward, so run these commands from the directory that contains
   `.config/` (or `dotnet-tools.json`), not from an unrelated directory:

   ```bash
   dotnet tool restore
   dotnet aspire --version
   ```

   `dotnet tool run aspire <command>` is equivalent. If restore fails, report the error
   instead of silently falling back to a different global CLI.
4. **Check the version and command.** Compare the CLI version with the AppHost's Aspire SDK
   version (for example `Aspire.AppHost.Sdk` in the AppHost project or `#:sdk` directive).
   Select deterministically before lifecycle commands:

   | Available CLI | Selection |
   |---------------|-----------|
   | Pin matches the SDK major | Use `dotnet aspire`; prefer it even if the global CLI also matches |
   | Pin mismatches; global `aspire --version` matches the SDK major | Explain the mismatch and use the matching global `aspire` |
   | Neither matches, or compatibility cannot be established | Stop and report the mismatch or missing version evidence; ask before changing tools |
   | No Aspire pin | Check `aspire --version` against the SDK and use global only when compatible |

   Confirm the selected CLI supports the required command and options with
   `dotnet aspire <command> --help` (or `aspire <command> --help` for global).
   If unsupported, stop and report the missing capability; do not silently switch or
   upgrade tools merely to obtain a command.
5. **Invoke the selected CLI.** For a matching pin that supports the command:

   ```bash
   dotnet aspire start --non-interactive --apphost <filesystem-path>
   ```

   Keep running pinned commands from the directory containing `.config/`, not inside
   `.config/` itself. Resolve AppHost paths relative to this invocation directory or
   use absolute paths. Add `--apphost` only to commands that support AppHost targeting,
   not indiscriminately to version/help or other commands. Preserve the existing
   editor-tool lifecycle routing and git-worktree `--isolated` requirement.

Without a manifest that pins `aspire.cli`, use `aspire` on `PATH`. Never edit the
manifest, run `dotnet tool update`, or install or update a global CLI to resolve a mismatch
without approval.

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
