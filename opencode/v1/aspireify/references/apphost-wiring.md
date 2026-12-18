# AppHost wiring and API lookup reference

Use this reference when writing Step 5 (Wire up the AppHost) or when you need to look up Aspire APIs, integration packages, or wiring patterns.

> **⚠️ Always look up APIs before writing code.** Do not guess builder method names or parameter shapes. Use `aspire docs search "<topic>"` and `aspire docs get "<slug>"` for documented patterns, then `aspire docs api search "<query>" --language csharp|typescript|go` (`go` needs the 17.0 CLI) and `aspire docs api get "<id>"` to confirm the exact reference entry for the API you are about to call.

## Looking up APIs and integrations

Before writing AppHost code for an unfamiliar resource type or integration, **always** look it up. **Do not assume APIs exist or guess their shapes** — Aspire has many resource types with specific overloads.

### Tiered preference for modeling resources

#### Tier 1: First-party Aspire hosting packages (always prefer)

Packages named `Aspire.Hosting.*` are maintained by the Aspire team. Check availability and stability for the selected AppHost release. Examples:

| Package | Unlocks |
|---------|---------|
| `Aspire.Hosting.Python` | `AddPythonApp()`, `AddUvicornApp()` |
| `Aspire.Hosting.JavaScript` | `AddJavaScriptApp()`, `AddNodeApp()`, `AddViteApp()`, `.WithYarn()`, `.WithPnpm()` |
| `Aspire.Hosting.Go` | `AddGoApp()`, `.WithModTidy()` |
| `Aspire.Hosting.Java` | `AddSpringBootApp()`, `AddQuarkusApp()`, `AddJavaApp()`, `AddJavaContainer()` |
| `Aspire.Hosting.Rust` | `AddRustApp()`, `WithCargoFeatures()`, `WithCargoArgs()` |
| `Aspire.Hosting.PostgreSQL` | `AddPostgres()`, `AddDatabase()` |
| `Aspire.Hosting.Redis` | `AddRedis()` |

**Go apps:** use first-party `Aspire.Hosting.Go` (`AddGoApp`). It was introduced as preview in 13.4; its first stable package ships with 17.0. On 13.x, discover a compatible preview and get approval before `aspire add go --version <compatible-preview-version>`; do not imply that `Aspire.Hosting.Go` has a stable 13.x version.

#### Tier 2: Raw fallbacks (last resort)

`AddExecutable()`, `AddDockerfile()`, `AddContainer()` — use when no compatible
Tier 1 integration is available or approved, or when the setup is too custom for
a typed integration. Preserve existing working integrations unless the user
explicitly approves a migration.

### How to discover available packages

```bash
# Search for documentation on a topic
aspire docs search "redis"
aspire docs search "golang"
aspire docs search "python uvicorn"

# Get a specific doc page by slug (returned from search results)
aspire docs get "set-up-redis-in-the-apphost"
aspire docs get "set-up-go-apps-in-the-apphost"

# Find the exact C# / TypeScript API reference entry for a builder method
aspire docs api search "AddRedis" --language csharp
aspire docs api search "AddViteApp" --language typescript
aspire docs api get "<id-from-api-search>"

# List or search available integrations before mutating the AppHost
aspire integration list --format Json
aspire integration search postgres --format Json
```

Use `aspire docs search` / `aspire docs get` to find the right builder methods, configuration options, and patterns. Use `aspire docs api search` / `aspire docs api get` when you need the exact reference entry (parameter shapes, return types, overloads) for the API you are about to call. Use `aspire integration list` and `aspire integration search <query>` to discover packages you might not have known about.

**Don't invent APIs** — if docs search and integration list don't return it, it doesn't exist. Fall back to Tier 2 and note the limitation to the user. **API shapes differ between C#, TypeScript, and Go** — always check the correct language docs. For Go, if the API search finds nothing, check the generated SDK (see `go-authoring.md`) before concluding an API is missing.

## Package compatibility and interaction rules

Before changing an existing AppHost, verify that its SDK and every `Aspire.Hosting.*`
package use the same release family. Do not mix incompatible package versions.

| Area | Current rule |
|------|--------------|
| Hosting callback services | Use `context.Services` in C#. In TypeScript, get the Interaction Service with `await context.services().getInteractionService()`. `ServiceProvider` is obsolete. |
| External connection string | Use `AddConnectionString` / `addConnectionString`; do not generate obsolete `PublishAsConnectionString`. |
| Command input | Prefer `CommandOptions.Arguments`; values become dashboard fields and CLI `--<name>` options. |
| Direct interaction prompt | Check `IInteractionService.IsAvailable` (or TS equivalent) and provide a noninteractive path before prompting. |
| File upload / progress | File inputs are stable; progress dialogs remain experimental under `ASPIREINTERACTION001`. |
| Interactive terminal | Invoke `aspire-terminals` for `WithTerminal`, auxiliary dock/dialog/headless processes, terminal prompts, REPLs and automation. |
| AI integration | Migrate deprecated `Aspire.Hosting.GitHub.Models` usage to Azure AI Foundry. |
| Existing .NET project by path | `AddDotnetProject` lives in `Aspire.Hosting.Dotnet`: experimental on 13.5 (`ASPIREDOTNETPROJECT001`), a preview package on 13.6 and stable from 17.0. See [Experimental C# APIs](#experimental-c-apis-used-in-these-examples) for 17.0 wiring. |
| Dev tunnel region | Use normalized names such as `DevTunnelRegion.UKSouth` and `SoutheastAsia`. |

For all 13.5 breaking changes and patch caveats, see
[aspire-13-5-breaking-changes.md](https://github.com/microsoft/aspire-skills/blob/main/skills/aspire/references/aspire-13-5-breaking-changes.md).

### Check what integrations auto-manage

Before modeling environment variables, passwords, ports, or volumes for a typed integration, **check the docs to see what the integration handles automatically**. Many typed integrations auto-generate passwords, manage ports dynamically, and handle volumes — duplicating this config causes errors or conflicts.

```bash
# Check what AddPostgres manages automatically
aspire docs get "connect-to-postgresql" --section "Connection properties"

# Check what AddSqlServer manages
aspire docs get "connect-to-sql-server" --section "Connection properties"
```

Look for the **"Connection properties"** section — it lists what the integration injects into consuming services. If it lists `Password`, `Host`, `Port` — the integration manages those. Do not create `AddParameter()` for values the integration already handles.

Common auto-managed values (do NOT model these manually):

| Integration | Auto-managed |
|-------------|-------------|
| `AddPostgres()` | Password, host, port, connection string |
| `AddSqlServer()` | SA password, host, port, connection string |
| `AddRedis()` | Connection string, port |
| `AddMySql()` | Root password, host, port, connection string |
| `AddRabbitMQ()` | Username, password, host, port, connection string |
| `AddMongoDB()` | Connection string, port |

To add an integration package (which unlocks typed builder methods):

```bash
# First-party
aspire add redis
aspire add python
aspire add javascript
aspire add go
```

After adding, run `aspire restore` (TypeScript or Go) or `dotnet restore` (C#) to update available APIs, then check what methods are now available.

Prefer a compatible, approved typed integration over raw `AddExecutable`/`AddContainer`.
Check which parts of working directories, port injection, health checks, and
dashboard integration the package manages.

### Java and Rust apps

`Aspire.Hosting.Java` and `Aspire.Hosting.Rust` first shipped as preview packages in
Aspire 13.6 and remain preview in 17.0. Before suggesting a fallback, search
`aspire integration search java` or `aspire integration search rust` for the
target AppHost. Use `--apphost` if supported for channel-aware discovery, and
check the AppHost's selected Aspire version and configured package sources for a
compatible package. The installed CLI version and the package version in current
online examples need not match the AppHost.

When discovery finds a compatible first-party preview package for the target
AppHost, recommend it as the primary option in the proposal with its exact
compatible version for user approval; a default `"channel": "stable"` setting in
`aspire.config.json` does not by itself rule out proposing an explicit preview
package version. Once approved, add it with
`aspire add java --version <compatible-preview-version>` or
`aspire add rust --version <compatible-preview-version>` against the selected
AppHost, then restore and check its actual API. Don't upgrade the AppHost or switch
its channel to obtain a package. Fall back to keeping working wiring or proposing a
compatible raw fallback for a new resource only when no compatible first-party
package exists (such as on an older AppHost) or the user declines preview packages
or requires stable-only packages.

- **Java:** Use `AddSpringBootApp` or `AddQuarkusApp` when the framework is known,
  or `AddJavaApp` for plain Java. Use the project's Maven or Gradle build evidence
  and wrapper, not a hard-coded global tool; use `WithWrapperPath` only when the
  wrapper path needs an override. For a prebuilt executable JAR, C# uses
  `AddJavaApp("worker", "../worker", "target/worker.jar")`; TypeScript uses
  `await builder.addJavaAppWithJar("worker", "../worker", "target/worker.jar", [])`.
  The JAR path is relative to the app directory. See the [Java AppHost guide](https://aspire.dev/integrations/frameworks/java/java-host/)
  for build/run overrides and container images. Keep a working Toolkit Java
  integration unless migration is approved; the two packages expose overlapping APIs.
- **Rust:** Use `AddRustApp("worker", "../worker")` or
  `await builder.addRustApp("worker", "../worker")`. Select a workspace member or
  binary with `WithCargoPackage` / `WithCargoBinTarget` when needed. Use
  `WithCargoArgs("--no-default-features")` in C# or
  `await worker.withCargoArgs(["--no-default-features"])` in TypeScript for Cargo
  flags. Pass arguments for the running program to `WithArgs` / `withArgs`
  without the `--` separator; Aspire inserts it. The C# Cargo callback overloads
  aren't exported to TypeScript. For custom build/runtime images, keep the Cargo
  target, libc/ABI, and build-image linker compatible with the runtime image.
  Preserve existing `AddBaconApp` wiring: Bacon is Toolkit-only, not an option of
  first-party `AddRustApp`. See the [Rust AppHost guide](https://aspire.dev/integrations/frameworks/rust/rust-host/)
  for publishing and the explicit migration/coexistence options.

### Experimental C# APIs used in these examples

In Aspire 13.6, two C# APIs used below are experimental. A C# AppHost that calls them
fails to build with an `error` until the diagnostic is suppressed:

| API | Diagnostic |
|-----|------------|
| `AddCSharpApp(...)` | `ASPIRECSHARPAPPS001` |
| `WithHttpsDeveloperCertificate()` | `ASPIRECERTIFICATES001` |

Suppress only the IDs the AppHost actually uses. In a file-based `apphost.cs`, put the
pragma after the `#:` directives:

```csharp
#pragma warning disable ASPIRECSHARPAPPS001, ASPIRECERTIFICATES001
```

In a project-based AppHost, add the IDs to the AppHost `.csproj` instead:

```xml
<NoWarn>$(NoWarn);ASPIRECSHARPAPPS001;ASPIRECERTIFICATES001</NoWarn>
```

If the AppHost project already sets `<NoWarn>`, append the IDs to that value. Keep
`$(NoWarn)` and the existing IDs, because dropping them brings back the diagnostics they
suppressed.

TypeScript AppHosts need neither. If a build reports a different `ASPIRE...` diagnostic,
confirm it with `aspire docs api get` before suppressing it.

**Aspire 17.0 and later.** Check the AppHost's Aspire version from its SDK or package
reference before wiring a .NET service. Read `Aspire.AppHost.Sdk` when the AppHost
declares that SDK. A migrated C# AppHost using `Microsoft.NET.Sdk` may instead identify
its Aspire version through the `Aspire.Hosting.AppHost` package reference.

- `AddCSharpApp` is obsolete starting in 17.0 rather than experimental. Calls report the CS0618
  warning, so `ASPIRECSHARPAPPS001` no longer applies.
- For a new .NET service in a 17.0 or later AppHost, run
  `aspire add Aspire.Hosting.Dotnet` and use `builder.AddDotnetProject("api", "../src/Api")`.
  The path can be a project file, a directory with exactly one project, or a file-based
  `.cs` app. The 17.0 SDK doesn't reference `Aspire.Hosting.Dotnet` implicitly. If you
  can't run `aspire add`, for example when asked not to run commands, put the reference in
  the AppHost code you show (a command alone adds nothing):
  `#:package Aspire.Hosting.Dotnet@<AppHost SDK version>` after the `#:sdk` directive in
  a file-based `apphost.cs`, with the actual version, or a `PackageReference` in a
  project-based AppHost. The other examples here use `AddCSharpApp` because it is the 13.6 API.
- Don't migrate existing `AddCSharpApp` or `AddProject` calls unless the user asks. For a
  requested migration, use the `aspire-project-v2-migration` skill.
- `WithHttpsDeveloperCertificate()` is still experimental in 17.0, so keep the
  `ASPIRECERTIFICATES001` suppression.

## Service communication: `WithReference` vs `WithEnvironment`

**`WithReference()`** is the primary way to connect services. It does two things:

1. Injects the referenced resource's connection information (connection string or URL) into the consuming service
2. Enables Aspire service discovery — .NET services can resolve the referenced resource by name

```csharp
// C#: api gets the database connection string injected automatically
var db = builder.AddPostgres("pg").AddDatabase("mydb");
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithReference(db);

// C#: frontend gets service discovery URL for api
var frontend = builder.AddCSharpApp("web", "../src/Web")
    .WithReference(api);
```

```typescript
// TypeScript equivalent
const db = await builder.addPostgres("pg").addDatabase("mydb");
const api = await builder.addCSharpApp("api", "./src/Api")
    .withReference(db);
```

**How services consume references**: Services receive connection info as environment variables. The naming convention is:
- Connection strings: `ConnectionStrings__<resourceName>` (e.g., `ConnectionStrings__mydb=Host=...`)
- Service URLs: `services__<resourceName>__<endpointName>__0` (e.g., `services__api__http__0=http://localhost:5123`)

`WithReference` does not automatically configure arbitrary SDK options or make a
client consume service discovery. Check the actual consumer: it may require its
existing configuration key via `WithEnvironment`, a supported client integration,
or no AppHost wiring at all. Do not replace SDK clients or their HTTP transports
just to consume a reference.

**`WithEnvironment()`** injects raw environment variables. Use this for custom config that isn't a service reference:

```csharp
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithEnvironment("FEATURE_FLAG_X", "true")
    .WithEnvironment("API_KEY", someParameter);
```

**When to use which:**
- Connecting service A to service B or a database/cache/queue → `WithReference()`
- Passing configuration values, feature flags, API keys → `WithEnvironment()`
- Never manually construct connection strings with `WithEnvironment()` when `WithReference()` would work

## External dependency modeling

Use the [significant dependency inventory](scan-and-propose.md#significant-dependency-inventory)
before choosing a resource. An external HTTPS API, WebSocket stream, or SDK-selected
service remains significant even when Aspire does not own its lifecycle.

### When `AddExternalService` adds value

`AddExternalService` represents a separately operated service; it does not launch,
provision, authenticate to, or take ownership of that service. Propose it when there
is an evidence-backed benefit:

- **Descriptive-only visibility:** a useful named dashboard entry for an explicit,
  safe endpoint. Consumers may retain their existing configuration and SDKs; no
  `WithReference`, configuration migration, probe, or startup wait is required.
  Say clearly that this is a description, not verified reachability or health.
- **Endpoint wiring:** a consumer already understands Aspire service discovery, or
  an agreed `WithEnvironment` mapping supplies the exact key the client reads.
  Preserve the existing client and establish that the address is compatible.
- **Meaningful diagnostics:** an actual supported health contract exists and the
  user opts in; a dashboard URL by itself is not a diagnostic check.

Retain configuration/SDK ownership when the SDK discovers endpoints dynamically,
or a single resource URL would misrepresent account/region selection, failover,
authentication or transport behavior. Do not invent a representative endpoint.
An explicit WebSocket URL is a candidate for descriptive-only visibility only
after API lookup confirms that the installed version accepts its URI scheme.
It is not an HTTP probe target. Importance alone is not a reason to add or reject a resource.

### Endpoint parameters are not service resources

`AddParameter` can hold an endpoint value; it does not describe the service itself.
Creating a URL parameter, or a secret parameter for a token, does not create an
`ExternalServiceResource`. Likewise, adding an external resource does not require
moving existing configuration or credentials into AppHost parameters.

C# alternatives below assume the application already reads `Catalog:BaseUrl` and
`api` is its existing AppHost resource. Choose one after agreement; do not combine
all three:

```csharp
// Configuration only; no external service resource.
var catalogUrl = builder.AddParameter("catalog-url");
api.WithEnvironment("Catalog__BaseUrl", catalogUrl);
```

```csharp
// Descriptive-only; the application keeps its existing configuration and SDK.
var catalogUrl = builder.AddParameter("catalog-url");
builder.AddExternalService("catalog", catalogUrl);
```

```csharp
// Deliberate wiring to an existing configuration key, not arbitrary SDK options.
var catalogUrl = builder.AddParameter("catalog-url");
var catalog = builder.AddExternalService("catalog", catalogUrl);
api.WithEnvironment("Catalog__BaseUrl", catalog);
```

`AddParameter("catalog-url")` reads AppHost configuration, not the
application's existing `Catalog:BaseUrl`. In the descriptive-only example the
application keeps its setting, so supplying the parameter creates a second URL
setting that can drift. Explain this duplication and obtain agreement to maintain
it, or use an existing shared configuration source that both hosts can consume.
Do not claim the parameter automatically reuses the application's setting.

Only use credential-free URLs for external resources: dashboard
URLs are visible, and making a parameter secret does not make a rendered URL safe.
Use API lookup to verify URL/parameter overloads and URI restrictions for the
installed version and language, including `ws://`/`wss://` support and the
`WithEnvironment(name, externalService)` value type. Do not strip required signed query parameters to
force a fit; retain the client's configuration instead. Do not assume identical
overloads when translating examples to TypeScript or Go.

### Preserve client behavior and opt in to diagnostics

Preserve SDK-owned authentication, credential providers, endpoint discovery,
protected HTTP transports (TLS, certificates, proxies and signing), retry policies,
stream reconnect/resubscription, failover and recovery semantics. Do not replace
them with a generic client, hardcoded URL, or plain transport for easier wiring.
Resolve any material behavior change with the user in chat before confirmation.

Do not add `WithHttpHealthCheck` to `ws://` or `wss://` URLs, invent `/health` paths,
or treat the WebSocket handshake as HTTP readiness. An HTTP(S) probe must use an
evidence-backed, safe, authorized endpoint with known status semantics; account
for authentication, rate limits, side effects, and reachability from the AppHost.
The built-in external HTTP probe is a separate HTTP client, not the SDK's protected
transport or auth pipeline. Retain SDK diagnostics or defer checks if those
requirements cannot be met accurately.

External-service startup gates are **off by default**. Do not add `WaitFor` merely
because a dependency is important or referenced. Only propose a gate after
establishing a meaningful readiness contract and explicit agreement; a
descriptive-only resource's state does not prove availability.

## Endpoints and ports

**Prefer HTTPS by default.** Use `WithHttpsEndpoint()` for all services and fall back to `WithHttpEndpoint()` only if HTTPS doesn't work for that resource.

**Prefer Aspire-managed ports by default.** For most local development scenarios, let Aspire assign the port and inject it into the service. This avoids port collisions, makes multiple AppHosts easier to run side-by-side, and keeps cross-service wiring flexible.

**Ask before pinning a fixed port.** If the repo already uses a hardcoded port, do **not** silently preserve it just because it exists. Ask whether that port is actually required. Good reasons to keep a fixed port include:

- OAuth/callback URLs or external webhooks that expect a stable local address
- Browser extensions or desktop/mobile clients that are already hardcoded to a specific port
- Repo docs, scripts, or test tooling that explicitly depend on that exact port

If none of those apply, steer the user toward managed ports.

**`WithHttpsEndpoint()`** — expose an HTTPS endpoint. For services that serve traffic:

```csharp
// Let Aspire assign a random port (recommended for most cases)
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithHttpsEndpoint();

// Use a specific port only when the user confirms it is required
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithHttpsEndpoint(port: 5001);

// For services that read the port from an env var
var nodeApi = builder.AddJavaScriptApp("api", "../api", "start")
    .WithHttpsDeveloperCertificate()
    .WithHttpsEndpoint(env: "PORT");  // Aspire injects PORT=<assigned-port>
```

**`WithHttpsDeveloperCertificate()`** — required for JavaScript and Python apps to serve HTTPS. Configures the ASP.NET Core dev cert. .NET apps handle this automatically. In C#, this API is experimental (`ASPIRECERTIFICATES001`; see [Experimental C# APIs](#experimental-c-apis-used-in-these-examples)).

```csharp
var frontend = builder.AddViteApp("frontend", "../frontend")
    .WithHttpsDeveloperCertificate();

var pyApi = builder.AddUvicornApp("api", "../api", "app:main")
    .WithHttpsDeveloperCertificate();
```

> If `WithHttpsDeveloperCertificate()` causes issues for a resource, fall back to `WithHttpEndpoint()` and leave a comment explaining why.

**`WithHttpEndpoint()`** — fallback for HTTP when HTTPS doesn't work:

```csharp
// Use when HTTPS causes issues with a specific integration
var legacy = builder.AddJavaScriptApp("legacy", "../legacy", "start")
    .WithHttpEndpoint(env: "PORT");  // HTTP fallback
```

**`WithEndpoint()`** — expose a non-HTTP endpoint (gRPC, TCP, custom protocols):

```csharp
var grpcService = builder.AddCSharpApp("grpc", "../src/GrpcService")
    .WithEndpoint("grpc", endpoint =>
    {
        endpoint.Port = 5050;
        endpoint.UriScheme = "http";  // gRPC runs over HTTP/2; use "https" for TLS
        endpoint.Transport = "http2";
    });
```

`EndpointAnnotation.Protocol` is the socket protocol (`ProtocolType.Tcp` or `Udp`), not an
application protocol name; set the scheme and transport instead.

**`WithExternalHttpEndpoints()`** — mark a resource's HTTP endpoints as externally visible. Use this for user-facing frontends so the URL appears prominently in the dashboard:

```csharp
var frontend = builder.AddViteApp("frontend", "../frontend")
    .WithHttpsDeveloperCertificate()
    .WithHttpsEndpoint(env: "PORT")
    .WithExternalHttpEndpoints();
```

**Port injection**: Many frameworks (Express, Vite, Flask) need to know which port to listen on. Use the `env:` parameter:
- `withHttpsEndpoint({ env: "PORT" })` (TypeScript)
- `.WithHttpsEndpoint(env: "PORT")` (C#)
- `.WithHttpsEndpoint(aspire.HttpsEndpointEnv("PORT"))` (Go)

Aspire assigns a port and injects it as the specified environment variable. The service should read it and listen on that port.

**Recommended ask when a repo already hardcodes ports:**

> "I found this service pinned to port 3000 today. Unless that exact port is needed for an external callback or another hard requirement, I recommend switching it to read PORT from env and letting Aspire manage the port. That avoids collisions and makes the AppHost more portable. Should I keep 3000 or make it Aspire-managed?"

## Cross-service environment variable wiring

When a service expects a **specific env var name** for a dependency's URL (not the standard `services__` format from `WithReference`), use `WithEnvironment` with an endpoint reference — **never a hardcoded string**:

```typescript
// ✅ CORRECT — endpoint reference resolves to the actual URL at runtime
const roomEndpoint = await room.getEndpoint("http");

const frontend = await builder
    .addViteApp("frontend", "./frontend")
    .withEnvironment("VITE_APP_WS_SERVER_URL", roomEndpoint)  // EndpointReference, not a string
    .withReference(room)   // also sets up standard service discovery
    .waitFor(room);

// ❌ WRONG — hardcoded URL breaks when Aspire assigns different ports
    .withEnvironment("VITE_APP_WS_SERVER_URL", "http://localhost:3002")  // NEVER DO THIS
```

```csharp
// C# equivalent
var roomEndpoint = room.GetEndpoint("http");
var frontend = builder.AddViteApp("frontend", "../frontend")
    .WithEnvironment("VITE_APP_WS_SERVER_URL", roomEndpoint)
    .WithReference(room)
    .WaitFor(room);
```

Use `WithEnvironment(name, endpointRef)` when the consuming service reads a **specific env var name**. Use `WithReference()` when the service uses Aspire service discovery or standard connection string patterns. You can use both together.

## URL labels and dashboard niceties

Customize how endpoints appear in the Aspire dashboard:

```csharp
// Named endpoints for clarity
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithHttpsEndpoint(name: "public", port: 8443)
    .WithHttpsEndpoint(name: "internal", port: 8444);
```

For `dev.localhost` cookie isolation and config-based subdomain setup, see Step 9 in the main SKILL.md.

## Dependency ordering: `WaitFor` and `WaitForCompletion`

**`WaitFor()`** — delay starting a resource until another resource is healthy/ready:

```csharp
var db = builder.AddPostgres("pg").AddDatabase("mydb");
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithReference(db)
    .WaitFor(db);  // Don't start api until db is healthy
```

Always pair `WithReference()` with `WaitFor()` for local infrastructure dependencies
(databases, caches, queues). Local services that depend on other local services should
generally also wait for them. External dependencies are the exception: they are not
startup gates by default; follow the [external modeling policy](#external-dependency-modeling).

**`WaitForCompletion()`** — wait for a resource to run to completion (exit successfully). Use for init containers, database migrations, or seed data scripts:

```csharp
var migration = builder.AddCSharpApp("migration", "../src/MigrationRunner")
    .WithReference(db)
    .WaitFor(db);

var api = builder.AddCSharpApp("api", "../src/Api")
    .WithReference(db)
    .WaitFor(db)
    .WaitForCompletion(migration);  // Don't start until migration finishes
```

## Secrets in process arguments — avoid `WithArgs` for sensitive values

**⚠️ Never pass connection strings, passwords, or other secrets via `WithArgs()`.** Process arguments are visible in task managers, `ps` output, process inspection tools, and often end up in logs. This is a secret leakage risk.

```csharp
// ❌ WRONG — connection string visible in process arguments
var migrator = builder.AddCSharpApp("migrator", "../util/Migrator")
    .WithArgs(context =>
    {
        context.Args.Add(db.Resource.ConnectionStringExpression);
    });

// ✅ CORRECT — pass secrets via environment variables
var migrator = builder.AddCSharpApp("migrator", "../util/Migrator")
    .WithEnvironment("DB_CONNECTION_STRING", db.Resource.ConnectionStringExpression);
```

If the tool only accepts the connection string as a CLI argument (e.g., a third-party migration runner), note this limitation to the user and suggest modifying the tool to read from an environment variable or config file instead. If modification isn't possible, using `WithArgs` is acceptable as a pragmatic tradeoff — but flag it explicitly.

## Container lifetimes

By default, containers are stopped when the AppHost stops. Use **persistent lifetime** to keep containers running across restarts (useful for databases during development):

```csharp
var db = builder.AddPostgres("pg")
    .WithLifetime(ContainerLifetime.Persistent);
```

This prevents data loss when restarting the AppHost — the container stays running and the AppHost reconnects.

**TypeScript equivalent:**

```typescript
import { ContainerLifetime } from "./.aspire/modules/aspire.mjs";

const db = await builder.addPostgres("pg")
    .withLifetime(ContainerLifetime.Persistent);
```

Recommend persistent lifetime for databases and caches during local development.

**⚠️ Stale persistent volumes can cause auth failures.** Typed integrations like `AddSqlServer()`, `AddPostgres()`, `AddRedis()`, and `AddMySql()` auto-generate passwords on first run. Those passwords are stored inside the container's data volume. If the AppHost is recreated or its user-secrets are reset, Aspire generates a *new* password — but the persistent volume still has the *old* one. The symptom is repeated `Login failed` or `password authentication failed` errors in the container logs.

To fix it, choose the least destructive option the user approves:

1. **Keep the data.** If the previous password is still available (for example, the old
   `Parameters:<resource>-password` user-secret value), restore it so the AppHost matches
   the existing volume. No data is deleted.
2. **Reset only the failing resource.** Stop the AppHost through `aspire-orchestration`
   and identify its exact container and storage target.
   - For a named or anonymous Docker volume, get explicit approval naming the container
     and volume before removing only those targets (`docker rm -f <container>`, then
     `docker volume rm <volume>`). This also covers named volumes outside Aspire's
     ownership, including volumes created before the AppHost first mounted them.
   - For a bind mount, `docker volume rm` does not reset the data because it lives at a
     host path. Prefer restoring the previous password. Otherwise, verify that the
     mounted host directory is dedicated to this one resource and get explicit approval
     naming that exact path before removing the container and resetting only that
     directory's data. Do not remove or clear a parent directory.
   - If the bind-mounted directory is shared with other data, do not clear it and do not
     propose a replacement path inside it or next to it as safe, because you have not
     verified its contents. Recommend restoring the previous password, or ask the user to
     choose a new empty directory dedicated to this resource and confirm it before
     changing the mount.
3. **Reset all Aspire-owned volume data for the AppHost.**
   `aspire stop --force --volumes --apphost <filesystem-path>` removes the AppHost's
   persistent resources and every named volume Aspire created for it. In an AppHost with
   several databases or caches, that deletes their data too, not just the failing one.
   Offer it only as a broader alternative, and run it only after the user approves that
   exact AppHost and AppHost-wide data scope. It requires Aspire CLI 13.6 or later. It
   does not remove bind mounts, anonymous volumes, or pre-existing named volumes, and
   older non-bundle AppHosts may not have the ownership records it needs; see `aspire-orchestration`'s destructive-cleanup guardrails.

Then restart through `aspire-orchestration`; Aspire recreates removed containers and
volumes with a matching password. `aspire stop --force` without `--volumes` does not fix
this problem because it preserves the stale volume. Never recommend
`docker volume prune`, `docker system prune`, or an unrequested reset of other resources.
Mention these options if the user sees auth failures on persistent infrastructure
containers after recreating the AppHost or resetting its secrets.

## Explicit start (manual start)

Some resources shouldn't auto-start with the AppHost. Mark them for explicit start:

```csharp
var debugTool = builder.AddContainer("profiler", "myregistry/profiler")
    .WithLifetime(ContainerLifetime.Persistent)
    .ExcludeFromManifest()
    .WithExplicitStart();
```

The resource appears in the dashboard but stays stopped until the user manually starts it. Useful for debugging tools, admin UIs, or optional services.

## Parent resources (grouping in the dashboard)

Group related resources under a parent for a cleaner dashboard:

```csharp
var postgres = builder.AddPostgres("pg");
var ordersDb = postgres.AddDatabase("orders");
var inventoryDb = postgres.AddDatabase("inventory");
// ordersDb and inventoryDb appear nested under pg in the dashboard
```

This happens automatically for databases added to a server resource. For custom grouping of arbitrary resources, use `WithParentRelationship()`:

```csharp
var backend = builder.AddResource(new ContainerResource("backend-group"));
var api = builder.AddCSharpApp("api", "../src/Api")
    .WithParentRelationship(backend);
var worker = builder.AddCSharpApp("worker", "../src/Worker")
    .WithParentRelationship(backend);
```

Use `aspire docs search "parent relationship"` to verify the current API shape.

## Volumes and data persistence

```csharp
// Named volume (managed by Docker, persists across container recreations)
var db = builder.AddPostgres("pg")
    .WithDataVolume("pg-data");

// Bind mount (maps to a host directory)
var db = builder.AddPostgres("pg")
    .WithBindMount("./data/pg", "/var/lib/postgresql/data");
```

```typescript
const db = await builder.addPostgres("pg")
    .withDataVolume({ name: "pg-data" });
```
