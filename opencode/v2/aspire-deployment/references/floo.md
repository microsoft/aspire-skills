# Floo deployment

Use this reference only when the user explicitly asks to deploy an Aspire app to
Floo. Floo is a platform for building and running production web apps with an
agent: hosting, managed Postgres, sign-in, scheduled jobs, and file storage,
managed through its MCP server and API.

There is no Aspire hosting integration for Floo today: no `aspire add` command,
no Floo deployment-environment resource for the AppHost, and no
`aspire publish` / `aspire deploy` pipeline step that targets Floo. Do not
invent package names, builder methods, or a compute-environment API for it.
Deploying to Floo means taking the resources declared in the AppHost model and
creating the equivalent Floo apps and services through Floo's own tools, with
the AppHost kept as the inventory of what should exist. Do not offer Floo as a
default target choice alongside Docker Compose, Kubernetes, Azure, or AWS; use
it when the user names Floo.

## Source of truth and docs lookup

Use Floo's documentation for everything Floo-specific; the Aspire docs index
does not cover Floo:

- MCP server guide: https://getfloo.com/docs/guides/mcp
- Remote MCP endpoint: `https://api.getfloo.com/mcp` (Streamable HTTP)

Do not use `aspire docs search` for Floo guidance. Use Aspire docs and
`aspire describe` only to inventory the AppHost model being deployed.

## Prerequisites

Check:

- The user has a Floo account and has explicitly chosen Floo as the target.
- The agent host can reach the Floo MCP server, authenticated either with
  OAuth or with `Authorization: Bearer <key>` using the user's Floo API key.
  Read the key from the `FLOO_KEY` environment variable; never print it, paste
  it into the AppHost, or commit it to the repository.
- Each compute resource's runtime is one Floo can run. Confirm current runtime
  and container support in the Floo docs before promising a deploy; if a
  service needs something Floo does not support, stop and report that instead
  of implying it will be provisioned.
- Required AppHost parameters and secrets are identified, with values available
  to set as Floo environment variables or secrets.
- The user has approved creating billable Floo resources, per the deployment
  skill's rule for cloud targets.

A typical MCP client configuration looks like the following; exact syntax
varies by agent host, so follow the Floo MCP guide for the host in use:

```json
{
  "mcpServers": {
    "floo": {
      "url": "https://api.getfloo.com/mcp",
      "headers": { "Authorization": "Bearer ${FLOO_KEY}" }
    }
  }
}
```

## Resource mapping

Map AppHost resources to Floo equivalents explicitly, and show the user the
mapping before creating anything:

| Aspire resource | Floo equivalent |
|-----------------|-----------------|
| Project or container compute resource | A Floo app running that service |
| PostgreSQL resource and its databases | Floo managed Postgres; pass the connection string to dependent apps as an environment variable |
| Parameters and secret parameters | Floo environment variables / secrets on each app that consumes them |
| `WithReference(...)` relationships | Environment variables carrying the referenced app's Floo URL or connection string |
| External HTTP endpoints | The Floo app's public URL; internal-only services stay unexposed where Floo supports it |
| Scheduled / background work | Floo scheduled jobs, where the workload fits that model |
| File or blob storage needs | Floo file storage |

Do not assume every Aspire resource has a Floo equivalent. Resources such as
Redis, message brokers, or other backing services may have no direct Floo
counterpart; call those out in the plan and ask how the user wants to handle
them (external managed service, replacement, or dropping the resource) rather
than silently omitting them.

## Workflow

1. **Inventory the AppHost.** Use `aspire ls` and `aspire describe` to list
   compute resources, backing resources, endpoints, parameters, and references.
   Do not edit the AppHost to add a Floo environment; none exists.
2. **Present the mapping and plan.** Show each resource, its Floo equivalent,
   the environment variables and secrets each app needs (names only, never
   values), and anything with no Floo equivalent. Get approval before creating
   resources when deploy intent is not already explicit.
3. **Connect to Floo.** Configure the Floo MCP server as above and confirm the
   tools it exposes before calling them; tool names and arguments come from the
   server and the Floo docs, not from memory.
4. **Provision backing services first.** Create the managed Postgres database
   (and storage, if needed) so connection strings exist before dependent apps
   are configured.
5. **Deploy each compute resource as a Floo app.** Set its environment
   variables and secrets, including connection strings and the URLs of
   referenced services, then deploy through the Floo tools.
6. **Verify.** Check each app's deployment status and logs through Floo, then
   exercise the external endpoints. Report the public URL of each exposed app
   and any resource that was skipped or replaced.

## Parameters and secrets

Apply the deployment skill's parameter preflight, then set values in Floo
rather than in generated artifacts: there is no `aspire publish` output for
this target. Report parameter names, whether each is secret, and which Floo
app receives it. Never print secret values or the `FLOO_KEY` itself.

## Destroy

There is no `aspire destroy` pipeline for Floo. Tear down only when the user
explicitly asks, by deleting the Floo apps and databases created for this
deployment through the Floo tools. Confirm the exact apps and databases first,
and warn that deleting managed Postgres deletes its data. Verify removal
afterwards and record anything left behind.

## Common checks

- Confirm the user named Floo; never substitute it for a Docker Compose,
  Kubernetes, Azure, or AWS target they asked for.
- Do not invent an `aspire add floo` command, a Floo AppHost environment
  resource, or Floo MCP tool names. Verify tool shapes from the connected
  server and https://getfloo.com/docs/guides/mcp.
- Confirm runtime support for every compute resource in the Floo docs before
  deploying, and flag backing resources with no Floo equivalent in the plan.
- Keep `FLOO_KEY` and secret parameter values out of chat output, the AppHost,
  and version control.
- After deploying, verify from Floo's own status and logs plus live endpoint
  checks; a successful tool call alone is not proof the app serves traffic.
