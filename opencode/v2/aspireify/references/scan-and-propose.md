# Scan & Propose

Heuristics for the **scan** and **propose** phases of `aspireify`.

## Scan Checklist

| Inventory | How |
|-----------|-----|
| .NET projects | `find . -name '*.csproj' -not -path '*/bin/*' -not -path '*/obj/*'` |
| Top-level Node services | `find . -maxdepth 4 -name 'package.json' -not -path '*/node_modules/*'` |
| Python services | `find . -maxdepth 4 -name 'pyproject.toml' -o -name 'requirements.txt'` |
| Go services | `find . -maxdepth 4 -name 'go.mod' -not -path '*/.aspire/*'` |
| Java services | Look for `pom.xml`, `build.gradle[.kts]`, `settings.gradle[.kts]`, `mvnw` / `mvnw.cmd`, and `gradlew` / `gradlew.bat`. Check module build files and launch instructions for Spring Boot, Quarkus, a main class, or an executable JAR. A wrapper, aggregator, library, sources JAR, or test JAR alone is not a service. Include prebuilt JARs only with evidence they run via `java -jar`. |
| Rust services | Look for `Cargo.toml` outside generated output such as `target/`. Follow workspace members to a runnable package and verify its binary target (`src/main.rs`, `src/bin/`, or `[[bin]]`). Use the package and bin documented for the service; don't model a workspace root or library-only crate solely because it has a manifest. |
| Container deps | `cat docker-compose*.y*ml compose*.y*ml 2>/dev/null` |
| Connection strings | Locate configuration keys and their consumers in `appsettings*.json`, `.env*`, `*.config`; record source locations, not connection-string values |
| Hardcoded URLs | Locate files with `grep -rlIE 'http://localhost:[0-9]+' --include='*.ts' --include='*.tsx' --include='*.js' --include='*.cs' --include='*.go'`; report keys/locations, not potentially authenticated URL values |
| Significant external dependencies | Trace HTTPS API clients, WebSocket subscriptions and SDK constructors/options to configuration keys/sources; inspect setup docs and package references as leads, not proof |
| Existing integration packages | `dotnet list package` per `.csproj`; `jq .dependencies package.json` per Node project; the `require` block of each Go `go.mod` |
| Existing endpoints | `launchSettings.json`, `next.config.js`, `vite.config.ts`, `apphost.mts`, `apphost.go` |
| Existing AppHost references | `apphost.cs` / `Program.cs` / `apphost.go` / current `apphost.mts` / legacy `apphost.ts` — what's already wired? |

### Significant dependency inventory

Inventory application-level dependencies that materially affect features, data,
authentication, messaging, or streaming, whether local or remote. Do not enumerate
every request, SDK-internal endpoint, or transitive package. Package presence alone
does not prove an active dependency; find its consumer. Keep local runnable services
in the existing `services`/resource graph, using `serviceId` mappings and
`serviceTreatments` for unmapped services. The external dependency disposition and
payload flow below applies only to separately operated or provider-managed
dependencies, not AppHost-launched local services.

For each significant external dependency, use only these
`load_discovery.externalDependencies` fields:

| Field | Inventory evidence |
|-------|--------------------|
| `id` | Stable, unique dependency identifier |
| `name` | Human-readable dependency name |
| `type` | Discovered dependency kind, such as HTTPS API, WebSocket stream, or SDK-selected storage |
| `purpose` | Feature and consumers |
| `configurationKeys` | Array of every configuration key name the dependency reads, including credential keys and each fallback source (an environment variable and a settings-file key are separate entries), never values |
| `source` | Consuming file and symbol (function, class, or method) plus configuration file/line or setup-document locations supporting the inventory |
| `lifecycleOwner` | Separately operated or provider-managed, with client/SDK ownership of authentication, transport and recovery |
| `endpointSelection` | Explicit configured address versus dynamic SDK selection, with selection inputs such as region or account; say plainly when no URL is configured |

`id`, `name`, and `type` are required strings. The remaining fields are optional
strings except `configurationKeys`. Keep evidence in `source`, not an invented
`evidence` field. Discuss uncertainty in chat. Agreed deferred questions belong in
the treatment's `unresolved` field, not the discovery payload.
Never copy secret values, connection strings, tokens, or authenticated URLs into
the inventory, proposal, chat, or canvas. Do not invent a stable URL for an
SDK-selected endpoint or infer a health endpoint from an API URL.

The key inventory is exhaustive in both the canvas payload and the chat fallback.
For each dependency, name the consuming symbol (for example, `upload_report()` in
`worker/storage.py`) and state its endpoint selection, then list every key it
reads (endpoint, region, credential, certificate or transport, and retry settings)
with its source location. When code
falls back from one source to another, such as an environment variable then a
settings-file key, list each source in precedence order. Redact credentials by
naming the key and location and withholding the value (for example,
`apiToken` in `settings.json:3`, value withheld). Omitting a credential key is
not redaction; it hides evidence the user needs to confirm the proposal.

A local-process-only AppHost can be correct. It is not permission to silently omit
remote dependencies: explain the inventory and exclusions, and clarify material
scope in chat before confirmation. If evidence is insufficient, ask or agree to
defer the investigation rather than fabricate an endpoint or resource.

### Choose a disposition and canvas treatment

Apply the [external modeling policy](apphost-wiring.md#external-dependency-modeling).
Importance alone neither requires nor rules out `AddExternalService`. Record each
disposition with the canvas treatment it maps to; the disposition is the evidence-backed
rationale, not a separate status.

| Disposition (rationale) | Canvas treatment | Evidence-backed rationale to present |
|-------------------------|------------------|--------------------------------------|
| **Proposed resource** | `externalDependencyId` mapping | Name the concrete benefit: descriptive-only dashboard visibility, a consumer that understands discovery, deliberate endpoint wiring, or meaningful opt-in diagnostics. State what ownership and behavior remain unchanged, and that a descriptive-only entry does not prove availability or health. |
| **Retained configuration/SDK ownership** | `not-modeled`; `reason` names what keeps ownership | Explain why existing configuration or SDK-selected endpoints/authentication/transport/recovery are more accurate, citing the concrete evidence (for example, the region, CA bundle, and retry settings the client reads); an optional URL parameter is still configuration, not a service. |
| **Outside the agreed scope** | `not-modeled`; `reason` names the agreed scope boundary | Cite the scope decision from chat that excludes it (for example, a separately owned feature or environment). |
| **Agreed deferred investigation** | `deferred`; `reason` plus `unresolved` (the missing evidence or open question) | State the missing evidence, the question to resolve, and the user's agreement to defer. |
| (none supplied) | `not-assessed` | Shown by the canvas when no mapping or treatment exists. The canvas still allows confirmation; a confirmed `not-assessed` item is unassessed, not approved. |

Before asking for confirmation, supply a mapping or a treatment with a rationale tied to
evidence for every significant discovered external dependency; out-of-scope dependencies
are `not-modeled`, never left `not-assessed`. If the user confirms while items remain
`not-assessed` in `get_confirmation.externalDependencies`, carry them forward as
unassessed, do not model or wire them, and follow up in chat. Resolve material scope and behavior
questions in chat first (including whether a resource is descriptive-only, whether
configuration moves, and whether diagnostics or startup behavior changes).

### Send the canvas payload

Keep this accounting separate from the runnable resource graph:

- If the canvas host is unavailable, present the same external inventory, resource
  mappings, treatments, reasons, and unresolved questions with the proposal in chat.
  Label each dependency with the canvas fields (Purpose, Configuration keys,
  Source with the consuming symbol, Lifecycle owner, Endpoint selection), add
  Preserved behavior (authentication, transport and certificates, retries,
  recovery), then give its disposition. Do not drop a field because it seems
  obvious, and give out-of-scope or not-modeled dependencies the full inventory too.
  Obtain explicit user confirmation before implementation; do not fabricate a
  `get_confirmation` result or bypass an available canvas's approval boundary.
- Send discovered external APIs, WebSocket streams, and SDK-selected endpoints through
  `load_discovery.externalDependencies`. Do not put external dependencies in runnable
  `services` or fabricate resource types/edges to make the accounting fit. Use the
  action schemas for fields; supply configuration key names and evidence, never
  secret values or authenticated URLs.
- Map proposal resources with `externalDependencyId`, not `serviceId`.
- For unmapped dependencies, pass `set_proposal.externalDependencyTreatments`:
  `not-modeled` with a `reason`, or `deferred` with a `reason` and `unresolved`.
  Keep only the rationale discussion in chat.
- Do not invent dependencies or placeholder endpoints. A descriptive-only
  `AddExternalService` entry for a real, evidenced dependency with an explicit,
  safe endpoint can provide useful dashboard visibility without changing
  configuration, SDK/authentication, health checks, or startup behavior. Preserve
  existing behavior and ownership unless the user explicitly agrees to a change.
- Carry `get_confirmation.externalDependencies`, including its `resourceMappings`
  and decisions, into implementation. A `mapped` treatment alone does not approve
  wiring: implement only resource mappings with `include: true` and no
  `removed: true`. Excluded or removed mappings remain `mapped` for accounting.
  Do not recreate or wire them. Honor `not-modeled` and `deferred` decisions, and
  do not wire `not-assessed` dependencies. Report outstanding items at
  [hand-off](validation.md#hand-off-criteria).
  Omitting inventory or treatments preserves them within the current run.
  Explicit empty arrays clear them.

## Heuristics

| Signal | Suggest |
|--------|---------|
| `.csproj` references `Microsoft.AspNetCore.App` | API project → `AddProject` + `WithExternalHttpEndpoints()` if user-facing |
| `.csproj` references `Microsoft.NET.Sdk.Worker` | Background worker → `AddProject`, no external endpoints |
| `package.json` has `"next"` dependency | `AddNextJsApp` — confirm `next.config.js` has `output: 'standalone'` |
| `package.json` has `"vite"` + SPA bundle | `AddViteApp` + `PublishAsStaticWebsite(apiPath, apiTarget)` |
| `package.json` has `"vite"` + `.output/server/index.mjs` (TanStack/SvelteKit) | `AddViteApp` (dev) + `PublishAsNodeServer` (publish) |
| `package.json` has Remix / Astro / Nitro Next | `PublishAsPackageScript` |
| JS workspace (root `workspaces` or `pnpm-workspace.yaml`) where a runnable workspace package depends on a sibling package whose JS runtime entry (`exports`/`main` or actual runtime resolution, not a declaration-only `types` hint) points at `dist/` (skip if consumers load source directly or a dev pipeline like Turbo already builds it) | Propose a run-mode `shared-build` resource + `WaitForCompletion` on each consumer and check for an incremental `tsc` build; keep proposal-only until confirmation (canvas or chat fallback). See [shared library packages](javascript-apps.md#shared-library-packages-in-monorepos) |
| `pyproject.toml` with FastAPI/Flask | `AddPythonApp` (or model under TS AppHost) |
| `go.mod` with a `main` package (a Go service, not the AppHost's own `go.mod`) | `AddGoApp` (`aspire add go`): preview from 13.4, stable from 17.0; on 13.x require approval and an explicit compatible preview version. |
| Runnable Maven or Gradle app, or a prebuilt executable JAR | Discover `Aspire.Hosting.Java`; choose the framework, build-tool, or JAR path from the launch evidence. |
| Cargo workspace member or package with a runnable bin | Discover `Aspire.Hosting.Rust`; retain a deliberately chosen Bacon workflow. |
| `Program.cs` reads `ConnectionStrings:Postgres*` / DI calls `AddNpgsql*` | `AddPostgres('pg').AddDatabase('appdb')` + `WithReference` |
| `Program.cs` calls `AddStackExchangeRedisCache` | `AddRedis('cache')` + `WithReference` |
| MongoClient / `MongoDB.Driver` | `AddMongoDB('mongo')` |
| Code refs `RabbitMQ.Client` / `IConnection` | `AddRabbitMQ('mq')` (v7 client — pub/sub tracing) |
| Code refs `Microsoft.Azure.Cosmos` | `AddAzureCosmosDB('cosmos')` |
| Code refs `Azure.Messaging.ServiceBus` | `AddAzureServiceBus('sb')` |
| Frontend hardcodes `http://localhost:5000` | Replace with service discovery: `endpoint.url` (TS) or `WithReference(api)` |

## Integration Catalog

The tables show C# and TypeScript shapes; Go AppHost method names come from the generated SDK (see [go-authoring.md](go-authoring.md)).

### Java and Rust services

| Service | C# | TypeScript | Package |
|---------|----|------------|---------|
| Spring Boot or Quarkus | `AddSpringBootApp` or `AddQuarkusApp` | `addSpringBootApp` or `addQuarkusApp` | `Aspire.Hosting.Java` |
| Plain Java or prebuilt JAR | `AddJavaApp` (JAR overload when applicable) | `addJavaApp` or `addJavaAppWithJar` | `Aspire.Hosting.Java` |
| Rust Cargo binary | `AddRustApp` | `addRustApp` | `Aspire.Hosting.Rust` |

Use the [Java and Rust version and approval rules](apphost-wiring.md#java-and-rust-apps)
before proposing a package addition or a fallback.

### Datastores

| Service | C# integration | TS integration | Notes |
|---------|----------------|----------------|-------|
| Postgres | `AddPostgres("pg").AddDatabase("appdb")` | `addPostgres('pg').addDatabase('appdb')` | Npgsql metrics align to .NET 10 |
| SQL Server | `AddSqlServer("sql").AddDatabase("appdb")` | `addSqlServer('sql').addDatabase('appdb')` | Container-backed locally |
| MySQL | `AddMySql("my").AddDatabase("appdb")` | `addMySql('my').addDatabase('appdb')` | |
| MongoDB | `AddMongoDB("mongo").AddDatabase("app")` | `addMongoDB('mongo').addDatabase('app')` | |
| Redis | `AddRedis("cache")` | `addRedis('cache')` | |
| Azure Cache for Redis | `AddAzureRedis("cache")` | `addAzureRedis('cache')` | `Aspire.Microsoft.Azure.StackExchangeRedis` is GA |
| Cosmos DB | `AddAzureCosmosDB("cosmos")` | `addAzureCosmosDB('cosmos')` | |
| Azure SQL | `AddAzureSqlServer("sql")` | `addAzureSqlServer('sql')` | |
| Azure Storage | `AddAzureStorage("storage")` | `addAzureStorage('storage')` | |

### Messaging

| Service | C# | TS | Notes |
|---------|----|----|-------|
| RabbitMQ | `AddRabbitMQ("mq")` | `addRabbitMQ('mq')` | v7 client, OTel pub/sub tracing |
| Azure Service Bus | `AddAzureServiceBus("sb")` | `addAzureServiceBus('sb')` | |
| Kafka | `AddKafka("kafka")` | `addKafka('kafka')` | |
| Azure Event Hubs | `AddAzureEventHubs("eh")` | `addAzureEventHubs('eh')` | |
| Durable Task Scheduler | `AddDurableTaskScheduler(...)` | n/a | Experimental: `ASPIREDURABLETASK001` |

### Frontends (JS/TS)

| Pattern | Add | Publish |
|---------|-----|---------|
| Next.js (SSR or static) | `AddNextJsApp("web", "./web")` | Auto — Next.js standalone (set `output: 'standalone'` in `next.config.js`) |
| Vite SPA | `AddViteApp("web", "./web")` | `PublishAsStaticWebsite(apiPath: "/api", apiTarget: api)` |
| Vite + TanStack/SvelteKit (SSR via Node) | `AddViteApp("web", "./web")` | `PublishAsNodeServer(entryPoint: ".output/server/index.mjs", outputPath: ".output")` |
| Remix / Astro SSR / Nitro | `AddNodeApp` or `AddViteApp` | `PublishAsPackageScript(scriptName: "start")` |
| Plain Node | `AddNodeApp("api", "./api", "server.js")` | `PublishAsNodeServer` |

Bun, Yarn, and pnpm are first-class in TS AppHosts (npm remains the default).

### Go services

| Pattern | Add |
|---------|-----|
| Go module with a `main` package, preview from 13.4 / stable from 17.0 | `AddGoApp("api", "./api")` after `aspire add go` (TS: `addGoApp('api', '../api')`; Go AppHost: `builder.AddGoApp("api", "./api")`). On 13.x, get approval and select a compatible preview with `--version`. |

### AI / Foundry

| Pattern | API |
|---------|-----|
| Azure AI Foundry Prompt Agent | `AddPromptAgent(...)` (replaces non-functional `AddAndPublishPromptAgent`) |
| Predefined Foundry models in TS | `[AspireValue]` + catalogs like `FoundryModels.OpenAI.Gpt41Mini` |

### Compute environments (binding)

| Target | API |
|--------|-----|
| Azure Container Apps | `AddAzureContainerAppEnvironment("aca")` |
| Azure App Service | `AddAzureAppServiceEnvironment("appsvc")` |
| Azure Kubernetes Service | `AddAzureKubernetesEnvironment("aks").WithSystemNodePool(...)` |
| Plain Kubernetes | `AddKubernetesEnvironment("k8s")` (Helm-based) |
| Docker Compose | `AddDockerComposeEnvironment("compose")` |

Bind a resource: `.WithComputeEnvironment(env)`. **Required** when multiple
environments are declared.

## Proposal Template

When presenting the proposed graph to the user, structure it as:

```
SCAN RESULTS
  Projects: Api (csproj), worker (Python)
  Frontends: web (Next.js)
  Local infrastructure: Postgres (compose), Redis (compose)
  External dependencies: catalog HTTPS API, event WebSocket, regional storage SDK
  Connection strings hardcoded in: Api/appsettings.Development.json

PROPOSED RESOURCE GRAPH
  - pg (Postgres)
    - appdb (database)
  - cache (Redis)
  - api (Project) → references pg, cache; waits for both; external HTTP
  - worker (Python) → references pg
  - web (Next.js) → references api; waits for api; WithBrowserLogs
  - catalog (ExternalService) → descriptive-only, with no references, checks or waits

DEPENDENCY DISPOSITIONS (every key and source location, never secret values)
  - catalog
    Purpose: product lookup for api
    Configuration keys: Catalog:BaseUrl; CATALOG_API_KEY, falling back to
      Catalog:ApiKey (value withheld)
    Source: CatalogClient.GetItemsAsync in Api/CatalogClient.cs, which reads
      CATALOG_API_KEY at line 18; Catalog:BaseUrl and Catalog:ApiKey at
      Api/appsettings.json:4-5
    Lifecycle owner: provider-operated
    Endpoint selection: explicit configured HTTPS address
    Preserved behavior: API key auth and client retries stay in CatalogClient
    Proposed resource: externalDependencyId=catalog maps to catalog ExternalService
      for descriptive-only visibility, with no references, checks or waits.
  - events
    Purpose: updates for worker
    Configuration keys: EVENTS_URL; EVENTS_TOKEN (value withheld)
    Source: subscribe() in worker/stream.py:9-12 reads both keys; EVENTS_URL is
      documented in docs/setup.md
    Lifecycle owner: provider-operated
    Endpoint selection: explicit configured WSS address
    Preserved behavior: token auth and SDK reconnect
    not-modeled: retain configuration and SDK recovery, with no HTTP health check
      or startup gate.
  - storage
    Purpose: archival for worker
    Configuration keys: STORAGE_REGION; STORAGE_TLS_CERT_FILE (certificate path)
    Source: upload_report() in worker/storage.py:7-11 reads both keys; both are
      documented in docs/setup.md
    Lifecycle owner: provider-managed
    Endpoint selection: dynamic; no URL is configured, and the SDK selects the
      regional endpoint from STORAGE_REGION
    Preserved behavior: SDK authentication, the certificate file, and SDK retries
    not-modeled: retain SDK endpoint selection, authentication, transport and retries.

QUESTIONS BEFORE I EDIT
  1. Replace appsettings Postgres connection string with Aspire service discovery? [Y/n]
  2. Mark Api's /admin endpoint as ExcludeReferenceEndpoint? [Y/n]
  3. Bind everything to a default compute environment, or wait for deploy? [skip/aca/aks]
  4. Is catalog visibility useful without moving the application's config? If it needs
     a separate AppHost URL parameter, do you agree to maintain that second setting?
```

Resolve these questions and complete the external dependency dispositions and
treatments in the canvas (or chat fallback), then wait for confirmation before editing. The external dependencies
above are not runnable services.
