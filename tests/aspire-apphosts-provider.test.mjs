import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { openSystemBrowser } from "../extensions/aspire-apphosts/lib/browser.mjs";
import {
    CommandInputMetadataStore,
    appHostIdentityHint,
    buildAppHostTreeNode,
    createAspireCliRunner,
    createStoppedAppHost,
    processOutputSecrets,
    publicAppHost,
    redactProcessOutput,
    resolveCliExecutable,
    runProcess,
    sanitizeCommandArgumentInputs,
    splitProcessOutput,
    streamProcess,
    validateCommandArguments,
} from "../extensions/aspire-apphosts/lib/app-model.mjs";

const baseInputs = sanitizeCommandArgumentInputs([
    { name: "environment", inputType: "Choice", options: ["prod", "dev"], required: true },
    { name: "key", inputType: "SecretText", dynamicLoading: { dependsOnInputs: ["environment"] } },
]);
const identity = { appHostId: "one", resourceName: "api", commandName: "deploy", baseInputs };

test("AppHost identity hints are recognizable, bounded, sanitized, and stable across root/public projections", () => {
    const one = createStoppedAppHost(resolve("tests", "fixtures", "checkout-one", "Demo.AppHost", "Demo.AppHost.csproj"));
    const two = createStoppedAppHost(resolve("tests", "fixtures", "checkout-two", "Demo.AppHost", "Demo.AppHost.csproj"));
    assert.match(appHostIdentityHint(one), /checkout-one/);
    assert.match(appHostIdentityHint(two), /checkout-two/);
    assert.notEqual(appHostIdentityHint(one), appHostIdentityHint(two));
    assert.equal(buildAppHostTreeNode(one).identityHint, publicAppHost(one).identityHint);
    const sameBasename = createStoppedAppHost(resolve("tests", "fixtures", "another", "checkout-one", "Demo.AppHost", "Demo.AppHost.csproj"));
    assert.notEqual(appHostIdentityHint(one), appHostIdentityHint(sameBasename), "stable IDs distinguish identical directory hints");
    const unsafe = createStoppedAppHost(resolve("tests", "fixtures", `token=dummy\u0001\u202e\u2028\u200b\u034f-private-${"x".repeat(200)}`, "Demo.AppHost", "Demo.AppHost.csproj"));
    const hint = appHostIdentityHint(unsafe);
    assert.ok(hint.length <= 100);
    assert.doesNotMatch(hint, /dummy|private|[\u0000-\u001f\\\/]/);
    assert.doesNotMatch(hint, /[\u2028\u2029\p{Cf}\p{Default_Ignorable_Code_Point}]/u);
    const bidi = createStoppedAppHost(resolve("tests", "fixtures", "safe\u202eevil\u2028name", "Demo.AppHost", "Demo.AppHost.csproj"));
    assert.match(appHostIdentityHint(bidi), /^safeevilname · /);
});

test("metadata authority is bound to dependencies, successful loads, and the current schema", () => {
    const store = new CommandInputMetadataStore();
    const prod = { environment: "prod" };
    const dev = { environment: "dev" };
    const required = baseInputs.map((input) => input.name === "key" ? { ...input, required: true } : input);
    const disabled = baseInputs.map((input) => input.name === "key" ? { ...input, disabled: true } : input);
    assert.equal(store.executionInputsFor(identity, prod), undefined);
    store.set({ ...identity, inputs: required, values: prod });
    assert.equal(validateCommandArguments({ argumentInputs: store.executionInputsFor(identity, prod) }, prod).ok, false);
    assert.equal(store.executionInputsFor(identity, dev), undefined);
    store.set({ ...identity, inputs: disabled, values: dev });
    assert.equal(store.executionInputsFor(identity, prod), undefined);
    const failed = store.beginLoad(identity);
    assert.equal(store.executionInputsFor(identity, dev), undefined);
    store.failLoad(identity, failed);
    assert.equal(store.executionInputsFor(identity, dev), undefined);
    assert.equal(store.inputsFor(identity), disabled, "display retains metadata without granting execution authority");
    store.set({ ...identity, inputs: required, values: prod });
    assert.equal(store.executionInputsFor({ ...identity, baseInputs: [...baseInputs, { name: "extra" }] }, prod), undefined);
});

test("newer loads supersede queued/in-flight loads without losing the latest schema", () => {
    const store = new CommandInputMetadataStore();
    const older = store.beginLoad(identity);
    const newerIdentity = { ...identity, baseInputs: [...baseInputs, { name: "new", inputType: "Text" }] };
    const newer = store.beginLoad(newerIdentity);
    assert.equal(store.isCurrentLoad(identity, older), false);
    store.failLoad(identity, older);
    assert.equal(store.isCurrentLoad(newerIdentity, newer), true);
    assert.equal(store.set({ ...identity, ticket: older, inputs: [], values: {} }), false);
    assert.equal(store.set({ ...newerIdentity, ticket: newer, inputs: baseInputs, values: { environment: "prod" } }), true);
    store.failLoad(newerIdentity, newer);
    assert.equal(store.executionInputsFor(newerIdentity, { environment: "prod" }), baseInputs);
});

test("loaded dependency graphs and secret dependencies participate in metadata authority", () => {
    const store = new CommandInputMetadataStore();
    const inputs = sanitizeCommandArgumentInputs([
        ...baseInputs,
        { name: "region", inputType: "Text", dynamicLoading: { dependsOnInputs: ["key"] } },
    ]);
    const values = { environment: "prod", key: "dummy-private-key", region: "east" };
    store.set({ ...identity, inputs, values });
    assert.equal(store.executionInputsFor(identity, values), inputs);
    assert.equal(store.executionInputsFor(identity, { ...values, key: "another-key" }), undefined);
    assert.equal(store.executionInputsFor(identity, { ...values, region: "west" }), inputs, "non-dependencies do not invalidate authority");
    assert.doesNotMatch(JSON.stringify(store), /dummy-private-key/);
});

test("native executable invocation preserves JSON, quotes, empty tokens, and shell metacharacters", async () => {
    const args = ['--json={"message":"say \\"hello\\""}', '--label=he said "hello"', "", ";&$()'%!"];
    const result = await runProcess(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", "--", ...args], {
        timeoutMs: 10_000,
    });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(JSON.parse(result.stdout), args);
});

for (const command of ["aspire.exe", "aspire-13.6"]) {
    test(`Windows CLI resolution finds ${command} on PATH, ignoring working-directory copies`, { skip: process.platform !== "win32" }, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "aspire-cli-resolve-"));
        t.after(() => rm(root, { recursive: true, force: true }));
        const installed = join(root, "installed");
        const workspace = join(root, "workspace");
        const executableName = command.endsWith(".exe") ? command : `${command}.exe`;
        // Placeholders are never executed, so cleanup cannot race a released executable image.
        for (const directory of [installed, workspace, join(workspace, "Demo.AppHost")]) {
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, executableName), "");
        }
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
        env.Path = installed;
        assert.equal(await resolveCliExecutable(command, env), join(installed, executableName));
    });
}

test("Windows native launcher spawns the PATH executable, not a working-directory decoy", { skip: process.platform !== "win32" }, async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), "aspire-cli-launch-"));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    // An empty decoy fails to launch if the search falls back to the working directory.
    await writeFile(join(workspace, "node.exe"), "");
    const searchPolicy = Object.entries(process.env).filter(([key]) => key.toUpperCase() === "NODEFAULTCURRENTDIRECTORYINEXEPATH");
    // Exercise Windows' default search policy even when the test host disables it.
    for (const [key] of searchPolicy) delete process.env[key];
    try {
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
        env.Path = dirname(process.execPath);
        const result = await createAspireCliRunner({ command: "node" })
            .run(["-e", "process.stdout.write(process.execPath)"], { cwd: workspace, env });
        assert.equal(result.ok, true, result.error);
        assert.equal(result.stdout, process.execPath);
    } finally {
        for (const [key, value] of searchPolicy) process.env[key] = value;
    }
});

test("process stdout preserves machine JSON while redacting only submitted secret values", async () => {
    const secret = "dummy-\"quoted\"\n😀-secret";
    const result = await runProcess(process.execPath, [
        "-e", "process.stdout.write(JSON.stringify({url:'https://localhost/login?t=private-runtime-token',value:process.argv[1]}));",
        secret,
    ], { sensitiveValues: [secret] });
    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(result.stdout), {
        url: "https://localhost/login?t=private-runtime-token", value: "[redacted]",
    }, "provider-side discovery URLs must remain valid JSON and preserve their private authentication");
});

for (const size of [32, 9_000]) {
    test(`process errors redact ${size}-character submitted secrets before truncation`, async () => {
        const secret = `DUMMY-${"abcdef0123456789".repeat(size)}`.slice(0, size);
        const result = await runProcess(process.execPath, [
            "-e", "process.stderr.write('Useful failure: '+process.argv[1]+'\\n'+'detail '.repeat(2000));process.exitCode=1;",
            secret,
        ], { sensitiveValues: [secret], timeoutMs: 10_000 });
        assert.equal(result.ok, false);
        assert.match(result.error, /Useful failure: \[redacted\]/);
        assert.doesNotMatch(JSON.stringify(result), new RegExp(secret.slice(0, 24)));
        assert.match(result.error, /\[output truncated\]/);
    });
}

test("output limits and timeouts never return secret fragments", async () => {
    const secret = `DUMMY-${"abcdef0123456789".repeat(600)}`;
    const result = await runProcess(process.execPath, [
        "-e", "process.stdout.write('before '+process.argv[1].slice(0,200));setTimeout(()=>process.stdout.write(process.argv[1].slice(200)),80);",
        secret,
    ], { sensitiveValues: [secret], maxOutputBytes: 512, timeoutMs: 10_000 });
    assert.equal(result.ok, false);
    assert.match(result.error, /output exceeded/);
    assert.doesNotMatch(JSON.stringify(result), /DUMMY-/);

    const timeout = await runProcess(process.execPath, [
        "-e", "process.stderr.write('before '+process.argv[1].slice(0,200));setTimeout(()=>{},10000);", secret,
    ], { sensitiveValues: [secret], timeoutMs: 1_500 });
    assert.equal(timeout.ok, false);
    assert.match(timeout.error, /timed out/);
    assert.doesNotMatch(JSON.stringify(timeout), /DUMMY-/);
});

test("interrupted output redacts partial secret tails after complete self-overlapping secrets", () => {
    const longSecret = `DUMMY-${"abcdef0123456789".repeat(600)}`;
    const long = processOutputSecrets([longSecret]);
    assert.equal(redactProcessOutput(`before ${longSecret.slice(0, 200)}`, long, true), "before [redacted]");
    assert.equal(redactProcessOutput(`before ${longSecret.slice(0, 200)}`, long, false), `before ${longSecret.slice(0, 200)}`,
        "completed runs keep text that only resembles a secret prefix");

    const overlapping = processOutputSecrets(["DUMMY-abcDUMMY-abc"]);
    assert.equal(redactProcessOutput("before DUMMY-abcDUMMY-abc", overlapping, true), "before [redacted]");
    assert.equal(redactProcessOutput("before DUMMY-abcDUMMY-", overlapping, true), "before [redacted]");
    assert.equal(redactProcessOutput("before DUMMY-DUMMY-DUMMY-", processOutputSecrets(["DUMMY-DUMMY-xyz123456789"]), true),
        "before DUMMY-[redacted]", "a failed partial match falls back to the longest repeated prefix");
});

test("live output holds a secret split across chunks until it can be redacted whole", () => {
    const feed = (secrets, chunks) => {
        let held = "";
        const emitted = [];
        for (const chunk of chunks) {
            const split = splitProcessOutput(held + chunk, secrets);
            emitted.push(split.text);
            held = split.held;
        }
        emitted.push(splitProcessOutput(held, secrets, true).text);
        return emitted.join("");
    };
    const overlapping = processOutputSecrets(["DUMMY-", "DUMMY-super-secret-value"]);
    assert.equal(feed(overlapping, ["DUMMY-super-", "secret-value\nafter DUMMY- done\n"]),
        "[redacted]\nafter [redacted] done\n");
    const longSecret = `DUMMY-${"abcdef0123456789".repeat(600)}`;
    assert.equal(feed(processOutputSecrets([longSecret]), ["before ", longSecret.slice(0, 200), `${longSecret.slice(200)} after`]),
        "before [redacted] after");
});

test("streamProcess rejects oversized complete lines before publishing them", async () => {
    const lines = [];
    const result = await new Promise((resolveResult) => {
        streamProcess(process.execPath, [
            "-e",
            "process.stdout.write('x'.repeat(256) + '\\n');",
        ], {
            maxLineBytes: 64,
            onLine: (line) => lines.push(line),
            onExit: resolveResult,
        });
    });

    assert.deepEqual(lines, []);
    assert.match(result.error, /exceeded 64 bytes/, "the rejection is reported even if the child already exited cleanly");
});

test("live output keeps a longer secret whole when a shorter overlapping secret arrives first", async () => {
    const chunks = [];
    const result = await runProcess(process.execPath, [
        "-e", "process.stdout.write('DUMMY-super-');setTimeout(()=>process.stdout.write('secret-value\\nafter DUMMY- done\\n'),80);",
    ], {
        sensitiveValues: ["DUMMY-", "DUMMY-super-secret-value"],
        timeoutMs: 10_000,
        onOutput: (stream, text) => chunks.push(text),
    });
    assert.equal(result.ok, true);
    const live = chunks.join("");
    assert.doesNotMatch(live, /super|secret-value/);
    assert.equal(live, "[redacted]\nafter [redacted] done\n");
});

test("launch failures redact submitted values without hiding useful diagnostics", async () => {
    const result = await runProcess("missing-DUMMY-PRIVATE-executable", [], { sensitiveValues: ["DUMMY-PRIVATE"] });
    assert.equal(result.ok, false);
    assert.ok(result.error);
    assert.doesNotMatch(result.error, /DUMMY-PRIVATE/);
});

function browserChild() {
    return Object.assign(new EventEmitter(), { unref() {} });
}

for (const [platform, command] of [["win32", "rundll32.exe"], ["darwin", "open"], ["linux", "xdg-open"]]) {
    test(`${platform} browser launches preserve the complete URL in one argument`, async () => {
        const url = "https://localhost/login?t=private-token&returnUrl=%2Ftraces&label=%22%3B%24()%25!";
        const calls = [];
        await openSystemBrowser(url, { platform, launch: (...args) => {
            calls.push(args);
            const child = browserChild();
            queueMicrotask(() => child.emit("spawn"));
            return child;
        } });
        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], command);
        assert.deepEqual(calls[0][1], platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url]);
    });
}

test("browser launch errors are actionable and do not expose private URL arguments", async () => {
    await assert.rejects(openSystemBrowser("https://localhost/login?t=private-token", {
        launch: () => { throw Object.assign(new Error("failed https://localhost/login?t=private-token"), { code: "ENOENT" }); },
    }), (error) => {
        assert.match(error.message, /ENOENT.*Check your default browser/);
        assert.doesNotMatch(error.message, /private-token|localhost/);
        return true;
    });
    const child = browserChild();
    const opening = openSystemBrowser("https://localhost", { launch: () => child });
    child.emit("error", Object.assign(new Error("failed https://localhost/login?t=private-token"), { code: "EACCES" }));
    child.emit("close", -1);
    await assert.rejects(opening, /EACCES.*Check your default browser/);
    let launched = false;
    await assert.rejects(openSystemBrowser("file:///private/file", {
        launch: () => { launched = true; },
    }), /Only HTTP and HTTPS/);
    assert.equal(launched, false);
});

test("browser launches wait for spawn but not the opener's lifetime", { timeout: 2000 }, async () => {
    const child = browserChild();
    let unreferenced = false;
    child.unref = () => { unreferenced = true; };
    let acknowledged = false;
    const opening = openSystemBrowser("https://localhost", { launch: () => child })
        .then(() => { acknowledged = true; });
    await Promise.resolve();
    assert.equal(acknowledged, false);
    child.emit("spawn");
    await opening;
    assert.equal(unreferenced, true);
    child.emit("close", 0);
});

test("browser launcher failures after spawn are reported once without exposing URLs", async () => {
    for (const [event, args, reason] of [
        ["close", [4, null], /exit code 4/],
        ["close", [null, "SIGTERM"], /signal SIGTERM/],
        ["error", [Object.assign(new Error("failed https://localhost/login?t=private-token"), { code: "EIO" })], /EIO/],
    ]) {
        const child = browserChild();
        const errors = [];
        const opening = openSystemBrowser("https://localhost/login?t=private-token", {
            launch: () => child,
            onError: (error) => errors.push(error),
        });
        child.emit("spawn");
        await opening;
        child.emit(event, ...args);
        child.emit("close", 4);
        assert.equal(errors.length, 1);
        assert.match(errors[0].message, reason);
        assert.match(errors[0].message, /Check your default browser/);
        assert.doesNotMatch(errors[0].message, /https?:\/\/|localhost|private-token/);
    }
});

test("provider HTTP, SDK callbacks, and platform boundaries", { timeout: 60_000 }, () => {
    const fixture = fileURLToPath(new URL("./fixtures/aspire-apphosts-provider-boundary.mjs", import.meta.url));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--experimental-vm-modules", "--test", "--test-reporter=tap", fixture], {
        env,
        encoding: "utf8",
        timeout: 50_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /# fail 0/);
});
