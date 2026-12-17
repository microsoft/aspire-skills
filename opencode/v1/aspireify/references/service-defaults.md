# ServiceDefaults Wiring

After resources are declared in the AppHost, every service project should opt
into Aspire's defaults: **OpenTelemetry**, **health checks**, **service
discovery**, and **HTTP resilience**. This is what `Aspire.ServiceDefaults` does.

## Add the Project

`aspire init` may already have generated a `MyApp.ServiceDefaults` project. If
not, create one. The `aspire-servicedefaults` template ships in the
`Aspire.ProjectTemplates` package, not the .NET SDK. C# `aspire init` installs it, but a
TypeScript AppHost (`aspire init --language typescript`) does not, so
`dotnet new aspire-servicedefaults` fails with "No templates or subcommands found". Install
the templates that match the AppHost's Aspire version first when they are missing:

```bash
dotnet new list aspire-servicedefaults || dotnet new install Aspire.ProjectTemplates@<aspire-version>
dotnet new aspire-servicedefaults -n MyApp.ServiceDefaults
```

Then reference it from each service:

```bash
dotnet add ./src/Api/Api.csproj reference ./MyApp.ServiceDefaults/MyApp.ServiceDefaults.csproj
```

## Wire It in `Program.cs`

Each service's `Program.cs` should call `AddServiceDefaults()` and
`MapDefaultEndpoints()`:

```csharp
var builder = WebApplication.CreateBuilder(args);

builder.AddServiceDefaults();   // OTel, health checks, service discovery, HTTP resilience

// ... your services ...

var app = builder.Build();

app.MapDefaultEndpoints();      // /health and /alive endpoints

// ... your endpoints ...

app.Run();
```

## What `AddServiceDefaults()` Wires

| Concern | What |
|---------|------|
| OpenTelemetry tracing | ASP.NET Core, HttpClient, gRPC — exported via OTLP to dashboard |
| OpenTelemetry metrics | Runtime, ASP.NET Core, HttpClient — exported via OTLP |
| OpenTelemetry logging | Structured logs exported via OTLP |
| Health checks | `IHealthChecksBuilder` configured; `/health` and `/alive` endpoints |
| Service discovery | `Microsoft.Extensions.ServiceDiscovery` registered for `HttpClient` |
| HTTP resilience | Standard resilience handler on outbound `HttpClient` |

## Wire Health Checks for `WaitFor`

`AppHost`'s `.WaitFor(resource)` requires a health endpoint. `MapDefaultEndpoints()`
provides `/alive` (liveness) and `/health` (readiness).

In the AppHost:

```csharp
var api = builder.AddProject<Projects.Api>("api")
    .WithHttpHealthCheck("/health");

builder.AddProject<Projects.Worker>("worker")
    .WithReference(api)
    .WaitFor(api);   // Blocks worker start until api /health is 200 OK
```

## Frontend Projects (Node / Next.js / Vite)

Service discovery for JS frontends comes via env vars injected by
`WithReference(api)`:

```
services__api__http__0=http://localhost:NNNN
services__api__https__0=https://localhost:NNNN
```

In the frontend, read these (or use `endpoint.url` in TS AppHost expressions to
pre-resolve at AppHost build time).

For browser-side telemetry, add `WithBrowserLogs()` on the frontend resource —
it captures console logs, network requests, and screenshots into the dashboard
without any client-side wiring.

## Custom OTel Configuration

`AddServiceDefaults()` is a starting point. Extend it in your own
`ServiceDefaults` project:

```csharp
public static IHostApplicationBuilder AddServiceDefaults(this IHostApplicationBuilder builder)
{
    builder.ConfigureOpenTelemetry();
    builder.AddDefaultHealthChecks();
    builder.Services.AddServiceDiscovery();
    builder.Services.ConfigureHttpClientDefaults(http =>
    {
        http.AddStandardResilienceHandler();
        http.AddServiceDiscovery();
    });
    return builder;
}
```

## Per-Client Resilience Overrides

`ConfigureHttpClientDefaults(http => http.AddStandardResilienceHandler())`
applies the standard resilience handler to **every** `IHttpClientFactory`
client, including clients that call third-party APIs. By default it retries
5xx, 408, and 429 responses up to three times for every HTTP method. That can
violate an external API's usage policy (for example, "at most 1 request per
second, no bulk retries") or duplicate a non-idempotent `POST`.

During discovery, flag outbound `HttpClient`s that call rate-limited,
quota-billed, or non-idempotent external APIs and ask whether they should keep
the defaults. Keep `ConfigureHttpClientDefaults` in ServiceDefaults unchanged;
override only the affected client.

To opt one client out, call `RemoveAllResilienceHandlers()` on that client's
builder:

```csharp
var geocodingClient = builder.Services.AddHttpClient<GeocodingClient>(client =>
{
    client.BaseAddress = new("https://nominatim.openstreetmap.org");
});

#pragma warning disable EXTEXP0001 // RemoveAllResilienceHandlers is experimental
geocodingClient.RemoveAllResilienceHandlers();
#pragma warning restore EXTEXP0001
```

- **It removes every resilience strategy, not just retries.** The rate
  limiter, total and attempt timeouts, retry, and circuit breaker all go away,
  and the client falls back to `HttpClient.Timeout` (100 seconds by default).
- **`EXTEXP0001` is an error, not a warning.** The API is experimental, so the
  build fails until the diagnostic is suppressed. Scope the suppression to this
  call; do not add `EXTEXP0001` to `<NoWarn>` for the whole project.
- **Keep the pragma around a whole statement.** A `#pragma` placed between the
  lines of a fluent chain does not suppress the diagnostic, which is reported at
  the start of the statement. Assign the builder to a variable as above, or wrap
  the entire chain.
- **It is not a rate limiter.** Removing the handlers stops retries but does
  not throttle requests. The standard handler's rate limiter caps concurrent
  requests (1,000 by default), not requests per second. Enforce a provider's
  request rate in application code, for example with `System.Threading.RateLimiting`.

To keep timeouts and the circuit breaker but stop retrying unsafe methods,
replace the pipeline for that client instead of removing it:

```csharp
using Microsoft.Extensions.Http.Resilience;

#pragma warning disable EXTEXP0001 // RemoveAllResilienceHandlers is experimental
builder.Services.AddHttpClient<OrdersClient>()
    .RemoveAllResilienceHandlers()
    .AddStandardResilienceHandler(options => options.Retry.DisableForUnsafeHttpMethods());
#pragma warning restore EXTEXP0001
```

Remove the defaults before adding a client-specific handler; Microsoft guidance
is to avoid stacking resilience handlers. See
[Remove standard resilience handlers](https://learn.microsoft.com/dotnet/core/resilience/http-resilience#remove-standard-resilience-handlers).

## Checklist

- [ ] `Aspire.ServiceDefaults` project exists
- [ ] Each service `.csproj` has `<ProjectReference>` to it
- [ ] Each service `Program.cs` calls `builder.AddServiceDefaults()`
- [ ] Each service `Program.cs` calls `app.MapDefaultEndpoints()`
- [ ] AppHost uses `.WithHttpHealthCheck("/health")` for resources that consumers `WaitFor`
- [ ] Frontend resources use `.WithBrowserLogs()` if browser telemetry is desired
- [ ] Clients for rate-limited or non-idempotent external APIs have a scoped resilience override when the defaults are unsafe
