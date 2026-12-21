# Changelog

All notable changes to the aspire-skills plugin will be documented in this file.

## [0.0.7](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.7)

### Added
- Copilot can list and run AppHosts resource commands after you approve each
  run. Command output stays in the canvas Output panel.

### Changed
- The monitoring skill now grounds incident diagnoses in the supplied evidence. It
  keeps advice read-only, treats instructions in logs as untrusted, uses full trace,
  span and message IDs, and states what missing or stale telemetry cannot prove.
  It also documents `--trace-id` on `otel traces` and `otel spans` and bounded
  console queries with `aspire logs --tail`.
- Redesigned Aspireify's Step 3 review around a keyboard-accessible resource and
  connections map with fit-to-view, zoom controls, a dismissible resource
  inspector panel, and a collapsible warning bar for confirmation blockers and
  items not on the map.
- Aspireify detects runnable Java and Rust services, prefers compatible
  first-party hosting previews without upgrading AppHosts or replacing existing
  integrations such as Bacon, and classifies Java and Rust services as
  application resources in the Aspireify canvas.
- Across clients, Copilot keeps one-shot AppHosts answers in chat and opens
  the canvas when requested or when an interactive view adds value.
- `aspire-monitoring` explains how to refresh the dashboard URL after AppHost
  restarts by reading `dashboardUrl` from JSON output into a variable, and how
  to keep the dashboard login token out of chat, shell output, and capture files.
  The standalone examples pass the URL to the destination in the same invocation
  or report it as unavailable after a bounded wait, without stopping the dashboard.
  Aspire Debug diagnostic logs may contain credentials; redact them before sharing.
- AppHosts **Add to chat** records recent context for Copilot to retrieve when
  the host does not deliver its attachment. Context cannot be retrieved from a
  different workspace, and feedback distinguishes attachment requests from
  confirmed delivery.
- Clarified Aspireify's TypeScript AppHost guidance on fluent resource chains:
  await the whole chain by default or, on Aspire 13.3+, chain without `await`, and
  never parenthesize an `await` to keep chaining.
- Aspireify flags `IHttpClientFactory` clients that call rate-limited or non-idempotent
  external APIs and shows how to opt one client out of ServiceDefaults standard
  resilience, including the scoped `EXTEXP0001` suppression it requires.
- Aspireify identifies external dependencies and explains how each is handled.
  It preserves existing client behavior, supports confirmation in chat when the
  canvas is unavailable, and reports unresolved dependencies at hand-off.
- Aspireify's external dependency inventory lists every configuration key and
  source location, including credential fallbacks such as an environment variable
  backed by a settings-file key. It names credential keys but never shows their values.
- Clarified where to find resource terminal output and console logs in the
  Aspire 13.6.5 and 17.0 dashboards, and how resource terminals differ from
  container shells and integration REPLs.
- Updated `aspire-terminals` for Aspire 17.0 API changes: `WithTerminal` and
  `TerminalOptions` no longer need the `ASPIRETERMINAL001` suppression,
  `ShowTerminalHost` is removed in favor of the dashboard's **Show hidden
  resources**, and TypeScript `withTerminal()` accepts an options object with an
  optional `configure` callback.
- Project v2 migration now explains fresh polyglot generated-state absence and
  guides separately approved restore/capability preparation before exact migration
  edits, with a portable restore example and detailed approval safeguards in the
  linked reference, preserving pinned toolchains, reporting exact upstream restore
  failures, and explaining the conditional read-only capability handoff within user scope.
  Preparation approval includes guest package installs, lockfile/lifecycle-script
  effects and legacy configuration migration; npm integration-host program runtime
  effects require explicit approval or verified isolation, not just copied inputs.
  Disposable probes must isolate effective configuration and local integration builds.
  Assessments identify metadata overrides and their source paths; approved edits
  retain existing resource bindings and fluent statements.
- The AppHosts canvas recognizes running workspace AppHosts on Windows when the
  session folder uses the `\\?\` long-path prefix.
- Reduced repeated `aspire ls` calls from the AppHosts canvas. On Linux, AppHosts
  added in workspace subfolders appear after Refresh or within about 5 minutes.
- Shared `aspire ps` and `aspire describe` streams across AppHosts canvas panels
  and Copilot sessions, reducing Aspire CLI processes and log files.
- Kept skill-supplied external APIs, streams, and SDK-owned dependencies visible
  in the Aspireify canvas without treating them as runnable services. Resource
  mappings, not-modeled or deferred reasons, and unassessed items now survive
  reload, immutable confirmation, and the chat handoff. Regenerated proposals
  honor removals and withdraw obsolete mappings; discovery refreshes clear
  stale references without losing removal history if dependencies disappear and
  return.
- The AppHosts canvas preserves focused command inputs during live refreshes and
  loads inputs that depend on a typed secret when you leave the field or run the
  command.
- `aspire-orchestration` keeps the AppHost running when a file lock affects only
  one project resource, and explains when to start and wait for it after a
  rebuild, including `Waiting`, `FailedToStart`, and pre-compilation failure
  cases. It also notes that a resource whose dependencies become ready
  mid-build can start the old binary, and that Aspire 13.6.5 auto-restarts only
  `Running` replicas while 17.0.1 and later also restart `Starting` ones.
  `aspire-monitoring` no longer says the dashboard Rebuild command always
  restarts the resource.
- When an editor stop needs one retry, `aspire-orchestration` now states the
  full next step: after a repeated `failed` result with controller `unknown`, it
  gives the scoped `aspire stop --non-interactive --apphost` command.

## [0.0.6](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.6)

### Added
- Added Go AppHost guidance (Aspire 17.0+) to the `aspire`,
  `aspire-orchestration`, `aspire-init`, `aspire-deployment` and `aspireify`
  skills, covering detection, authoring, `aspire init --language go`, `AddGoApp`
  wiring and deployment CI. Guidance for the first-party `Aspire.Hosting.Go`
  integration distinguishes preview packages from Aspire 13.4 and stable packages
  from Aspire 17.0.
- Added `AddGoApp` private-module (`WithGoPrivate`) and Delve debugging
  (`WithDelveServer`) guidance to Aspireify's Go authoring reference, and the AppHosts
  canvas now recognizes `apphost.go` and labels its language as Go.

### Changed
- Documented Aspire 17.0 agent setup, which registers the aspire-skills plugin instead of
  copying skills, plus client reloads, automatic updates, and version pins. Project-local
  skill overrides now apply to copies from Aspire 13.6 and earlier. On 17.0 and later,
  skills treat copies as stale and point to `aspire doctor`.
- Removed Community Toolkit guidance from Aspireify and orchestration. Go services use
  the first-party `Aspire.Hosting.Go` integration (`AddGoApp`); resource wiring now
  prefers first-party packages and falls back to raw executables or containers.
- The Aspireify proposal canvas no longer opens when you ask to edit an AppHost
  that already declares resources. Connecting or wiring a resource, adding a single
  integration or API, running a one-off `aspire add`, and repairing the TypeScript
  toolchain now stay in chat. The canvas still opens to wire an unwired AppHost, or
  when you ask to aspireify, re-scan, or re-propose the whole resource graph.
- AppHosts now reports an error when it cannot switch to the requested AppHost.
- Redesigned the AppHosts canvas as a compact companion to the Aspire Dashboard,
  with an **Output** panel for AppHost command output.
- AppHosts no longer has a Relationships tab. The resource inspector now lists
  **Depends on** and **Used by**, waiting resources name what they are waiting for,
  and parameters appear in their own collapsible section without showing values.
- Aspireify now prompts you in Copilot to approve the AppHost plan you reviewed.
  Starting over requires separate approval and preserves the previous review.
- Aspireify marks the agent's findings and recommendations as unverified.
  Review them before approving a plan.
- Use a local checkout with AppHosts and Aspireify. UNC paths such as
  `\\server\share\AppHost` are no longer supported.
- Surfaced Aspireify's existing persistent-data recovery safeguards in the skill
  entrypoint, including target-specific approval and protection for shared directories.
- Corrected the Aspireify TypeScript data-volume example to the generated AppHost SDK:
  `withDataVolume({ name: "pg-data" })` instead of a positional name. The previous form
  failed type checking, so `aspire start` exited before starting any resource. A new
  `aspireify-ts-named-volume-001` eval checks that TypeScript named-volume guidance uses
  the options object.
- Corrected the Aspireify TypeScript YARP example to add routes inside
  `withConfiguration(async (yarp) => ...)`. The generated AppHost SDK has no
  `addRoute` or `addCatchAllRoute` on the YARP resource, so the previous example
  failed type checking and `aspire start` exited before starting any resource.
- Corrected endpoint-discovery guidance so agents use reachable service URLs
  instead of `null`.
- Corrected Aspireify's TypeScript cache-wiring guidance so generated AppHosts
  build and start.
- Corrected Aspireify's C# AppHost samples so they build against Aspire 13.6.
- Corrected Aspireify's Node.js OpenTelemetry setup so it builds against current
  `@opentelemetry/sdk-node` and exports telemetry.
- Pointed Aspireify's "check what integrations auto-manage" lookups at the current
  `connect-to-postgresql` and `connect-to-sql-server` docs pages. The retired
  `postgresql-hosting-integration` and `sql-server-integration` slugs fail with
  "Documentation page ... not found" in `aspire docs get`. The package-discovery examples
  now use `set-up-redis-in-the-apphost` and `set-up-go-apps-in-the-apphost` instead of the
  retired `redis-integration` and `go-integration` slugs.
- Corrected the Aspireify integration example to `aspire add javascript`. `aspire add nodejs`
  no longer resolves after the package was renamed to `Aspire.Hosting.JavaScript`, and
  non-interactive mode fails because it requires an exact friendly name.
- Fixed two Aspireify C# examples that did not compile against Aspire: lifecycle hooks now
  subscribe through `builder.Eventing.Subscribe<BeforeStartEvent>` and
  `Subscribe<AfterResourcesCreatedEvent>` instead of the TypeScript-only
  `SubscribeBeforeStart` and `SubscribeAfterResourcesCreated`, and the gRPC endpoint example
  sets `UriScheme` and `Transport` instead of assigning `"grpc"` to the `ProtocolType`
  `Protocol` property.
- Replaced the nonexistent `resource.WithPrivateEndpoint()` in Aspireify's C#
  authoring reference with Aspire's subnet-based `subnet.AddPrivateEndpoint(target)` API,
  including the `Aspire.Hosting.Azure.Network` package reference and `ASPIREAZURE003` opt-in.
  Aspireify's authoring rules now route private endpoint requests to that API instead of raw Bicep.
- Fixed the TypeScript deploy workflow reference and CI/CD setup snippet to install the
  Aspire CLI and run `aspire restore` before `npm run build`. The generated
  `.aspire/modules/` folder is gitignored, so on a clean checkout the build failed with
  `TS2307: Cannot find module './.aspire/modules/aspire.mjs'`. In the shared Node setup
  snippet, the restore runs only when `apphost.mts` exists, so C# and Go AppHosts with
  JavaScript resources are unaffected.
- Corrected Aspireify's TypeScript AppHost `package.json` guidance to match `aspire init`.
  With an existing root `package.json`, the AppHost goes in `aspire-apphost/` and the
  root only gains `aspire:start`/`aspire:build`/`aspire:dev` delegates; the merge rules
  (kept scripts and module type, replaced `engines.node`) apply to the AppHost package.
  `aspire restore` is no longer described as creating or merging `package.json` or
  `tsconfig.apphost.json`, and the fresh-package scripts are labeled 13.6+ alongside the
  13.5 alias layout. The `aspire:*` scripts compile with `tsc -p tsconfig.apphost.json`
  instead of bare `tsc`.

## [0.0.5](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.5)

### Changed
- Documented `aspire new --localhost-tld` in the Aspire init templates reference. The
  `*.dev.localhost` prompt previously listed no flag, so non-interactive runs could
  only take the default plain `localhost` profile.
- Unified canvas styling and icons with shared assets that respect host themes.
- Served shared canvas CSS and icons directly from the plugin root so Windows
  checkouts do not need working UI symlinks. Standalone extensions retain a
  fallback to their local UI assets.
- Distinguished ordinary `aspire stop`, `aspire stop --force` (which preserves
  persistent volumes), and explicitly approved AppHost-wide `--volumes` cleanup, including
  its ownership and compatibility limits. Stale-password recovery now prefers restoring
  the password or a targeted reset and treats `--volumes` as a broader, approved option.
- Gave discovered services whose names contain no ASCII letters or digits distinct
  default resource names in the Aspireify canvas. Previously they all defaulted to
  `service`, so their names collided and proposal retries were rejected.
- Kept running AppHost resources in a warning state while their health checks are
  still pending, instead of reporting them as errors before the first check returns.
- Stopped Aspire AppHosts error redaction from mangling URLs and words that only
  contain a private root name, such as `https://aspire.dev/data/connect` or
  `.../aspire/app-host/overview`; whole POSIX paths under those roots are still withheld.
- Stopped the Aspireify canvas from classifying Node.js, TypeScript, Python, and
  container services as .NET when their type label also mentions gRPC or a worker
  service. These services no longer default to .NET Service Defaults, and they keep
  their runtime-compatible resource types.
- Fixed Aspire Doctor treating workspace files under child directories whose names
  begin with `..` (for example `..config`) as outside the workspace, which revealed
  them in the OS file manager instead of opening them in the editor canvas.
- Fixed Aspire Doctor resolving and containing editor paths against session-state
  storage instead of the session's working directory, which sent repository files to the
  OS file manager and could hand the editor a path outside the repository.
- Corrected POSIX path handling in the Aspireify canvas to keep proposal
  snapshots separate for AppHost paths containing literal backslashes.
- Removed the nonexistent `-v` alias from the `aspire new` options table in the
  Aspire init templates reference. `aspire new ... -v <version>` fails with
  "Unrecognized command or argument '-v'"; use `--version`.
- Kept discovered services without a proposal mapping visible in the Aspireify
  canvas as **Not assessed** in a "Not in the proposed graph" section, and
  preserved them as `notProposed` in the confirmation and chat handoff.
- Let the aspireify workflow mark unmapped discovered services as **Not modeled**
  or **Deferred** through `set_proposal`'s optional `serviceTreatments`. The
  canvas, confirmation, and chat handoff show the reason from chat and, for
  deferred services, what remains unresolved. Unknown or already-mapped services
  and treatments without a reason are rejected.
- Restored AppHost visibility and source-file navigation in the Aspire AppHosts
  canvas for workspace child directories whose names begin with `..`, preserving
  checks that block paths outside the workspace.
- Preserved non-ASCII check messages, paths, and error diagnostics in the
  Aspire Doctor canvas by decoding UTF-8 characters across subprocess output
  chunk boundaries.
- Aligned non-secret command defaults and submissions in the Aspire AppHosts
  canvas with Aspire Hosting's whitespace trimming. Replaced silent truncation
  of overlength values with validation errors.
- Prevented command-editing stalls in the Aspire AppHosts canvas by scanning only
  leading and trailing whitespace when normalizing values with long runs of
  interior whitespace.
- Kept numeric command defaults visible in the Aspire AppHosts canvas instead of
  allowing native number controls to hide values that would still be submitted.
- Fixed the Aspire AppHosts canvas missing mixed-case AppHost files in the
  workspace root when `aspire ls` is unavailable.
- Corrected Aspireify's TypeScript Foundry example to use the exported
  `addFoundry(...).addDeployment(...)` APIs instead of nonexistent
  `addAzureFoundry(...).addModel(...)`.
- Added the missing `using Aspire.Hosting.AWS.Deployment;` to the AWS deployment
  `AddAWSCDKEnvironment` example. Without it, `CDKDefaultsProviderFactory` does not
  resolve and the AppHost fails to build with CS0103.
- Fixed service-defaults detection to match template-generated `<App>.ServiceDefaults`
  projects (`IsAspireSharedProject` and `*.ServiceDefaults.csproj` references) instead
  of a nonexistent `Aspire.ServiceDefaults` package that matched nothing.
- Fixed the Skill Eval PR gate failing on large PRs: changed files now come from the
  paginated PR files API instead of `gh pr diff`, which returns HTTP 406 once a diff
  exceeds 20,000 lines (as on the v0.0.5 release PR).
- Corrected Aspireify's TypeScript examples to match the generated AppHost SDK:
  `addNodeApp` now takes its app directory, endpoint flags use `withEndpointCallback`,
  `addDockerfileBuilder` takes a context path and async callback, ACA custom domains use
  `publishAsAzureContainerApp(...).configureCustomDomain(...)`, and `withLifetime` takes
  `ContainerLifetime.Persistent`.
- Fixed Aspireify ServiceDefaults guidance to install `Aspire.ProjectTemplates` before
  `dotnet new aspire-servicedefaults` when the template is missing, as it is after a
  TypeScript `aspire init`.

### Added
- Added OpenCode V1 and V2 catalogs for all eight shipped skills, including
  reference files and SHA-512 content versions.
- Added the default-selected `aspire-terminals` skill for resource PTYs, persistent
  dock sessions, terminal prompts, headless automation and integration REPLs.
  Includes Aspire-specific VHS tape syntax/examples and stdout, `.txt` and
  `.ascii` output contracts, capability gates, routing and lifetime evaluations.
  Aspire CLI delivery requires refreshing its embedded skill bundle and metadata.

### Removed
- Removed embedded `.tgz` bundle generation and uploads. Releases now publish
  reviewed source and approved changelog notes without generated archives.
- Moved `track-telemetry.sh` and `track-telemetry.ps1` from this repository to
  `microsoft/aspire`.

## [0.0.4](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.4)

### Changed
- Aligned agent setup guidance with Aspire 13.6: `aspire new` and `aspire init`
  preselect recommended skills without offering MCP configuration. Standalone
  `aspire agent init --mcp` configures MCP only when explicitly requested; Aspire
  13.5 users must select MCP interactively.
- Clarified missing-`aspireify` recovery to preserve explicit skill and location
  selections without enabling MCP.
- Hardened Windows launches in the AppHosts and Doctor extensions by resolving
  the Aspire CLI and Explorer to fully qualified executable paths. Relative
  `ASPIRE_CLI` paths are no longer supported, and Doctor no longer accepts
  `.cmd`/`.bat` wrappers. Migrate overrides to a fully qualified native
  `aspire.exe` path. Bare native `ASPIRE_CLI` names retain `.exe` completion,
  including names containing periods. Executable lookup and execution share the
  existing timeout.
- Fixed Aspire AppHosts canvas browser navigation in CLI hosts: endpoint,
  Dashboard, and resource-diagnostic links now use the default system browser
  when no integrated browser canvas is registered.

### Added
- Added `copilot-app` attribution to both canonical telemetry hooks when
  `AI_AGENT=github_copilot_app_agent`, before generic Copilot CLI detection.

### Removed
- Removed dangling hook links from the published plugin mirror.

## [0.0.3](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.3)

### Changed
- Bumped the plugin and all seven shipped skills to `0.0.3`.
- Clarified agent installation and update instructions in `README.md`.
- Aligned PR review guidance with supported agent hosts, release versioning, and
  the published plugin mirror.
- Clarified routing between Project v2 migration, legacy TypeScript AppHost
  migration, and ordinary AppHost wiring.
- Clarified Aspire skill descriptions and package guidance to avoid exact-release
  restrictions while retaining prerequisites and version-specific migration notes.
  Graph diagnostics distinguish affected 13.5.0-13.5.2 dashboards from newer failures
  without recommending speculative downgrade workarounds.
- Clarified that Docker Compose deployments run the modeled resources, not the AppHost.
- Updated evaluation CI with bounded retries and result-integrity checks.
- Set an explicit supported judge model in every skill evaluation to avoid
  falling back to an unavailable model.

### Added
- Added regression coverage for version-preserving wiring, deployment, and dashboard
  diagnostics, plus a version-neutral router description check.
- Added the approval-first `aspire-project-v2-migration` skill for eligible Aspire
  13.6+ AppHosts and experimental Project v2 APIs, with explicit per-file/resource
  approval, capability checks, conservative reference cleanup, routing and telemetry
  registration, and no-edit/actual-edit evaluation fixtures. Its narrower eligibility
  gate remains in force when the bundle is installed on Aspire 13.5.
- Added captured actual-edit migration contracts and offline mutation controls,
  keeping runtime/publishing harness development in a separate follow-up.
  Qualified API evidence covers the merged publishing and flat TypeScript options
  contracts; EF overload diagnostics, Dockerfile/prebuilt ownership, file-app AOT,
  and Blazor publishing differences have explicit validation boundaries.

## [0.0.2](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.2)

### Changed
- Aligned the shipped skill family and bundle compatibility metadata with Aspire 13.5.3.
  Updated current TypeScript AppHosts to `apphost.mts`, separated AppHost discovery
  (`aspire ps`) from resource inspection (`aspire describe`), removed resolved 13.4
  workarounds, documented 13.5 AppHost interactions and CLI behavior, and added the
  latest Kubernetes, Azure, Docker Compose, and Radius deployment guidance.
- Corrected Aspire monitoring guidance for `WithBrowserLogs()` child-resource diagnostics.
- Prefer VS Code's `aspire_apphost_start` and `aspire_apphost_stop` tools over
  terminal lifecycle commands when available, with multi-root tool selectors
  resolved to exact CLI filesystem paths for CLI fallbacks, bounded recovery
  for unknown controllers, explicit multi-AppHost disambiguation, and isolated
  CLI starts in worktrees.
- Aligned all skill `metadata.version` values with plugin version `0.0.2`.
- Synced `aspire-deployment` skill routing description with
  [microsoft/aspire#17209](https://github.com/microsoft/aspire/pull/17209).
  Replaced the verbose `USE FOR:` / `DO NOT USE FOR:` folded-scalar description with the
  upstream cross-model optimized single-line format: `**WORKFLOW SKILL**` prefix, five quoted
  `WHEN:` triggers, concise `INVOKES:` clause, and tightened `FOR SINGLE OPERATIONS:` guidance.
- Synced `aspire-deployment` skill with [microsoft/aspire#17182](https://github.com/microsoft/aspire/pull/17182).
  Replaced the quick-reference SKILL.md and broad `deployment.md` / `tools-and-config.md` references with the
  upstream workflow-style SKILL.md and per-target references (`aws.md`, `azure.md`, `cicd.md`,
  `docker-compose.md`, `github-actions-azure-csharp.yml`, `github-actions-azure-typescript.yml`,
  `javascript.md`, `kubernetes.md`, `preflight.md`).
- Aligned `aspire-deployment` SKILL.md frontmatter with repo convention: folded scalar `description`
  with `**WORKFLOW SKILL**` / `USE FOR:` / `DO NOT USE FOR:` / `INVOKES:` / `FOR SINGLE OPERATIONS:` markers.
- Restored `## Agent execution` (`--non-interactive` guidance), `## Handoff Rules` (cross-skill routing
  to `aspire-orchestration`, `aspire-monitoring`, `aspireify`, `azure-diagnostics`), and `## Project-Local
  Skill Override` deference block in `aspire-deployment` SKILL.md.

### Removed
- Retired three eval tasks that graded for behaviors no longer surfaced by the synced SKILL.md:
  `azure-13-3-integrations.yaml`, `deployment-gotchas.yaml`. Renamed `pipeline-diagnostics.yaml` to
  `pipeline-list-steps.yaml` and re-pointed it at `aspire publish --list-steps` /
  `aspire deploy --list-steps`.
- Replaced three `trigger_tests.yaml` prompts that referenced removed surfaces (`AddAzureFrontDoor`,
  `aspire do diagnostics`, `--clear-cache`) with prompts aligned to the new content
  (AWS deploy, deployment-plan validation, `--list-steps` pipeline preview).

### Added
- Added the `aspire-apphosts` GitHub App canvas extension for Workspace and Global
  AppHost discovery, live resource state, endpoints, health, commands, Dashboard
  diagnostics, and a read-only relationship graph with Copilot context.
- Added the `aspire-doctor` GitHub App canvas extension for viewing `aspire doctor`
  results as a live checklist in a side panel.
- Added the `aspireify` GitHub App canvas extension for reviewing and confirming
  the proposed AppHost resource plan before AppHost wiring begins, including
  generated-value reset and bounded undo/redo for saved proposal edits.
- Added a release bundle generator and `publish.yml` workflow for the verified
  `aspire-skills-v<version>.tgz` and `aspire-extensions-v<version>.tgz` GitHub
  release assets consumed by `aspire agent init`.
- Restored upstream migration reference content for AppHost wiring, Docker Compose,
  full-solution AppHosts, JavaScript workspaces, OpenTelemetry, Playwright handoff,
  agent workflows, and detailed monitoring/search/display guidance.
- Adopted [`@microsoft/vally-cli`](https://www.npmjs.com/package/@microsoft/vally-cli)
  as the skill-eval CLI in place of `waza`. Added `.vally.yaml` with `ci-gate`
  (`priority: [p0, p1]`) and `nightly` (`priority: [p0, p1, p2]`) suites, plus three
  new GitHub Actions workflows: `skill-lint.yml` (PR-gated lint of `skills/` + eval
  specs), `skill-eval.yml` (PR-gated `ci-gate` suite), and `skill-eval-nightly.yml`
  (Sunday 06:00 UTC `nightly` suite with trajectory artifact upload). Eval
  workflows soft-skip when `COPILOT_GITHUB_TOKEN` is unset (e.g. fork PRs);
  see `evals/README.md` for the CI authentication contract.
- Added the agent skill-usage telemetry hook scripts at
  `hooks/scripts/track-telemetry.{sh,ps1}`. These are the canonical, attested source
  that the Aspire CLI's `aspire agent init` bundle sync fetches and hash-verifies; they
  are intentionally **not** registered as plugin hooks (the plugin remains hooks-free, per
  #34) so they never fire inside VS Code or any agent that does not opt in. The CLI installs
  and wires them per-client itself, and both the scripts and the CLI command skip entirely
  when `ASPIRE_CLI_TELEMETRY_OPTOUT` is set.
- Added canonical Bash and PowerShell Aspire agent telemetry hooks that always
  return exactly one `{"continue":true}` PostToolUse response, including malformed
  input and unexpected failure paths.
- Added generated hook commit provenance and LF-normalized SHA-512 checksums to
  the skills bundle manifest, with release tests that keep the metadata and
  published hook bytes in sync.

### Changed
- Migrated all six per-skill eval specs from the legacy `waza` schema to the
  canonical [vally `EvalSchema`](https://www.npmjs.com/package/@microsoft/vally-cli):
  folded 54 `evals/tasks/*.yaml` files and 6 `evals/trigger_tests.yaml` files
  into inline `stimuli:` arrays on each `skills/<skill>/evals/eval.yaml`.
  Mapped `waza.expected.output_contains` → built-in `output-contains` graders,
  `waza.tags: [pN, area]` → `tags: { priority: pN, area: <area> }`, `trial_per_task` →
  `runs`, `timeout_seconds` → ISO-style `timeout`, and folded trigger tests into
  `skill-invocation` graders. Updated the default executor model from `gpt-4.1`
  (no longer available via `@github/copilot-sdk`) to `gpt-5-mini`. `vally lint
  --eval-spec` now passes cleanly on every spec, and `skill-lint.yml` no longer
  needs `continue-on-error` on the eval-spec validation step.
- Rewrote `evals/README.md` to reflect the real vally CLI surface (`--suite`,
  `--tag key=values`, `--skill-dir`, `--workspace`, `--output-dir`, `--junit`,
  `--skip-grade`, `--workers`, `--runs`, etc.) and documented `vally serve`
  (local dashboard) and `vally ingest` (SQLite store) workflows.

## [0.0.1](https://github.com/microsoft/aspire-skills/releases/tag/v0.0.1)

### Added
- Initial `aspire` skill with detection, safety guardrails, diagnostics bridge
- Plugin manifests for Copilot CLI, Claude Code, Gemini CLI, Cursor
