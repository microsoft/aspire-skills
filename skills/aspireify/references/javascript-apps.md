# JavaScript and TypeScript app patterns

Use this reference when wiring JavaScript/TypeScript services into the AppHost or configuring TypeScript AppHost dependencies (Step 5 and Step 6).

## Choosing the right JavaScript resource type

The `Aspire.Hosting.JavaScript` package provides three resource types. Pick the right one:

| Signal | Use | Example |
|--------|-----|---------|
| Vite app (has `vite.config.*`) | `AddViteApp(name, dir)` | Frontend SPA, Vite + React/Vue/Svelte |
| App runs via package.json script only | `AddJavaScriptApp(name, dir, { runScriptName })` | CRA app, Next.js, monorepo root scripts |
| App has a specific Node entry file (`.js`/`.ts`) and uses a dev script like `ts-node-dev` | `AddNodeApp(name, dir, "entry.js")` + `.WithRunScript("start:dev")` | Express/Fastify API, Socket.IO server |

**Key distinctions:**
- `AddNodeApp` is for apps that run a **specific file** with Node (e.g., an Express server at `src/index.ts`). Use `.WithRunScript("start:dev")` to override the dev-time command (e.g., `ts-node-dev`).
- `AddJavaScriptApp` runs a **package.json script** — simpler, good when the script handles everything.
- `AddViteApp` is `AddJavaScriptApp` with Vite-specific defaults (auto-HTTPS config augmentation, `dev` as default script).

## JavaScript dev scripts

Use `.WithRunScript()` to control which package.json script runs during development:

```typescript
// Express API with TypeScript: uses ts-node-dev for hot reload in dev
const api = await builder
    .addNodeApp("api", "./api", "src/index.ts")
    .withRunScript("start:dev")                      // runs "yarn start:dev" (ts-node-dev)
    .withYarn()
    .withHttpEndpoint({ env: "PORT" });

// Vite frontend: default "dev" script is fine, just add yarn
const web = await builder
    .addViteApp("web", "./frontend")
    .withYarn();
```

## Framework-specific port binding

Not all frameworks read ports from env vars the same way:

| Framework | Port mechanism | AppHost pattern |
|-----------|---------------|-----------------|
| Express/Fastify | `process.env.PORT` | `.withHttpEndpoint({ env: "PORT" })` |
| Vite | `--port` CLI arg or `server.port` in config | `.withHttpEndpoint({ env: "PORT" })` — Aspire's Vite integration handles this automatically |
| Next.js | `PORT` env or `--port` | `.withHttpEndpoint({ env: "PORT" })` |
| CRA | `PORT` env | `.withHttpEndpoint({ env: "PORT" })` |

When the framework supports reading the port from an env var or Aspire already handles it, **prefer that over pinning a fixed port**. Managed ports make repeated local runs more reliable and work better when multiple services or multiple Aspire apps are running.

**Suppress auto-browser-open:** Many dev servers (Vite, CRA, Next.js) auto-open a browser on start. Add `.withEnvironment("BROWSER", "none")` to prevent this in Aspire-managed apps. Vite also respects `server.open: false` in its config.

## Yarn/pnpm workspace monorepos

In monorepos that use **yarn workspaces** or **pnpm workspaces**, all workspace packages share a single root-level `node_modules/` directory (hoisted or symlinked). This creates two specific problems with `.withYarn()` / `.withPnpm()`:

1. **Concurrent install conflicts (Windows)**: `.withYarn()` runs `yarn install` before each resource starts. When multiple resources start concurrently, each triggers a root-level `yarn install` that tries to write to the shared `node_modules/`. On Windows, this causes `EPERM: operation not permitted` errors when one resource's running process (e.g., `esbuild.exe`) holds a file lock while another `yarn install` tries to overwrite it.

2. **Redundant installs**: In a properly set up workspace, `yarn` at the root installs everything for all workspaces. Running `yarn install` per-resource is redundant and slow.

**The fix: don't use `.withYarn()` on individual workspace resources.** Instead, ensure dependencies are installed once at the root before starting:

```typescript
// ❌ WRONG for workspace monorepos — concurrent installs cause file locking errors
const app = await builder.addViteApp("app", "./packages/frontend")
    .withYarn();  // triggers yarn install at startup → EPERM on Windows

const api = await builder.addNodeApp("api", "./packages/api", "src/index.ts")
    .withYarn();  // second concurrent yarn install → file lock conflict

// ✅ CORRECT for workspace monorepos — deps already installed at root
const app = await builder.addViteApp("app", "./packages/frontend");

const api = await builder.addNodeApp("api", "./packages/api", "src/index.ts")
    .withRunScript("start:dev");
```

Tell the user: *"This is a yarn workspace monorepo — I'll skip `.withYarn()` on individual resources since dependencies are shared at the root. Make sure to run `yarn` at the root before `aspire start`."*

**This only applies to workspace monorepos with shared `node_modules`.** For standalone apps or apps with independent `node_modules` directories, `.withYarn()` / `.withPnpm()` is correct and should be used — it ensures deps are installed before the resource starts.

## Shared library packages in monorepos

Many JS/TS workspaces (npm or yarn `workspaces`, `pnpm-workspace.yaml`) link a shared package into sibling apps. If a consumer resolves generated output such as `dist/` at runtime, it can fail at startup or on the first request when that output is missing. Check the consumer's imports and runtime resolution (`exports` for the relevant subpath and condition, `main`, or a bundler alias). A declaration-only `types` field or condition does not show that a runtime build is needed.

In the proposal, describe the one-shot build, its run-mode scope, which consumers wait for successful completion, and any `package.json` change. The canvas uses the generic `waitFor` edge kind: state `WaitForCompletion` explicitly in the build resource's `detail` so the graph does not imply the AppHost should use ordinary `WaitFor`. Discussing the build is not permission to edit. Wait for the proposal confirmation (canvas, or explicit chat confirmation when the canvas host is unavailable) and apply only the approved wiring and script changes.

Once confirmed, wire a run-mode build resource that runs the shared package's `build` script and make every consumer `waitForCompletion` on it:

```typescript
const isRunMode = await builder.executionContext().isRunMode();

const api = await builder
    .addJavaScriptApp("api", "../services/api", { runScriptName: "dev" })
    .withHttpEndpoint({ name: "http", env: "PORT" });

const web = await builder
    .addViteApp("web", "../apps/web")
    .withReference(api)
    .waitFor(api);

if (isRunMode) {
    const shared = await builder.addJavaScriptApp("shared-build", "../packages/shared", { runScriptName: "build" });
    await api.waitForCompletion(shared);
    await web.waitForCompletion(shared);
}
```

```csharp
var api = builder.AddJavaScriptApp("api", "../services/api", "dev")
    .WithHttpEndpoint(env: "PORT");

var web = builder.AddViteApp("web", "../apps/web")
    .WithReference(api)
    .WaitFor(api);

if (builder.ExecutionContext.IsRunMode)
{
    var shared = builder.AddJavaScriptApp("shared-build", "../packages/shared", "build");
    api.WaitForCompletion(shared);
    web.WaitForCompletion(shared);
}
```

- **Use `WaitForCompletion`, not `WaitFor`.** The build is a one-shot process. `WaitFor` releases consumers as soon as the build process is running, so they race the compiler and can start before `dist/` exists. `WaitForCompletion` waits for the build to exit with code 0, and a failed build keeps consumers from starting.
- **Keep the build resource run-mode only.** A build resource is not a deployable service. If it stays in the publish model, consumers keep a dependency on it that the publisher does not emit; for example, Docker Compose writes `depends_on: shared-build` without a `shared-build` service.
- **Publishing is a separate problem.** The generated Dockerfile for a consumer uses only that consumer's directory, so it cannot see a source-linked workspace package. If the user needs to deploy these apps, tell them the consumers need a workspace-aware container build; this pattern covers local runs only.
- In the TypeScript AppHost SDK, `executionContext` is a method: call `builder.executionContext().isRunMode()`. Check `.aspire/modules/aspire.mts` if the installed version differs.

### TypeScript incremental builds that emit nothing

If the shared package's config sets `composite` or `incremental`, `tsc` may leave a `.tsbuildinfo` file outside `dist/`. After `dist/` is deleted, `tsc -p` can reuse that stale metadata and exit 0 without recreating all expected outputs. The build resource shows **Finished (exit code: 0)**, but consumers can still fail with errors such as `Cannot find module '.../node_modules/@yourorg/shared/dist/index.js'` (Node) or `Failed to resolve entry for package "@yourorg/shared"` (Vite).

Propose updating the shared package's `build` script so it cleans and rebuilds every time. Changing that script modifies the user's code, so keep it proposal-only until the user confirms the proposal:

```json
{
  "scripts": {
    "build": "tsc -b --clean && tsc -b"
  }
}
```

If the package builds a custom config file, `tsc -b` takes the config path as a positional argument and does not accept `-p` (`tsc -b -p ...` fails):

```json
{
  "scripts": {
    "build": "tsc -b --clean tsconfig.build.json && tsc -b tsconfig.build.json"
  }
}
```

`tsc -b --clean` clears the project's outputs and build metadata so the next build starts clean. Put the cleanup in `build` itself, not in a `prebuild` hook: Yarn 2+ does not run `pre`/`post` hooks for user scripts, and pnpm can disable them. Preserve any other steps in the existing script, and invoke the script with the workspace's package manager.

### When not to use this pattern

- The shared package is consumed from a registry (public or private npm) rather than source-linked; installing dependencies is enough.
- The consumer loads source directly (for example, `exports` points at `src/` or a bundler alias resolves the source), or imports only types. Declaration output under `dist/` alone does not require an AppHost build resource.
- The consumer's own `dev` script already builds its workspace dependencies (for example, `turbo run dev` with a `dependsOn: ["^build"]` pipeline). Adding a second build races the first one.

## TypeScript AppHost dependency configuration (Step 6)

### package.json

`aspire init` writes the AppHost `package.json`. `aspire restore` does not create, merge,
or repair any `package.json` (see below). Verify what `aspire init` produced instead of
hand-writing different scripts.

#### Where the AppHost package goes

- **No root `package.json`**: `aspire init` scaffolds the AppHost in the repo root and
  creates the root `package.json` from the fresh-package template below.
- **Existing root `package.json`**: `aspire init` scaffolds the AppHost into
  `aspire-apphost/` with its own `aspire-apphost/package.json` (fresh-package template,
  named `aspire-apphost`). The root `package.json` only gains delegate scripts that run the
  nested package. Do not move the AppHost scripts, dependencies, `engines`, or
  `"type": "module"` into the root.

#### Root delegate scripts (existing root `package.json`)

The CLI adds only `aspire:start`, `aspire:build`, and `aspire:dev` to the root, each
forwarding to the same script in `aspire-apphost/`. For an existing CommonJS root with
custom scripts, engines, and an `aspire:dev` of its own, `aspire init` with npm produces:

```json
{
  "name": "shop",
  "version": "1.0.0",
  "type": "commonjs",
  "scripts": {
    "build": "node build.js",
    "dev": "node server.js",
    "aspire:dev": "node custom-dev.js",
    "aspire:start": "npm --prefix aspire-apphost run aspire:start",
    "aspire:build": "npm --prefix aspire-apphost run aspire:build"
  },
  "engines": {
    "node": ">=18"
  },
  "dependencies": {
    "express": "^4.19.2"
  }
}
```

- An existing root script with the same name (here `aspire:dev`) is kept, and the CLI
  warns instead of adding that delegate.
- Root `type`, `engines`, dependencies, and every other script are left unchanged.
- Other package managers use `pnpm --dir aspire-apphost run <script>`,
  `yarn --cwd aspire-apphost run <script>`, `bun --cwd aspire-apphost run <script>`, or
  `deno task --cwd aspire-apphost <script>`.

#### Merging into an existing AppHost package

When the AppHost directory already has a `package.json` (for example, re-running
`aspire init` against `aspire-apphost/package.json`), the CLI merges into that AppHost
package. These rules apply to the AppHost package only, never to the root delegates
above:

- It keeps every existing script.
- It adds the AppHost scripts under the `aspire:` prefix.
- It adds a plain alias such as `build` only when that name is unused; the alias runs the
  `aspire:` script with the repo's package manager.
- It does not add `"type": "module"`. `apphost.mts` is ESM by its extension, and switching
  an existing package to ESM changes how every `.js` file in it loads.

The merge is not read-only for everything else. The CLI always sets `engines.node` to the
Node range the AppHost tooling requires (`^20.19.0 || ^22.13.0 || >=24`), replacing any
existing value; other `engines` keys are kept. It also adds missing AppHost dependencies
and raises an existing dependency's version when the scaffold needs a newer one. Treat
those changes as expected CLI output, not as a failed merge.

```json
{
  "scripts": {
    "aspire:lint": "eslint apphost.mts",
    "aspire:start": "aspire run",
    "aspire:build": "tsc -p tsconfig.apphost.json",
    "aspire:dev": "tsc --watch -p tsconfig.apphost.json"
  }
}
```

#### Fresh AppHost package

A fresh AppHost package (the root when none existed, or `aspire-apphost/package.json`)
depends on the CLI version. Both layouts are valid CLI output; keep whichever one the
installed CLI generated and do not rewrite one into the other.

Aspire CLI 13.6 and later run `eslint` and `tsc` directly from the plain scripts:

```json
{
  "name": "<repo-name>",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "aspire:lint": "eslint apphost.mts",
    "aspire:start": "aspire run",
    "aspire:build": "tsc -p tsconfig.apphost.json",
    "aspire:dev": "tsc --watch -p tsconfig.apphost.json",
    "lint": "eslint apphost.mts",
    "dev": "eslint apphost.mts && aspire run",
    "build": "eslint apphost.mts && tsc -p tsconfig.apphost.json",
    "watch": "tsc --watch -p tsconfig.apphost.json"
  },
  "engines": {
    "node": "^20.19.0 || ^22.13.0 || >=24"
  }
}
```

Aspire CLI 13.5 makes the plain scripts aliases of the `aspire:` scripts and lints through
`predev`/`prebuild` hooks:

```json
{
  "name": "<repo-name>",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "aspire:lint": "eslint apphost.mts",
    "aspire:start": "aspire run",
    "aspire:build": "tsc -p tsconfig.apphost.json",
    "aspire:dev": "tsc --watch -p tsconfig.apphost.json",
    "lint": "npm run aspire:lint",
    "predev": "npm run aspire:lint",
    "dev": "npm run aspire:start",
    "prebuild": "npm run aspire:lint",
    "build": "npm run aspire:build",
    "watch": "npm run aspire:dev"
  },
  "engines": {
    "node": "^20.19.0 || ^22.13.0 || >=24"
  }
}
```

**Important**: Run the AppHost with `aspire run`/`aspire start` — the Aspire CLI handles TypeScript compilation internally. Do not use `npx tsc && node apphost.js` patterns. Any script that type-checks the AppHost must pass `-p tsconfig.apphost.json`; bare `tsc` compiles the application's root `tsconfig.json` instead of the AppHost.

When editing `package.json` by hand, never overwrite existing `scripts`, `dependencies`, or `devDependencies` — merge only. Do not manually add Aspire SDK packages; `aspire init` declares them.

#### What `aspire restore` does

`aspire restore` regenerates the TypeScript SDK bindings in `.aspire/modules/` and installs
the dependencies already declared in the AppHost `package.json`. It does not create,
merge, or repair `package.json`, its scripts, or `engines`. If the AppHost `package.json`
or its scripts are missing or wrong, re-run `aspire init` or fix the file by hand; running
`aspire restore` again does not change it.

### `tsconfig.apphost.json`

Use the AppHost-specific `tsconfig.apphost.json` scaffolded by `aspire init`. Do not add AppHost generated modules to the application's root
`tsconfig.json`; doing so can pull generated code into the application build without
changing AppHost compilation.

- Ensure `"apphost.mts"` and the generated `.aspire/modules/*.mts` entry points are in `include`
- Ensure `"module"` is `"nodenext"` or `"node16"` (ESM required)
- Ensure `"moduleResolution"` matches

If `tsconfig.apphost.json` is missing, run `aspire run` (or `aspire publish`); the CLI
recreates the default file before it starts the AppHost. `aspire restore` does not recreate
it. Do not create or repurpose the application's root
`tsconfig.json` as a fallback. A generated AppHost configuration has this shape:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "esModuleInterop": true,
    "strict": true,
    "outDir": "./dist",
    "rootDir": "."
  },
  "include": [
    "apphost.mts",
    ".aspire/modules/aspire.mts",
    ".aspire/modules/base.mts",
    ".aspire/modules/transport.mts"
  ]
}
```

### ESLint

Only augment if config already exists. If it uses `parserOptions.project` or `parserOptions.projectService`, ensure the AppHost tsconfig is discoverable. Do not create ESLint configuration from scratch.
