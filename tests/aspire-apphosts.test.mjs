import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize, parse, toNamespacedPath } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
    AppHostOperationCoordinator,
    CommandInputMetadataStore,
    KeyedTaskQueue,
    SnapshotGeneration,
    appHostOperationKey,
    buildCommandArgumentTokens,
    buildDashboardViewUrl,
    buildGlobalTree,
    buildResourceTree,
    buildResourceCommandArgs,
    buildTerminalAttachCommand,
    buildWorkspaceTree,
    combineWorkspaceAppHosts,
    createDetachedRunLogTail,
    createStoppedAppHost,
    defaultCwdForAppHost,
    filterDetachedRunLog,
    filterTree,
    discoverConfiguredAppHosts,
    extractJsonPayload,
    isPathWithin,
    mapWithConcurrency,
    normalizeLsPayload,
    normalizePsPayload,
    optionalFlagIsUnsupported,
    parseLegacyPipelineSteps,
    pathKey,
    projectDescribePayload,
    publicAppHost,
    redactAbsolutePaths,
    samePath,
    relativizeWorkspacePaths,
    redactKnownPaths,
    redactText,
    resolveRequestedAppHostPath,
    runProcess,
    runWithOptionalFlagFallback,
    sanitizeCommandArgumentInputs,
    sanitizeResource,
    validateCommandArguments,
} from "../extensions/aspire-apphosts/lib/app-model.mjs";

const syntheticRepoRoot = join(tmpdir(), "repo");
const syntheticAppsRoot = join(tmpdir(), "apps");

function repoPath(...segments) {
    return join(syntheticRepoRoot, ...segments);
}

function appsPath(...segments) {
    return join(syntheticAppsRoot, ...segments);
}

test("workspace containment distinguishes dot-prefixed children from parent traversal", () => {
    for (const child of ["..apphost", "...", "..", "src"]) {
        const candidate = repoPath(child, "AppHost.cs");
        assert.equal(isPathWithin(candidate, syntheticRepoRoot), child !== "..", child);
    }
    assert.equal(isPathWithin(syntheticRepoRoot, syntheticRepoRoot), true);
    assert.equal(isPathWithin(appsPath("AppHost.cs"), syntheticRepoRoot), false);
    assert.equal(isPathWithin(`${syntheticRepoRoot}-other`, syntheticRepoRoot), false);
});

test("Windows AppHost identity and containment ignore the local long-path prefix", { skip: process.platform !== "win32" }, () => {
    const appHost = repoPath("Demo.AppHost", "Demo.AppHost.csproj");
    const prefixed = toNamespacedPath(appHost);
    for (const candidate of [appHost, prefixed]) {
        for (const parent of [syntheticRepoRoot, toNamespacedPath(syntheticRepoRoot)]) {
            assert.equal(isPathWithin(candidate, parent), true);
            assert.equal(isPathWithin(appsPath("AppHost.cs"), parent), false);
            assert.equal(isPathWithin(`${syntheticRepoRoot}-other`, parent), false);
            assert.equal(isPathWithin(join(syntheticRepoRoot, "..", "AppHost.cs"), parent), false);
        }
    }
    assert.equal(pathKey(prefixed.toUpperCase()), pathKey(appHost));
    const root = parse(appHost).root;
    assert.equal(pathKey(toNamespacedPath(root)), pathKey(root), "a prefixed drive root keeps its separator");
    for (const candidate of [appHost, prefixed]) {
        assert.equal(isPathWithin(candidate, toNamespacedPath(root)), true);
    }
    const candidate = createStoppedAppHost(prefixed);
    const [running] = normalizePsPayload([{ appHostPath: appHost }]);
    const [discovered] = normalizeLsPayload([{ path: prefixed }]);
    assert.equal(candidate.id, running.id);
    assert.equal(discovered.id, running.id);
    assert.equal(appHostOperationKey(prefixed), appHostOperationKey(appHost));
    assert.equal(candidate.appHostPath, prefixed, "filesystem paths retain their long-path prefix");
    const combined = combineWorkspaceAppHosts([candidate], [running]);
    assert.equal(combined.running.length, 1);
    assert.equal(combined.idle.length, 0);
});

test("POSIX path identity preserves Windows-looking path text", { skip: process.platform === "win32" }, () => {
    const windowsLookingName = "\\\\?\\C:\\repo";
    assert.equal(pathKey(windowsLookingName), normalize(join(process.cwd(), windowsLookingName)));
    assert.notEqual(pathKey(windowsLookingName), pathKey("C:\\repo"));
});

test("extractJsonPayload ignores Aspire preambles and trailing text", () => {
    const payload = extractJsonPayload("Finding AppHost...\n{\n  \"resources\": [{\"name\":\"api\"}]\n}\nDone");
    assert.deepEqual(payload, { resources: [{ name: "api" }] });
    assert.deepEqual(extractJsonPayload("notice\n[]"), []);
    assert.equal(extractJsonPayload("AppHost is not running."), undefined);
});

test("dashboard resource views preserve authentication without exposing URL construction to the renderer", () => {
    const views = new Map([
        ["details", "/dashboard/?resource=api%20worker"],
        ["console-logs", "/dashboard/consolelogs/resource/api%20worker"],
        ["structured-logs", "/dashboard/structuredlogs/resource/api%20worker"],
        ["traces", "/dashboard/traces/resource/api%20worker"],
        ["metrics", "/dashboard/metrics/resource/api%20worker"],
    ]);
    for (const [view, expectedReturnUrl] of views) {
        const result = new URL(buildDashboardViewUrl(
            "https://localhost:18888/dashboard/login?t=private-token",
            view,
            "api worker",
        ));
        assert.equal(result.pathname, "/dashboard/login");
        assert.equal(result.searchParams.get("returnUrl"), expectedReturnUrl);
        assert.equal(result.searchParams.get("t"), "private-token");
    }

    assert.equal(
        buildDashboardViewUrl("https://localhost:18888/dashboard/", "metrics", "api"),
        "https://localhost:18888/dashboard/metrics/resource/api",
    );
    assert.equal(buildDashboardViewUrl("file:///tmp/dashboard", "traces", "api"), undefined);
    assert.equal(buildDashboardViewUrl("https://localhost:18888/login?t=secret", "unknown", "api"), undefined);
});

test("terminal attach commands quote resource and AppHost arguments for the host shell", () => {
    assert.equal(
        buildTerminalAttachCommand({
            resourceName: "worker'name",
            appHostPath: "C:\\repo\\My App\\AppHost.csproj",
            replicaIndex: "2",
            platform: "win32",
        }),
        "aspire terminal attach 'worker''name' --apphost 'C:\\repo\\My App\\AppHost.csproj' --replica '2'",
    );
    assert.equal(
        buildTerminalAttachCommand({
            resourceName: "api'name",
            appHostPath: "/tmp/My App/AppHost.csproj",
            platform: "linux",
        }),
        "aspire terminal attach 'api'\\''name' --apphost '/tmp/My App/AppHost.csproj'",
    );
});

test("sanitizeResource exposes only the app-model allow-list", () => {
    const resource = sanitizeResource({
        name: "server-ab12",
        displayName: "server",
        resourceType: "Project",
        state: "Running",
        stateStyle: "success",
        healthStatus: "Healthy",
        source: "C:\\private\\server.csproj",
        environment: {
            API_TOKEN: "super-secret",
            FEATURE_FLAG: "true",
        },
        properties: {
            "terminal.enabled": "true",
            "terminal.replicaIndex": "2",
            Value: "secret-value",
            "resource.connectionString": "Host=db;Password=secret",
        },
        volumes: [{ source: "C:\\private\\data", target: "/data" }],
        dashboardUrl: "https://admin:password@localhost:18888/login?t=live-token&resource=server",
        relationships: [
            { type: "Reference", resourceName: "db" },
            { type: "Unknown", resourceName: "ignored" },
        ],
        urls: [{
            name: "https",
            displayName: "HTTPS",
            url: "https://user:password@localhost:7001/path?sig=super-secret#access_token=secret",
            isInternal: false,
        }],
        healthReports: {
            ready: { status: "healthy", description: "may contain sensitive text" },
        },
        commands: {
            createVacation: {
                displayName: "Create vacation",
                description: "Create one",
                state: "Enabled",
                argumentInputs: [
                    { name: "adminKey", label: "Admin key", inputType: "SecretText", required: true, value: "secret" },
                ],
            },
        },
    });

    assert.equal(resource.name, "server-ab12");
    assert.equal(resource.dashboardUrl, "https://localhost:18888/?resource=server");
    assert.equal(resource.urls[0].url, "https://localhost:7001/path");
    assert.deepEqual(resource.relationships, [{ type: "Reference", resourceName: "db" }]);
    assert.deepEqual(resource.healthReports, [{ name: "ready", status: "Healthy" }]);
    assert.equal(resource.commands[0].argumentInputs[0].value, undefined);
    assert.equal(resource.terminalEnabled, true);
    assert.equal(resource.terminalReplicaIndex, "2");
    assert.equal("source" in resource, false);
    assert.equal("environment" in resource, false);
    assert.equal("properties" in resource, false);
    assert.equal("volumes" in resource, false);
    const nestedDashboard = sanitizeResource({
        name: "api",
        resourceType: "Project",
        state: "Running",
        dashboardUrl: "https://localhost:18888/dashboard/login?t=private-token&resource=api",
    });
    assert.equal(nestedDashboard.dashboardUrl, "https://localhost:18888/dashboard/?resource=api");
    assert.doesNotMatch(JSON.stringify(resource), /super-secret|secret-value|Password=secret/);
});

test("projectDescribePayload summarizes runtime health", () => {
    const projected = projectDescribePayload({
        resources: [
            { name: "api", resourceType: "Project", state: "Running", healthStatus: "Healthy" },
            { name: "worker", resourceType: "Project", state: "Waiting" },
            { name: "db", resourceType: "Container", state: "FailedToStart" },
            { name: "tool", resourceType: "Executable", state: "NotStarted" },
        ],
    });

    assert.deepEqual(projected.summary, {
        total: 4,
        healthy: 1,
        warning: 1,
        error: 1,
        inactive: 1,
    });
});

test("resource status prefers lifecycle and current health checks over stale aggregate health", () => {
    const projected = projectDescribePayload({
        resources: [
            {
                name: "cache",
                resourceType: "Container",
                state: "Exited",
                healthStatus: "Healthy",
                exitCode: 137,
            },
            {
                name: "server",
                resourceType: "Project",
                state: "Finished",
                healthReports: { ready: { status: "Unhealthy" } },
            },
            {
                name: "installer",
                resourceType: "Executable",
                state: "Finished",
                stateStyle: "success",
            },
        ],
    });
    const nodes = buildResourceTree(projected.resources, "host");
    const byName = new Map(nodes.map((node) => [node.label, node]));

    assert.equal(byName.get("cache").tone, "error");
    assert.equal(byName.get("cache").statusLabel, "Exited · 137");
    assert.equal(byName.get("cache").lifecycleTone, "error");
    assert.equal(byName.get("cache").healthLabel, "Last known healthy");
    assert.equal(byName.get("cache").healthTone, "inactive");
    assert.equal(byName.get("server").tone, "inactive");
    assert.equal(byName.get("server").statusLabel, "Finished");
    assert.equal(byName.get("server").lifecycleTone, "inactive");
    assert.equal(byName.get("server").healthLabel, "Last known unhealthy");
    assert.equal(byName.get("server").healthTone, "error");
    assert.equal(byName.get("installer").tone, "healthy");
    assert.equal(byName.get("installer").statusLabel, "Finished");
    assert.equal(byName.get("installer").lifecycleTone, "healthy");
    assert.equal(byName.get("installer").healthLabel, undefined);
    assert.deepEqual(projected.summary, {
        total: 3,
        healthy: 1,
        warning: 0,
        error: 1,
        inactive: 1,
    });
});

test("warning-styled settled states like ValueMissing get a warning tone without transitioning", () => {
    const projected = projectDescribePayload({
        resources: [
            { name: "password", resourceType: "Parameter", state: "ValueMissing", stateStyle: "warning" },
            { name: "api", resourceType: "Project", state: "Starting" },
        ],
    });
    const byName = new Map(buildResourceTree(projected.resources, "host").map((node) => [node.label, node]));
    assert.equal(byName.get("password").lifecycleTone, "warning");
    assert.equal(byName.get("password").lifecycleTransitioning, false);
    assert.equal(byName.get("password").statusLabel, "Value not set");
    assert.equal(byName.get("password").stateValue, "ValueMissing");
    assert.equal(byName.get("api").statusLabel, "Starting");
    assert.equal(byName.get("api").lifecycleTone, "warning");
    assert.equal(byName.get("api").lifecycleTransitioning, true);
});

test("pending health checks keep a running resource in a warning state", () => {
    const projected = projectDescribePayload({
        resources: [
            {
                name: "api",
                resourceType: "Project",
                state: "Running",
                // Aspire reports aggregate Unhealthy until the first registered check returns.
                healthStatus: "Unhealthy",
                healthReports: { ready: { status: null } },
            },
            {
                name: "web",
                resourceType: "Project",
                state: "Running",
                healthStatus: "Unhealthy",
                healthReports: { live: { status: "Unhealthy" }, ready: { status: null } },
            },
            {
                name: "tool",
                resourceType: "Executable",
                state: "NotStarted",
                healthReports: { ready: {} },
            },
            {
                name: "worker",
                resourceType: "Project",
                state: "Exited",
                healthReports: { live: { status: "Healthy" }, ready: { status: null } },
            },
            {
                name: "cache",
                resourceType: "Container",
                healthReports: { cache_check: {} },
            },
        ],
    });
    const nodes = buildResourceTree(projected.resources, "host");
    const byName = new Map(nodes.map((node) => [node.label, node]));
    const healthChecks = (node) => node.children
        .find((child) => child.kind === "health-group").children;

    assert.deepEqual(projected.resources.find((resource) => resource.name === "api").healthReports,
        [{ name: "ready", status: "Pending" }]);
    assert.equal(byName.get("api").tone, "warning");
    assert.equal(byName.get("api").icon, "warning");
    assert.equal(byName.get("api").healthLabel, "0/1 healthy");
    assert.equal(byName.get("api").healthTone, "warning");
    assert.deepEqual(
        healthChecks(byName.get("api")).map(({ statusLabel, icon, tone }) => ({ statusLabel, icon, tone })),
        [{ statusLabel: "Waiting", icon: "loading", tone: "warning" }],
    );
    assert.equal(byName.get("web").tone, "error");
    assert.equal(byName.get("web").healthTone, "error");
    assert.equal(byName.get("tool").tone, "inactive");
    assert.equal(byName.get("tool").healthLabel, "Not checked");
    assert.equal(byName.get("tool").healthTone, "inactive");
    assert.deepEqual(
        healthChecks(byName.get("tool")).map(({ statusLabel, icon, tone }) => ({ statusLabel, icon, tone })),
        [{ statusLabel: "Not checked", icon: "record", tone: "inactive" }],
    );
    assert.equal(byName.get("worker").healthLabel, "Not checked");
    assert.equal(byName.get("worker").healthTone, "inactive");
    assert.equal(byName.get("cache").statusLabel, "Unknown");
    assert.equal(byName.get("cache").tone, "inactive");
    assert.equal(byName.get("cache").healthLabel, "Waiting");
    assert.equal(byName.get("cache").healthTone, "inactive");
    assert.deepEqual(
        healthChecks(byName.get("cache")).map(({ statusLabel, icon, tone }) => ({ statusLabel, icon, tone })),
        [{ statusLabel: "Waiting", icon: "loading", tone: "inactive" }],
    );
    assert.deepEqual(projected.summary, {
        total: 5,
        healthy: 0,
        warning: 1,
        error: 1,
        inactive: 3,
    });
});

test("resource nodes list merged dependencies both ways without Parent edges", () => {
    const resources = projectDescribePayload({
        resources: [
            { name: "cache", resourceType: "Container", state: "Running" },
            { name: "postgres", resourceType: "Container", state: "Running" },
            {
                name: "catalog",
                resourceType: "PostgresDatabaseResource",
                state: "Running",
                relationships: [{ type: "Parent", resourceName: "postgres" }],
            },
            {
                name: "api",
                resourceType: "Project",
                state: "Waiting",
                relationships: [
                    { type: "Reference", resourceName: "cache" },
                    { type: "Reference", resourceName: "catalog" },
                    { type: "WaitFor", resourceName: "cache" },
                ],
                waitingFor: ["cache", "catalog"],
            },
            { name: "web", resourceType: "Project", state: "Running", relationships: [{ type: "Reference", resourceName: "api" }] },
            { name: "password", resourceType: "Parameter", state: "ValueMissing", stateStyle: "warning" },
        ],
    }).resources;
    const nodes = new Map();
    const visit = (node) => {
        nodes.set(node.resourceName, node);
        for (const child of node.children ?? []) if (child.kind === "resource") visit(child);
    };
    buildResourceTree(resources, "host").forEach(visit);

    assert.deepEqual(nodes.get("api").dependsOn, [
        { resourceName: "cache", types: ["Reference", "WaitFor"] },
        { resourceName: "catalog", types: ["Reference", "WaitFor"] },
    ]);
    assert.deepEqual(nodes.get("api").usedBy, [{ resourceName: "web", types: ["Reference"] }]);
    assert.deepEqual(nodes.get("cache").usedBy, [{ resourceName: "api", types: ["Reference", "WaitFor"] }]);
    assert.deepEqual(nodes.get("catalog").dependsOn, [], "Parent is shown by nesting instead");
    assert.deepEqual(nodes.get("postgres").usedBy, []);
    assert.deepEqual(nodes.get("api").waitingForLabels, ["cache", "catalog"]);
    assert.deepEqual(nodes.get("web").waitingForLabels, []);
    assert.equal(nodes.get("password").isParameter, true);
    assert.equal(nodes.get("api").isParameter, false);
    assert.equal(nodes.get("password").lifecycleTone, "warning");
});

test("dependencies resolve unique display names without guessing ambiguous names", () => {
    const node = (resources, name) => buildResourceTree(projectDescribePayload({ resources }).resources, "host")
        .find((candidate) => candidate.resourceName === name);
    const api = node([
        { name: "messaging-abcxyz", displayName: "messaging", resourceType: "Container", state: "Running" },
        { name: "api", resourceType: "Project", state: "Waiting", waitingFor: ["Messaging"] },
    ], "api");
    assert.deepEqual(api.dependsOn, [{ resourceName: "messaging-abcxyz", types: ["WaitFor"] }]);
    assert.deepEqual(api.waitingForLabels, ["messaging"]);

    const ambiguous = node([
        { name: "worker-one", displayName: "worker", resourceType: "Project", state: "Running" },
        { name: "worker-two", displayName: "worker", resourceType: "Project", state: "Running" },
        { name: "api", resourceType: "Project", state: "Waiting", waitingFor: ["worker"] },
    ], "api");
    assert.deepEqual(ambiguous.dependsOn, []);
    assert.deepEqual(ambiguous.waitingForLabels, []);
});

test("detached run log filter keeps build and AppHost output and drops CLI diagnostics", () => {
    const state = { keep: false };
    const text = [
        "[2026-01-01 00:00:00.000] [INFO] [Cli] Working directory: /repo",
        "[2026-01-01 00:00:00.010] [INFO] [Stdout] :hammer_and_wrench: Building AppHost... App.csproj",
        "[2026-01-01 00:00:00.020] [INFO] [Build]   App -> /repo/bin/App.dll",
        "[2026-01-01 00:00:00.030] [DBUG] [Build] hidden diagnostic",
        "[2026-01-01 00:00:00.040] [EROR] [Backchannel] Connection failed",
        "   at Stack.Frame()",
        "[2026-01-01 00:00:00.050] [INFO] [AppHost] Distributed application started.",
    ].join("\r\n");

    assert.equal(filterDetachedRunLog(text, state), [
        "Building AppHost... App.csproj",
        "  App -> /repo/bin/App.dll",
        "Connection failed",
        "   at Stack.Frame()",
        "Distributed application started.",
        "",
    ].join("\n"));
    assert.equal(filterDetachedRunLog("   continuation of the AppHost entry", state), "   continuation of the AppHost entry\n");
});

test("detached run log tail follows the child log named by the matching start invocation", async () => {
    const logDir = await mkdtemp(join(tmpdir(), "aspire-logs-"));
    try {
        const since = Date.now();
        const stamp = new Date(since).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "");
        const appHostPath = join(tmpdir(), "Repo", "App.AppHost.csproj");
        const otherChild = join(logDir, `cli_${stamp}000_detach-child_other.log`);
        const child = join(logDir, `cli_${stamp}001_detach-child_match.log`);
        const spawn = (target, log) => `[x] [DBUG] [AppHostLauncher] Spawning child CLI: aspire (isDotnetHost=False) with args: run --non-interactive --apphost "${target}" --log-file "${log}"\n`;
        await writeFile(join(logDir, `cli_${stamp}_aaaa.log`), spawn(join(tmpdir(), "Other", "Other.csproj"), otherChild));
        await writeFile(join(logDir, `cli_${stamp}_bbbb.log`), spawn(appHostPath, child));
        await writeFile(otherChild, "[x] [INFO] [Build] wrong AppHost\n");
        await writeFile(child, "[x] [INFO] [Build] first line\n[x] [INFO] [AppHost] partial");

        let output = "";
        const tail = createDetachedRunLogTail({ appHostPath, since, logDir, intervalMs: 10, onText: (text) => { output += text; } });
        await new Promise((resolve) => setTimeout(resolve, 100));
        await tail.stop();

        assert.equal(output, "first line\npartial\n");
    } finally {
        await rm(logDir, { recursive: true, force: true });
    }
});

test("detached run log tail bounds a single newline-free entry", async () => {
    const logDir = await mkdtemp(join(tmpdir(), "aspire-logs-"));
    try {
        const since = Date.now();
        const stamp = new Date(since).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "");
        const appHostPath = join(tmpdir(), "Repo", "App.AppHost.csproj");
        const child = join(logDir, `cli_${stamp}001_detach-child_match.log`);
        const spawn = `[x] [DBUG] [AppHostLauncher] Spawning child CLI: aspire (isDotnetHost=False) with args: run --non-interactive --apphost ${appHostPath} --log-file ${child}\n`;
        await writeFile(join(logDir, `cli_${stamp}_aaaa.log`), spawn);
        await writeFile(child, `[x] [INFO] [Build] ${"x".repeat(256)}\n[x] [INFO] [AppHost] ready\n`);

        let output = "";
        const tail = createDetachedRunLogTail({
            appHostPath,
            since,
            logDir,
            intervalMs: 10,
            maxReadBytes: 16,
            maxPendingLineChars: 64,
            onText: (text) => { output += text; },
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        await tail.stop();

        assert.ok(output.length < 100);
        assert.match(output, /^x+\nready\n$/);
    } finally {
        await rm(logDir, { recursive: true, force: true });
    }
});

test("detached AppHost path matching preserves case off Windows", () => {
    assert.equal(samePath("/repo/AppHost.csproj", "/repo/apphost.csproj", "linux"), false);
    assert.equal(samePath("C:\\Repo\\AppHost.csproj", "c:/repo/apphost.csproj", "win32"), true);
});

test("ps projection never exposes the token-bearing dashboard URL", () => {
    const records = normalizePsPayload([{
        appHostPath: repoPath("Demo.AppHost", "Demo.AppHost.csproj"),
        appHostPid: 123,
        status: "running",
        sdkVersion: "13.5.2",
        dashboardUrl: "https://localhost:18888/login?t=secret",
        logFilePath: "C:\\private\\apphost.log",
    }]);

    const publicRecord = publicAppHost(records[0], records[0].id);
    const { identityHint, ...publicFields } = publicRecord;
    assert.equal(typeof identityHint, "string");
    assert.ok(identityHint.length > 0 && identityHint.length <= 160);
    assert.deepEqual(publicFields, {
        id: records[0].id,
        displayName: "Demo",
        status: "running",
        sdkVersion: "13.5.2",
        selected: true,
    });
    assert.doesNotMatch(JSON.stringify(publicRecord), /dashboard|secret|private/i);
    assert.equal("appHostPath" in publicRecord, false);
    assert.ok(Object.values(publicRecord).every((value) =>
        typeof value !== "string" || !value.includes(syntheticRepoRoot)));
    const [treeNode] = buildGlobalTree({ runningHosts: records, models: new Map() });
    assert.ok(treeNode.actions.includes("dashboard"));
    assert.doesNotMatch(JSON.stringify(treeNode), /login\?t=secret/);

    const withoutStatus = normalizePsPayload([{
        appHostPath: repoPath("Other.AppHost", "Other.AppHost.csproj"),
        appHostPid: 456,
    }]);
    assert.equal(withoutStatus[0].status, "running");

    const [invalidDashboard] = normalizePsPayload([{
        appHostPath: repoPath("Invalid.AppHost", "Invalid.AppHost.csproj"),
        dashboardUrl: "file:///private/dashboard",
    }]);
    const [invalidTreeNode] = buildGlobalTree({
        runningHosts: [invalidDashboard],
        models: new Map(),
    });
    assert.equal(invalidTreeNode.actions.includes("dashboard"), false);
});

test("command argument validation enforces declared types and choices", () => {
    const command = {
        argumentInputs: [
            { name: "name", label: "Name", inputType: "Text", required: true, maxLength: 8 },
            { name: "days", label: "Days", inputType: "Number", required: true },
            { name: "notify", label: "Notify", inputType: "Boolean", required: false },
            {
                name: "region",
                label: "Region",
                inputType: "Choice",
                required: true,
                allowCustomChoice: false,
                options: [{ value: "west", label: "West" }],
            },
        ],
    };

    assert.deepEqual(validateCommandArguments(command, {
        name: "Vacay",
        days: "7",
        notify: "false",
        region: "west",
    }), {
        ok: true,
        values: { name: "Vacay", days: 7, notify: false, region: "west" },
        errors: [],
    });

    const invalid = validateCommandArguments(command, {
        name: "A name that is too long",
        days: "many",
        notify: "false",
        region: "east",
        extra: "not declared",
    });
    assert.equal(invalid.ok, false);
    assert.deepEqual(invalid.errors.map((error) => error.argumentName).sort(), ["days", "extra", "name", "region"]);
    assert.deepEqual(invalid.values, { notify: false });
});

test("runProcess fails closed when its beforeSpawn guard does not explicitly allow launch", async () => {
    for (const beforeSpawn of [
        () => undefined,
        () => 1,
        async () => false,
        () => { throw new Error("guard failed"); },
    ]) {
        const result = await runProcess(process.execPath, ["-e", "process.exit(0)"], {
            beforeSpawn,
            resolveExecutable: async () => process.execPath,
        });
        assert.equal(result.ok, false);
        assert.equal(result.code, null);
        assert.equal(result.errorCode, "command_target_changed");
    }
});

test("command input defaults preserve non-secret values only", () => {
    const inputs = sanitizeCommandArgumentInputs([
        { name: "count", inputType: "Number", value: "3" },
        { name: "enabled", inputType: "Boolean", value: "true" },
        {
            name: "region",
            inputType: "Choice",
            value: "west",
            options: [{ value: "west", label: "West" }],
        },
        {
            name: "invalidRegion",
            inputType: "Choice",
            value: "east",
            options: [{ value: "west", label: "West" }],
        },
        { name: "token", inputType: "SecretText", value: "do-not-expose" },
    ]);

    assert.equal(inputs.find((input) => input.name === "count").value, "3");
    assert.equal(inputs.find((input) => input.name === "enabled").value, "true");
    assert.equal(inputs.find((input) => input.name === "region").value, "west");
    assert.equal(inputs.find((input) => input.name === "invalidRegion").value, undefined);
    assert.equal(inputs.find((input) => input.name === "token").value, undefined);
    assert.doesNotMatch(JSON.stringify(inputs), /do-not-expose/);
});

test("resource command arguments use the CLI delimiter and declared input names", () => {
    assert.deepEqual(buildResourceCommandArgs({
        appHostPath: "C:\\repo\\AppHost.csproj",
        resourceName: "server-ab12",
        commandName: "createVacation",
        arguments: {
            startDate: "2026-09-01",
            sendEmail: false,
        },
    }), [
        "resource",
        "server-ab12",
        "createVacation",
        "--apphost",
        "C:\\repo\\AppHost.csproj",
        "--non-interactive",
        "--nologo",
        "--",
        "--startDate=2026-09-01",
        "--sendEmail=false",
    ]);
    assert.deepEqual(buildCommandArgumentTokens({ startDate: "2026-09-01" }), [
        "--",
        "--startDate=2026-09-01",
    ]);
});

test("text command defaults and submissions use Hosting whitespace normalization", () => {
    const text = "  hello world  ";
    const customChoice = "  custom region  ";
    const argumentInputs = sanitizeCommandArgumentInputs([
        { name: "message", inputType: "Text", value: text },
        {
            name: "region", inputType: "Choice", value: customChoice,
            allowCustomChoice: true, options: ["west"],
        },
    ]);

    assert.equal(argumentInputs[0].value, "hello world");
    assert.equal(argumentInputs[1].value, "custom region");
    const validation = validateCommandArguments({ argumentInputs }, {
        message: text,
        region: customChoice,
    });
    assert.equal(validation.ok, true);
    assert.deepEqual(buildCommandArgumentTokens(validation.values), [
        "--", "--message=hello world", "--region=custom region",
    ]);
});

test("long interior whitespace normalizes without blocking command defaults or validation", () => {
    const value = `\u0085a${" ".repeat(64000)}b\u0085`;
    const expected = value.slice(1, -1);
    const result = runInNewContext(`(() => {
        const argumentInputs = sanitizeCommandArgumentInputs([
            { name: "message", inputType: "Text", value },
        ]);
        return { argumentInputs, validation: validateCommandArguments({ argumentInputs }, { message: value }) };
    })()`, { sanitizeCommandArgumentInputs, validateCommandArguments, value }, { timeout: 1000 });
    assert.equal(result.argumentInputs[0].value, expected);
    assert.equal(result.validation.ok, true);
    assert.equal(result.validation.values.message, expected);
});

test("truncated choice values are rejected rather than submitted as offered choices", () => {
    const long = "v".repeat(501);
    for (const [allowCustomChoice, options] of [
        [false, [long, "short"]],
        [true, [long, "short"]],
        [false, { [long]: "Long", short: "Short" }],
    ]) {
        const argumentInputs = sanitizeCommandArgumentInputs([
            { name: "target", inputType: "Choice", options, allowCustomChoice },
        ]);
        const clipped = argumentInputs[0].options[0];
        assert.equal(clipped.valueTruncated, true);
        for (const value of allowCustomChoice ? [clipped.value] : [clipped.value, long]) {
            const validation = validateCommandArguments({ argumentInputs }, { target: value });
            assert.equal(validation.ok, false, `allowCustomChoice=${allowCustomChoice}`);
        }
        assert.match(validateCommandArguments({ argumentInputs }, { target: clipped.value }).errors[0].errorMessage,
            /too long to submit here; run this command from the Aspire dashboard or CLI/);
        assert.equal(validateCommandArguments({ argumentInputs }, { target: "short" }).ok, true);
    }
});

test("overlength text command defaults are rejected rather than silently shortened", () => {
    const value = "  hello world  ";
    const argumentInputs = sanitizeCommandArgumentInputs([
        { name: "message", inputType: "Text", value, maxLength: 5 },
    ]);
    assert.equal(argumentInputs[0].value, "hello world");
    const validation = validateCommandArguments({ argumentInputs }, { message: argumentInputs[0].value });
    assert.equal(validation.ok, false);
    assert.deepEqual(validation.errors, [{
        argumentName: "message",
        errorMessage: "message must be 5 characters or fewer.",
    }]);
});

test("text limits and fixed choices validate the Hosting-normalized value", () => {
    const argumentInputs = sanitizeCommandArgumentInputs([
        { name: "message", inputType: "Text", value: "\u0085  hello  \u0085", maxLength: 5 },
        { name: "region", inputType: "Choice", value: "  west  ", options: ["west"] },
        { name: "bom", inputType: "Text", value: "\uFEFFhello\uFEFF" },
    ]);
    assert.equal(argumentInputs[0].value, "hello");
    assert.equal(argumentInputs[1].value, "west");
    assert.equal(argumentInputs[2].value, "\uFEFFhello\uFEFF");
    assert.deepEqual(validateCommandArguments({ argumentInputs }, {
        message: "\u0085  hello  \u0085",
        region: "  west  ",
        bom: "\uFEFFhello\uFEFF",
    }), {
        ok: true,
        values: { message: "hello", region: "west", bom: "\uFEFFhello\uFEFF" },
        errors: [],
    });
});

test("secret argument whitespace is preserved and is not treated as missing", () => {
    const command = {
        argumentInputs: [{ name: "token", inputType: "SecretText", required: true, maxLength: 2 }],
    };
    const validation = validateCommandArguments(command, { token: "  " });
    assert.deepEqual(validation, { ok: true, values: { token: "  " }, errors: [] });
    assert.deepEqual(buildCommandArgumentTokens(validation.values), ["--", "--token=  "]);
    assert.equal(validateCommandArguments(command, { token: "" }).ok, false);
    assert.equal(validateCommandArguments(command, { token: "   " }).ok, false);
});

test("redactText strips common token and secret forms", () => {
    const value = redactText(
        "\u001b[31mfailed\u001b[0m https://localhost/login?t=abc123 password=hunter2 API_KEY: value",
    );
    assert.equal(value, "failed https://localhost/login?t=[redacted] password=[redacted] API_KEY: [redacted]");
});

test("redactText removes exact submitted secret values", () => {
    assert.equal(
        redactText("Rotated to hunter2-abc", 1024, ["hunter2-abc"]),
        "Rotated to [redacted]",
    );
});

test("redactAbsolutePaths handles delimited Windows and POSIX paths without swallowing diagnostics", () => {
    assert.equal(
        redactAbsolutePaths("appHostPath=/Users/dev/secret/App.AppHost.csproj not found"),
        "appHostPath=[path withheld] not found",
    );
    assert.equal(
        redactAbsolutePaths("Could not load '/srv/data/App.AppHost.csproj' because it is invalid"),
        "Could not load '[path withheld]' because it is invalid",
    );
    assert.equal(
        redactAbsolutePaths("MSB4025: C:\\repo\\App.csproj is invalid"),
        "MSB4025: [path withheld] is invalid",
    );
    assert.equal(
        redactAbsolutePaths("open C:\\Users\\Jane Doe\\secrets.txt failed"),
        "open [path withheld] failed",
    );
    assert.equal(
        redactAbsolutePaths("open /Users/jane doe/secrets.txt failed"),
        "open [path withheld] failed",
    );
});

test("redactAbsolutePaths keeps URLs and words that merely contain private root names", () => {
    for (const text of [
        "See https://learn.microsoft.com/dotnet/aspire/app-host/overview for details",
        "Dashboard: http://localhost:5000/application/status",
        "Read https://aspire.dev/data/connect first",
        "Saved notes to ./homework/todo.txt",
        "Run /homework/script.sh",
        "Open https://app/foo now",
        "Proxy http://data/foo?x=1",
        "See https://home/foo and https://Users/bar",
    ]) {
        assert.equal(redactAbsolutePaths(text), text);
    }
    assert.equal(redactAbsolutePaths("open file:///home/jane/App.AppHost.csproj"), "open file://[path withheld]");
    assert.equal(redactAbsolutePaths("--project=/home/jane/App.csproj failed"), "--project=[path withheld] failed");
    assert.equal(redactAbsolutePaths("cwd (/tmp) missing"), "cwd ([path withheld]) missing");
    assert.equal(redactAbsolutePaths("at C:/Users/jane/App.csproj"), "at C:[path withheld]");
});

test("redactKnownPaths consumes private path suffixes", () => {
    const workspace = "C:\\repo";
    const appHost = "C:\\repo\\Secret.AppHost\\Secret.AppHost.csproj";
    const redacted = redactKnownPaths(
        `Build failed for ${appHost} and C:\\repo\\src\\Internal Data\\credentials.json`,
        [workspace, appHost],
    );
    assert.equal(redacted, "Build failed for [path withheld] and [path withheld]");
    assert.equal(
        redactKnownPaths("Build failed for C:\\repo\\src\\App.csproj is invalid", [workspace]),
        "Build failed for [path withheld] is invalid",
    );
    assert.equal(
        redactKnownPaths("open /Users/dev/repo/src/Internal Data/credentials.json failed", ["/Users/dev/repo"]),
        "open [path withheld] failed",
    );
});

test("relativizeWorkspacePaths shows workspace paths relative to the workspace", () => {
    const workspace = "C:\\repo";
    assert.equal(
        relativizeWorkspacePaths("aspire start --apphost C:\\repo\\src\\App.AppHost\\App.AppHost.csproj --format Json", workspace),
        "aspire start --apphost src\\App.AppHost\\App.AppHost.csproj --format Json",
    );
    assert.equal(relativizeWorkspacePaths("cwd C:\\repo", workspace), "cwd .");
    assert.equal(
        relativizeWorkspacePaths("C:\\repo-other\\App.csproj and C:\\other\\App.csproj", workspace),
        "C:\\repo-other\\App.csproj and C:\\other\\App.csproj",
    );
    assert.equal(
        relativizeWorkspacePaths("/private/tmp/app/Program.cs and /tmp/app/Program.cs", "/tmp/app"),
        "/private/tmp/app/Program.cs and Program.cs",
        "the workspace root only matches where a path starts",
    );
});

test("parseLegacyPipelineSteps supports Aspire 13.5 available-step output", () => {
    assert.deepEqual(
        parseLegacyPipelineSteps(
            "Step '--format' not found in pipeline. Available steps: 'deploy', 'build',\n'publish-manifest' See logs at C:\\private\\cli.log",
        ),
        ["deploy", "build", "publish-manifest"],
    );
});

test("discoverConfiguredAppHosts resolves aspire.config.json without scanning private files", async () => {
    const root = await mkdtemp(join(tmpdir(), "aspire-apphosts-"));
    try {
        const appHostDirectory = join(root, "Sample.AppHost");
        const nestedDirectory = join(root, "src", "Api");
        const appHostPath = join(appHostDirectory, "Sample.AppHost.csproj");
        await mkdir(appHostDirectory, { recursive: true });
        await mkdir(nestedDirectory, { recursive: true });
        await writeFile(appHostPath, "<Project />");
        await writeFile(join(root, "aspire.config.json"), JSON.stringify({
            appHost: { path: "Sample.AppHost/Sample.AppHost.csproj" },
        }));

        assert.deepEqual(await discoverConfiguredAppHosts(nestedDirectory), [appHostPath]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("workspace fallback discovers file-based TypeScript AppHosts with mts extensions", async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "aspire-mts-apphost-"));
    try {
        // Keep all ten ancestor probes inside the fixture.
        const root = join(fixtureRoot, ...Array(10).fill("scope"));
        await mkdir(root, { recursive: true });
        await writeFile(join(fixtureRoot, "Outside.AppHost.csproj"), "<Project />");
        await writeFile(join(fixtureRoot, "aspire.config.json"), JSON.stringify({
            appHost: { path: "Outside.AppHost.csproj" },
        }));
        const nestedDirectory = join(root, "nested");
        const directAppHost = join(root, "apphost.mts");
        const nestedAppHost = join(nestedDirectory, "apphost.mts");
        await mkdir(nestedDirectory);
        await writeFile(directAppHost, "export default {};");
        await writeFile(nestedAppHost, "export default {};");

        assert.deepEqual(
            new Set(await discoverConfiguredAppHosts(root)),
            new Set([directAppHost, nestedAppHost]),
        );
    } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
    }
});

test("workspace fallback recognizes source AppHost casing at either scan depth", async (t) => {
    for (const fileName of ["AppHost.cs", "AppHost.ts", "AppHost.mts", "APPHOST.MTS", "apphost.go", "AppHost.go"]) {
        await t.test(fileName, async () => {
            const fixtureRoot = await mkdtemp(join(tmpdir(), "aspire-cased-apphost-"));
            try {
                const root = join(fixtureRoot, ...Array(10).fill("scope"));
                const nestedDirectory = join(root, "nested");
                await mkdir(nestedDirectory, { recursive: true });
                const directAppHost = join(root, fileName);
                const nestedAppHost = join(nestedDirectory, fileName);
                await writeFile(directAppHost, "");
                await writeFile(nestedAppHost, "");
                await writeFile(join(root, `${fileName}.bak`), "");
                await mkdir(join(root, "unrelated"));
                await writeFile(join(root, "unrelated", "worker.mts"), "");

                assert.deepEqual(
                    new Set(await discoverConfiguredAppHosts(root)),
                    new Set([directAppHost, nestedAppHost]),
                );
            } finally {
                await rm(fixtureRoot, { recursive: true, force: true });
            }
        });
    }
});

test("workspace fallback preserves root source symlinks and ignores dangling links", {
    skip: process.platform === "win32",
}, async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "aspire-linked-apphost-"));
    try {
        const root = join(fixtureRoot, ...Array(10).fill("scope"));
        await mkdir(root, { recursive: true });
        const target = join(fixtureRoot, "source.mts");
        const appHostPath = join(root, "apphost.mts");
        await writeFile(target, "");
        await symlink(target, appHostPath);
        await symlink(join(fixtureRoot, "missing.ts"), join(root, "apphost.ts"));

        assert.deepEqual(await discoverConfiguredAppHosts(root), [appHostPath]);
    } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
    }
});

test("normalizeLsPayload preserves buildability without exposing candidate paths publicly", () => {
    const candidates = normalizeLsPayload([
        { path: repoPath("First.AppHost", "First.AppHost.csproj"), language: "csharp", status: "buildable" },
        { path: repoPath("apphost.ts"), language: "typescript/nodejs", status: "possibly-unbuildable" },
        { path: repoPath("go-apphost", "apphost.go"), language: "go", status: "buildable" },
    ]);

    assert.equal(candidates[0].displayName, "First");
    assert.equal(candidates[0].buildable, true);
    assert.equal(candidates[1].buildable, false);
    assert.equal(candidates[1].displayName, "repo");
    assert.equal(candidates[2].displayName, "go-apphost");
    assert.notEqual(candidates[0].id, candidates[1].id);
    assert.equal(defaultCwdForAppHost(repoPath("go-apphost", "apphost.go")), repoPath("go-apphost"),
        "Go AppHost operations run from its directory, not the file");
});

test("buildResourceTree follows VS Code child ordering and command visibility", () => {
    const resources = projectDescribePayload({
        resources: [
            {
                name: "postgres",
                displayName: "postgres",
                resourceType: "Container",
                state: "Running",
                healthStatus: "Healthy",
                properties: {
                    "terminal.enabled": "true",
                    "terminal.replicaIndex": "3",
                },
                urls: [
                    { name: "tcp", displayName: "TCP", url: "tcp://localhost:5432", isInternal: false },
                    { name: "postgres", displayName: "Postgres", url: "postgres://admin:secret@localhost:5432/app", isInternal: false },
                    { name: "unsafe", displayName: "Unsafe", url: "javascript:alert(1)", isInternal: false },
                ],
                healthReports: { ready: { status: "Healthy" } },
                commands: {
                    visible: { displayName: "Visible", visibility: "UI, Api", state: "Enabled", sortOrder: 2 },
                    disabled: { displayName: "Disabled", visibility: "UI", state: "Disabled", sortOrder: 1 },
                    apiOnly: { displayName: "API only", visibility: "Api", state: "Enabled", sortOrder: 0 },
                },
            },
            {
                name: "vacations",
                displayName: "vacations",
                resourceType: "PostgresDatabaseResource",
                state: "Running",
                relationships: [{ type: "Parent", resourceName: "postgres" }],
            },
        ],
    }).resources;

    const [postgres] = buildResourceTree(resources, "host");
    assert.equal(postgres.label, "postgres");
    assert.equal(postgres.statusLabel, "Running");
    assert.equal(postgres.healthLabel, "Healthy");
    assert.equal(postgres.terminalEnabled, true);
    assert.equal(postgres.terminalReplicaIndex, "3");
    assert.deepEqual(postgres.children.map((child) => child.kind), [
        "resource",
        "endpoint",
        "endpoint",
        "health-group",
        "commands-group",
    ]);
    assert.equal(postgres.children[1].href, undefined);
    assert.equal(postgres.children[1].statusLabel, "localhost:5432");
    assert.equal(postgres.children[2].href, undefined);
    assert.equal(postgres.children[2].statusLabel, "localhost:5432");
    assert.doesNotMatch(postgres.children[2].description, /admin|secret/);
    assert.equal(postgres.children.some((child) => child.label === "Unsafe"), false);
    const commands = postgres.children.at(-1).children;
    assert.deepEqual(commands.map((command) => command.label), ["Disabled", "Visible"]);
    assert.equal(commands[0].disabled, true);
});

test("buildWorkspaceTree flattens one running host and minimizes mixed grouping", () => {
    const [candidateA, candidateB] = normalizeLsPayload([
        { path: repoPath("A.AppHost", "A.AppHost.csproj"), language: "csharp", status: "buildable" },
        { path: repoPath("B.AppHost", "B.AppHost.csproj"), language: "csharp", status: "buildable" },
    ]);
    const runningA = { ...candidateA, status: "running", runtimeId: candidateA.id };
    const models = new Map([[candidateA.id, {
        resources: projectDescribePayload({ resources: [{ name: "api", resourceType: "Project", state: "Running" }] }).resources,
        summary: { total: 1 },
    }]]);

    const mixed = buildWorkspaceTree({
        candidates: [candidateA, candidateB],
        runningHosts: [runningA],
        models,
    });

    assert.deepEqual(mixed.map((node) => node.kind), ["apphost-running", "apphost-idle"]);
    assert.equal(mixed[0].children.some((child) => child.kind === "resources-group"), false);
    assert.equal(mixed[0].children.some((child) => child.kind === "resource"), true);

    const idleOnly = buildWorkspaceTree({
        candidates: [candidateA, candidateB],
        runningHosts: [],
    });
    assert.deepEqual(idleOnly.map((node) => node.label), ["A", "B"]);
    assert.ok(idleOnly.every((node) => node.kind === "apphost-idle"));
});

test("unbuildable Workspace AppHosts retain source and explain disabled operations", () => {
    const [candidate] = normalizeLsPayload([{
        path: repoPath("Broken.AppHost", "Broken.AppHost.csproj"),
        language: "csharp",
        status: "possibly-unbuildable",
    }]);
    candidate.relativePath = "Broken.AppHost/Broken.AppHost.csproj";

    const [node] = buildWorkspaceTree({
        candidates: [candidate],
        runningHosts: [],
    });

    assert.deepEqual(node.actions, ["source"]);
    assert.equal(node.description, "C# · Needs attention");
    assert.match(node.unavailableActionReason, /could not confirm.*buildable/i);
    assert.equal(node.unavailableActionLabel, "Build not confirmed");
    assert.equal("relativePath" in node, false);
    assert.equal(node.workspaceLocation, "Broken.AppHost");
    assert.equal(node.locationTitle, "Broken.AppHost/Broken.AppHost.csproj");
});

test("combineWorkspaceAppHosts excludes stopped ps records from the running tree", () => {
    const [candidate] = normalizeLsPayload([
        { path: repoPath("A.AppHost", "A.AppHost.csproj"), language: "csharp", status: "buildable" },
    ]);
    const [stopped] = normalizePsPayload([
        { appHostPath: candidate.appHostPath, appHostPid: 123, status: "stopped" },
    ]);
    const combined = combineWorkspaceAppHosts([candidate], [stopped]);
    assert.equal(combined.running.length, 0);
    assert.equal(combined.idle.length, 1);
});

test("buildGlobalTree retains a healthy host beside a failed host", () => {
    const hosts = normalizePsPayload([
        { appHostPath: appsPath("A.AppHost", "A.AppHost.csproj"), appHostPid: 1, status: "running" },
        { appHostPath: appsPath("B.AppHost", "B.AppHost.csproj"), appHostPid: 2, status: "running" },
    ]);
    const models = new Map([
        [hosts[0].id, {
            resources: projectDescribePayload({ resources: [{ name: "api", resourceType: "Project", state: "Running" }] }).resources,
        }],
        [hosts[1].id, { resources: [], error: "describe failed", stale: false }],
    ]);

    const tree = buildGlobalTree({ runningHosts: hosts, models });
    assert.equal(tree.length, 2);
    assert.equal(tree.find((node) => node.label === "A").children.some((child) => child.kind === "resources-group"), true);
    assert.equal(tree.find((node) => node.label === "B").children.at(-1).kind, "error");
});

test("filterTree keeps ancestors of matching descendants", () => {
    const tree = [{
        id: "host",
        label: "AppHost",
        description: "",
        children: [{
            id: "resources",
            label: "Resources",
            description: "",
            children: [{ id: "api", label: "checkout-api", description: "Project", children: [] }],
        }],
    }];
    const result = filterTree(tree, "checkout");
    assert.equal(result[0].label, "AppHost");
    assert.equal(result[0].children[0].label, "Resources");
    assert.equal(result[0].children[0].children[0].label, "checkout-api");
    assert.equal(result[0].defaultExpanded, true);
});

test("duplicate AppHosts expose stable recognizable hints without their full paths", () => {
    const records = normalizePsPayload(["checkout-one", "checkout-two"].map((checkout) => ({
        appHostPath: repoPath(checkout, "Commerce.AppHost", "Commerce.AppHost.csproj"),
        status: "running",
    })));
    const first = records.map((record) => publicAppHost(record));
    assert.equal(first[0].displayName, first[1].displayName);
    assert.notEqual(first[0].identityHint, first[1].identityHint);
    for (const [index, checkout] of ["checkout-one", "checkout-two"].entries()) {
        assert.ok(first[index].identityHint.includes(checkout));
        assert.equal(first[index].identityHint.includes(syntheticRepoRoot), false);
    }
    const reordered = [...records].reverse().map((record) => publicAppHost(record));
    assert.deepEqual(reordered, [...first].reverse());
    const roots = buildGlobalTree({ runningHosts: records, models: new Map() });
    for (const root of roots) {
        assert.equal(root.identityHint, first.find((record) => record.id === root.appHostId).identityHint);
        const checkout = root.appHostId === records[0].id ? "checkout-one" : "checkout-two";
        assert.equal(root.locationHint, `${checkout}/Commerce.AppHost`);
        assert.ok(root.locationTitle.endsWith(root.locationHint));
        assert.equal(root.locationTitle.includes(syntheticRepoRoot), false);
    }
    const [single] = buildGlobalTree({ runningHosts: records.slice(0, 1), models: new Map() });
    assert.equal(single.locationHint, undefined);
});

test("mapWithConcurrency never exceeds the configured fanout", async () => {
    let active = 0;
    let peak = 0;
    const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 4, async (value) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        return value * 2;
    });

    assert.equal(peak, 4);
    assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14]);
});

test("runWithOptionalFlagFallback retries only unsupported optional flags", async () => {
    const invocations = [];
    const result = await runWithOptionalFlagFallback(async (args) => {
        invocations.push(args);
        return invocations.length === 1
            ? { ok: true, stdout: "Resource '--include-disabled-commands' not found." }
            : { ok: true, data: { resources: [] } };
    }, [
        "describe",
        "--include-disabled-commands",
        "--format",
        "Json",
    ], "--include-disabled-commands");

    assert.equal(result.ok, true);
    assert.equal(result.optionalFlagFallbackUsed, true);
    assert.deepEqual(invocations, [
        ["describe", "--include-disabled-commands", "--format", "Json"],
        ["describe", "--format", "Json"],
    ]);
});

test("optional flag fallback does not repeat genuine failures", async () => {
    assert.equal(
        optionalFlagIsUnsupported(
            { ok: false, error: "Unrecognized command or argument '--new-flag'." },
            "--new-flag",
        ),
        true,
    );
    assert.equal(
        optionalFlagIsUnsupported({ ok: false, error: "AppHost build failed." }, "--new-flag"),
        false,
    );

    let invocations = 0;
    const result = await runWithOptionalFlagFallback(async () => {
        invocations++;
        return { ok: false, error: "Aspire CLI timed out after 30 seconds." };
    }, ["describe", "--new-flag"], "--new-flag");
    assert.equal(result.ok, false);
    assert.equal(invocations, 1);
});

test("SnapshotGeneration rejects superseded refresh publications", () => {
    const generation = new SnapshotGeneration();
    const first = generation.next();
    const second = generation.next();
    assert.equal(generation.isCurrent(first), false);
    assert.equal(generation.isCurrent(second), true);
    generation.invalidate();
    assert.equal(generation.isCurrent(second), false);
});

test("AppHostOperationCoordinator serializes one host without blocking another", async () => {
    const coordinator = new AppHostOperationCoordinator();
    let releaseA;
    const operationA = coordinator.run("a", { label: "Starting..." }, () =>
        new Promise((resolve) => { releaseA = resolve; }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(coordinator.isBusy("a"), true);
    assert.equal(coordinator.isBusy("b"), false);
    await assert.rejects(
        coordinator.run("a", { label: "Stopping..." }, async () => {}),
        (error) => error.code === "apphost_busy",
    );
    await coordinator.run("b", { label: "Publishing..." }, async () => "b");
    releaseA("a");
    assert.equal(await operationA, "a");
    assert.equal(coordinator.isBusy("a"), false);
});

test("dynamic command input metadata remains authoritative until its base changes", () => {
    const store = new CommandInputMetadataStore();
    const baseInputs = [
        {
            name: "environment",
            label: "Environment",
            inputType: "Choice",
            required: true,
            options: [{ value: "dev", label: "Development" }],
        },
        {
            name: "key",
            label: "Key",
            inputType: "Text",
            required: true,
            disabled: true,
        },
    ];
    const loadedInputs = [
        {
            ...baseInputs[0],
            options: [...baseInputs[0].options, { value: "prod", label: "Production" }],
        },
        {
            ...baseInputs[1],
            disabled: false,
        },
    ];
    const identity = { appHostId: "host", resourceName: "api", commandName: "deploy" };
    store.set({ ...identity, baseInputs, inputs: loadedInputs });

    const currentInputs = store.inputsFor({ ...identity, baseInputs });
    const validation = validateCommandArguments(
        { argumentInputs: currentInputs },
        { environment: "prod", key: "value" },
    );
    assert.equal(validation.ok, true);
    assert.equal(validation.values.key, "value");
    assert.equal(store.inputsFor({ ...identity, baseInputs: [...baseInputs, { name: "new" }] }), undefined);
});

test("KeyedTaskQueue applies same-command work in issue order", async () => {
    const queue = new KeyedTaskQueue();
    let releaseFirst;
    const order = [];
    const first = queue.run("command", async () => {
        order.push("first-start");
        await new Promise((resolve) => { releaseFirst = resolve; });
        order.push("first-end");
    });
    const second = queue.run("command", async () => {
        order.push("second");
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ["first-start"]);
    releaseFirst();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["first-start", "first-end", "second"]);
});

test("AppHost operation identity is stable across source and project paths", () => {
    assert.equal(
        appHostOperationKey(repoPath("Sample.AppHost", "Sample.AppHost.csproj")),
        appHostOperationKey(repoPath("Sample.AppHost", "AppHost.cs")),
    );
    assert.equal(
        appHostOperationKey(repoPath("Sample.AppHost")),
        appHostOperationKey(repoPath("Sample.AppHost", "Sample.AppHost.csproj")),
    );
    assert.notEqual(
        appHostOperationKey(repoPath("Sample.AppHost")),
        appHostOperationKey(repoPath("Other.AppHost")),
    );
});

test("directory AppHost inputs resolve to a concrete project", async () => {
    const root = await mkdtemp(join(tmpdir(), "aspire-apphost-path-"));
    try {
        const appHostDirectory = join(root, "Sample.AppHost");
        const projectPath = join(appHostDirectory, "Sample.AppHost.csproj");
        await mkdir(appHostDirectory);
        await writeFile(projectPath, "<Project />");

        assert.equal(await resolveRequestedAppHostPath(appHostDirectory, root), projectPath);
        assert.equal(await resolveRequestedAppHostPath(projectPath, root), projectPath);
        await assert.rejects(
            resolveRequestedAppHostPath(join(root, "missing"), root),
            /does not exist/,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("canvas source carries the confirmed direction and protected data routes", async () => {
    const root = new URL("../extensions/aspire-apphosts/", import.meta.url);
    const [html, client, styles, provider, model, sharedStyles] = await Promise.all([
        import("node:fs/promises").then(({ readFile }) => readFile(new URL("ui/index.html", root), "utf8")),
        import("node:fs/promises").then(({ readFile }) => readFile(new URL("ui/app.js", root), "utf8")),
        import("node:fs/promises").then(({ readFile }) => readFile(new URL("ui/styles.css", root), "utf8")),
        import("node:fs/promises").then(({ readFile }) => readFile(new URL("extension.mjs", root), "utf8")),
        import("node:fs/promises").then(({ readFile }) => readFile(new URL("lib/app-model.mjs", root), "utf8")),
        import("node:fs/promises").then(({ readFile }) => readFile(new URL("../assets/canvas/theme.css", import.meta.url), "utf8")),
    ]);

    assert.match(html, /THESIS: Aspire's operational model becomes a canvas-native workspace/);
    assert.match(html, />Aspire AppHosts</);
    assert.match(html, /<title>Aspire AppHosts<\/title>/);
    assert.match(provider, /const CANVAS_ID = "aspire-apphosts";/);
    assert.match(provider, /const DEFAULT_INSTANCE = "aspire-apphosts-main";/);
    assert.match(provider, /displayName: "Aspire AppHosts"/);
    assert.match(provider, /return \{ title: "Aspire AppHosts"/);
    assert.match(provider, /name: "open_aspire_apphosts"/);
    assert.match(provider, /canvasId: CANVAS_ID/);
    assert.match(provider, /canvases: \[appHostsCanvas\]/);
    assert.match(provider, /available through 'open_aspire_apphosts'/);
    assert.match(provider, /const AUTH_HEADER = "x-aspire-apphosts-token";/);
    assert.match(client, /const AUTH_HEADER = "x-aspire-apphosts-token";/);
    assert.match(html, /class="model-view"/);
    assert.match(client, /\/api\/copilot-context/);
    assert.match(client, /\/api\/open-dashboard/);
    assert.match(client, /\/api\/open-dashboard-view/);
    assert.match(client, /\/api\/open-endpoint/);
    assert.match(client, /\/api\/open-terminal/);
    assert.match(client, /\/api\/command/);
    assert.match(client, /host-action-bar/);
    assert.match(client, /Add to chat/);
    assert.match(provider, /name: "get_added_context"/);
    assert.match(provider, /call the 'get_added_context' action/);
    assert.match(client, /resource-board/);
    assert.match(client, /renderedAppHostId/);
    assert.match(client, /actionMenuTrigger/);
    assert.match(client, /hideActionMenu\(\{ restoreFocus: true \}\)/);
    assert.doesNotMatch(client, /dashboardActionChip/);
    assert.doesNotMatch(client, /"Diagnostics"/);
    assert.match(client, /shortLabel/);
    assert.match(client, /CONFIRMATIONS/);
    assert.match(client, /unavailableActionReason/);
    assert.match(client, /clearActiveCommand\(\)/);
    assert.match(client, /cachedInputs.*baseInputs/s);
    assert.match(client, /input\.value/);
    assert.match(client, /pruneCommandDraft/);
    assert.match(client, /dynamicLoadGenerations/);
    assert.match(client, /focusCommandPanel/);
    assert.match(client, /confirmationCancel/);
    assert.match(client, /document\.startViewTransition/);
    assert.match(client, /is-mode-switching/);
    assert.doesNotMatch(client, /class: "resource-card/);
    assert.match(client, /navigator\.clipboard\?\.writeText/);
    assert.match(client, /class: "resource-row-main"/);
    assert.match(client, /class: "inspector-facts"/);
    assert.match(client, /No health checks/);
    assert.match(client, /Console logs/);
    assert.match(client, /Structured logs/);
    assert.match(client, /Traces/);
    assert.match(client, /Metrics/);
    assert.match(sharedStyles, /--border-strong:/);
    assert.match(styles, /view-transition-name: app-model-surface/);
    assert.doesNotMatch(styles, /\.resource-card/);
    const resourceBoardStyles = styles.slice(
        styles.indexOf(".resource-board {"),
        styles.indexOf(".resource-board.is-inspecting"),
    );
    assert.match(resourceBoardStyles, /grid-template-rows:\s*minmax\(0, 1fr\)/);
    assert.doesNotMatch(resourceBoardStyles, /grid-auto-rows:\s*1fr/);
    assert.match(styles, /\.endpoint-actions[\s\S]*flex:\s*0 1 auto/);
    assert.match(styles, /\.endpoint-actions \.chip-status[\s\S]*color:\s*var\(--muted\)/);
    assert.match(styles, /\.detail-chip > span:not\(\.chip-status\)[\s\S]*text-overflow:\s*ellipsis/);
    assert.match(model, /statusLabel:\s*address/);
    assert.doesNotMatch(client, /graph|appModelView|role: "tablist"/i);
    assert.doesNotMatch(styles, /graph-|relationship-|app-model-tab|view-tabs/);
    assert.match(client, /class: "roster-header roster-section-header"/);
    assert.match(client, /"Depends on"/);
    assert.match(client, /"Used by"/);
    assert.match(provider, /CommandInputMetadataStore/);
    assert.match(provider, /sendAttachmentsToMessage/);
    assert.match(provider, /type: "extension_context"/);
    assert.match(provider, /name: "get_added_context"/);
    assert.match(provider, /call the 'get_added_context' action/);
    assert.match(provider, /canvasId: "browser"/);
    assert.match(provider, /canvasId: "terminal"/);
    assert.match(provider, /buildDashboardViewUrl/);
    assert.match(provider, /buildTerminalAttachCommand/);
    assert.match(provider, /privateDashboardUrl/);
    assert.match(provider, /KeyedTaskQueue/);
    assert.match(provider, /submittedSecretValues/);
    assert.match(provider, /optionalFlagFallbackUsed/);
    assert.match(provider, /status: hasRoots \? "stale" : "error"/);
    assert.match(provider, /Content-Security-Policy/);
    assert.match(provider, /error\?\.status === 413 \? 413 : 400/);
    assert.match(provider, /error\.closeRequest = true/);
    assert.match(provider, /req\.pause\(\)/);
    assert.match(provider, /res\.setHeader\("Connection", "close"\)/);
    assert.match(provider, /req\.socket\.end\(\)/);
    assert.match(provider, /setTimeout\(\(\) => req\.destroy\(\), 100\)/);
    assert.match(provider, /const showProgress = force \|\| entry\.state\.status === "loading"/);
    assert.doesNotMatch(provider, /showProgress = force \|\| entry\.state\.roots\.length === 0/);
    assert.equal(client.includes('querySelector("[data-apphost-primary]")'), false);
    assert.equal(client.includes('querySelector("[data-apphost-primary]:not([disabled])")'), true);

    const buildRootsSource = provider.slice(
        provider.indexOf("function buildRoots"),
        provider.indexOf("function setHostRecords"),
    );
    assert.equal((buildRootsSource.match(/combineWorkspaceAppHosts/g) ?? []).length, 1);

    const copyHandler = client.slice(
        client.indexOf("async function copyResourceName"),
        client.indexOf("function setModeButtons"),
    );
    const nodeActionHandler = client.slice(
        client.indexOf("async function executeNodeAction"),
        client.indexOf("async function choosePipelineStep"),
    );
    assert.doesNotMatch(copyHandler, /DASHBOARD_VIEW_ACTIONS|\/api\/open-dashboard-view/);
    assert.match(nodeActionHandler, /DASHBOARD_VIEW_ACTIONS/);
    assert.match(nodeActionHandler, /\/api\/open-dashboard-view/);
});

test("canvas header links the compact Aspire mark with accessible interaction styles", async () => {
    const root = new URL("../extensions/aspire-apphosts/ui/", import.meta.url);
    const { readFile } = await import("node:fs/promises");
    const [html, styles, sharedStyles] = await Promise.all([
        readFile(new URL("index.html", root), "utf8"),
        readFile(new URL("styles.css", root), "utf8"),
        readFile(new URL("../assets/canvas/theme.css", import.meta.url), "utf8"),
    ]);
    const brandLink = html.match(/<a\b[^>]*class="brand-mark canvas-brand"[^>]*>[\s\S]*?<\/a>/)?.[0];
    assert.ok(brandLink, "The Aspire mark must be an actionable link.");
    assert.match(brandLink, /href="https:\/\/aspire\.dev\/"/);
    assert.match(brandLink, /target="_blank"/);
    assert.match(brandLink, /rel="noopener noreferrer"/);
    assert.match(brandLink, /aria-label="Visit Aspire\.dev \(opens in a new tab\)"/);
    assert.match(brandLink, /<svg class="canvas-icon"\s+width="22"\s+height="22"\s+viewBox="0 0 32 32"/);
    assert.match(brandLink, /aria-hidden="true"\s+focusable="false"/);
    assert.match(brandLink, /<use href="\/canvas-icons\.svg#aspire"><\/use>/);
    assert.match(sharedStyles, /a\[href\].*\[tabindex\]\):focus-visible\s*\{\s*outline: 2px solid var\(--focus\);\s*outline-offset: 2px;/);
    assert.match(sharedStyles, /\.canvas-brand:hover\s*\{\s*background: var\(--surface-muted\);/);
    assert.match(sharedStyles, /\.canvas-brand:active\s*\{\s*background: var\(--surface-inset\);/);
    assert.match(sharedStyles, /@media \(max-width: 760px\), \(pointer: coarse\)\s*\{\s*\.canvas-brand\s*\{\s*width: 40px;\s*height: 40px;/);
});

test("canvas uses a focused Workspace and Global resource board instead of an explorer tree", async () => {
    const [html, client] = await Promise.all([
        import("node:fs/promises").then(({ readFile }) => readFile(
            new URL("../extensions/aspire-apphosts/ui/index.html", import.meta.url),
            "utf8",
        )),
        import("node:fs/promises").then(({ readFile }) => readFile(
            new URL("../extensions/aspire-apphosts/ui/app.js", import.meta.url),
            "utf8",
        )),
    ]);

    assert.match(html, />Workspace</);
    assert.match(html, />Global</);
    assert.match(client, /apphost-switcher/);
    assert.match(client, /resource-board/);
    assert.doesNotMatch(html, /role="tree"|>Graph</);
});
