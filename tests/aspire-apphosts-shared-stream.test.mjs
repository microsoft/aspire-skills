import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, test } from "node:test";
import { createSharedCliRunner, shareCliStream } from "../extensions/aspire-apphosts/lib/shared-stream.mjs";
import { streamProcess } from "../extensions/aspire-apphosts/lib/app-model.mjs";

const moduleUrl = new URL("../extensions/aspire-apphosts/lib/shared-stream.mjs", import.meta.url).href;
const waitUntil = async (predicate, timeout = 5_000) => {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
        assert.ok(Date.now() < deadline, "timed out waiting for shared stream");
        await delay(10);
    }
};

async function worker(t, directory, identity = "same-stream") {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
        import { shareCliStream } from ${JSON.stringify(moduleUrl)};
        let observers;
        let handle;
        const subscribe = () => {
            handle = shareCliStream({
                directory: ${JSON.stringify(directory)}, identity: ${JSON.stringify(identity)}, kind: "describe",
                start(options) {
                    observers = options;
                    process.send({ type: "started" });
                    options.onLine(JSON.stringify({ name: "api", state: "Running" }));
                    return { kill() { process.send({ type: "stopped" }); } };
                },
                onLine: (line) => process.send({ type: "line", data: JSON.parse(line) }),
                onExit: (result) => process.send({ type: "exit", result }),
            });
        };
        process.on("message", (message) => {
            if (message === "unsubscribe") handle.kill();
            if (message === "subscribe") subscribe();
            if (message?.emit) observers.onLine(JSON.stringify(message.emit));
        });
        subscribe();
    `], { stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true });
    const messages = [];
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("message", (message) => messages.push(message));
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
            const exited = new Promise((done) => child.once("exit", done));
            child.kill();
            await exited;
        }
        assert.doesNotMatch(stderr, /Unhandled|SyntaxError/);
    });
    return { child, messages };
}

// Mirrors the broker's endpoint derivation so tests can reach or squat a stream's endpoint.
function streamEndpoint(directory, secret, identity) {
    const key = createHash("sha256").update(`v4\0${secret}\0${identity}`).digest("hex").slice(0, 32);
    const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\aspire-canvas-${key}` : join(directory, `${key}.sock`);
    return { key, endpoint };
}

// Stands in for a broker at a stream endpoint, waiting for a stopping broker to release it.
async function listenAt(t, endpoint, onConnection) {
    const sockets = new Set();
    const server = createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => {});
        onConnection(socket);
    });
    const deadline = Date.now() + 5_000;
    for (;;) {
        try {
            await new Promise((done, fail) => {
                server.once("error", fail);
                server.listen(endpoint, () => {
                    server.off("error", fail);
                    done();
                });
            });
            break;
        } catch (error) {
            if (error.code !== "EADDRINUSE" || Date.now() >= deadline) throw error;
            await delay(25);
        }
    }
    t.after(async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise((done) => server.close(done));
    });
}

// Stands in for a broker that proves the shared secret; `onVerified` decides what follows a valid client proof.
async function fakeBroker(t, directory, identity, onVerified) {
    const secret = randomBytes(32).toString("hex");
    await writeFile(join(directory, "secret"), secret, { mode: 0o600 });
    const { key, endpoint } = streamEndpoint(directory, secret, identity);
    const prove = (role, clientNonce, serverNonce) => createHmac("sha256", secret)
        .update(`${role}\0${key}\0${clientNonce}\0${serverNonce}`).digest("hex");
    const broker = { connections: 0, verified: 0 };
    await listenAt(t, endpoint, (socket) => {
        const index = broker.connections++;
        const serverNonce = randomBytes(32).toString("hex");
        let pending = "";
        let clientNonce;
        let verified = false;
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => {
            pending += chunk;
            let newline;
            while (!verified && (newline = pending.indexOf("\n")) >= 0) {
                const frame = JSON.parse(pending.slice(0, newline));
                pending = pending.slice(newline + 1);
                if (!clientNonce) {
                    clientNonce = frame.nonce;
                    socket.write(`${JSON.stringify({ nonce: serverNonce, proof: prove("server", clientNonce, serverNonce) })}\n`);
                } else if (frame.proof !== prove("client", clientNonce, serverNonce)) {
                    socket.destroy();
                    return;
                } else {
                    verified = true;
                    broker.verified++;
                    onVerified(socket, index);
                }
            }
        });
    });
    return broker;
}

test("separate processes share one stream, replay latest state, and release only the final subscriber", { timeout: 15_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    // Register cleanup before workers so their processes exit before removing the directory.
    const workers = [];
    t.after(async () => {
        for (const { child } of workers) {
            if (child.exitCode === null && child.signalCode === null) {
                const exited = new Promise((done) => child.once("exit", done));
                child.kill();
                await exited;
            }
        }
        await rm(directory, { recursive: true, force: true });
    });
    const first = await worker(t, directory);
    workers.push(first);
    await waitUntil(() => first.messages.some((item) => item.type === "line"));
    first.child.send({ emit: { name: "api", state: "Starting" } });
    await waitUntil(() => first.messages.some((item) => item.data?.state === "Starting"));
    const second = await worker(t, directory);
    workers.push(second);
    await waitUntil(() => second.messages.some((item) => item.data?.state === "Starting"));
    assert.equal(second.messages.some((item) => item.type === "started"), false);
    assert.equal(first.messages.filter((item) => item.type === "started").length, 1);
    assert.equal(second.messages.some((item) => item.data?.state === "Running"), false, "only latest state replays");

    first.child.send("unsubscribe");
    await delay(80);
    assert.equal(first.messages.some((item) => item.type === "stopped"), false, "another session still uses the stream");
    first.child.send({ emit: { name: "api", state: "Stopped" } });
    await waitUntil(() => second.messages.some((item) => item.data?.state === "Stopped"));
    second.child.send("unsubscribe");
    await waitUntil(() => first.messages.some((item) => item.type === "stopped"));
});

test("long Unix temporary paths still allow broker recovery", {
    timeout: 15_000, skip: process.platform === "win32",
}, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "acs-"));
    const directory = join(root, "long-".repeat(20));
    await mkdir(directory, { mode: 0o700 });
    const hash = createHash("sha256").update(directory).digest("hex").slice(0, 12);
    const shortDirectory = join(sep, "tmp", `ac-${process.getuid()}-${hash}`);
    const workers = [];
    t.after(async () => {
        for (const { child } of workers) {
            if (child.exitCode === null && child.signalCode === null) {
                const exited = new Promise((done) => child.once("exit", done));
                child.kill();
                await exited;
            }
        }
        await rm(root, { recursive: true, force: true });
        await rm(shortDirectory, { recursive: true, force: true });
    });
    const first = await worker(t, directory, "long-path");
    workers.push(first);
    await waitUntil(() => first.messages.some((item) => item.type === "started" || item.type === "exit"));
    assert.ok(first.messages.some((item) => item.type === "started"), JSON.stringify(first.messages));
    const exited = new Promise((done) => first.child.once("exit", done));
    first.child.kill();
    await exited;
    const replacement = await worker(t, directory, "long-path");
    workers.push(replacement);
    await waitUntil(() => replacement.messages.some((item) => item.type === "started" || item.type === "exit"));
    assert.ok(replacement.messages.some((item) => item.type === "started"), JSON.stringify(replacement.messages));
    await waitUntil(() => replacement.messages.some((item) => item.type === "line" || item.type === "exit"));
    assert.ok(replacement.messages.some((item) => item.type === "line"), JSON.stringify(replacement.messages));
});

test("a network-backed Windows broker directory is rejected before use", {
    timeout: 10_000, skip: process.platform !== "win32",
}, async () => {
    let started = false;
    const result = await new Promise((done) => shareCliStream({
        directory: "\\\\example.invalid\\share\\canvas-streams",
        identity: "network-directory", kind: "ps",
        start() { started = true; return { kill() {} }; },
        onExit: done,
    }));
    assert.equal(started, false);
    assert.match(result.error, /network paths.*shared Aspire stream directory/i);
});

test("a network-backed Windows home cannot hold the default broker directory", {
    timeout: 10_000, skip: process.platform !== "win32",
}, async () => {
    const home = "\\\\example.invalid\\share\\user";
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
        import { shareCliStream } from ${JSON.stringify(moduleUrl)};
        let started = false;
        shareCliStream({
            identity: "network-home", kind: "ps",
            start() { started = true; return { kill() {} }; },
            onExit: (result) => process.send({ started, result }, () => process.exit(0)),
        });
    `], {
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        windowsHide: true,
        env: { ...process.env, USERPROFILE: home, HOME: home, HOMEDRIVE: "", HOMEPATH: "" },
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const [message] = await Promise.all([
        new Promise((done) => child.once("message", done)),
        new Promise((done) => child.once("exit", done)),
    ]);
    assert.equal(stderr, "");
    assert.equal(message.started, false);
    assert.match(message.result.error, /network paths.*shared Aspire stream directory/i);
});

test("a surviving session can acquire the stream after its owner process exits", { timeout: 15_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const first = await worker(t, directory);
    await waitUntil(() => first.messages.some((item) => item.type === "line"));
    const second = await worker(t, directory);
    await waitUntil(() => second.messages.some((item) => item.type === "line"));
    const exited = new Promise((done) => first.child.once("exit", done));
    first.child.kill();
    await exited;
    await waitUntil(() => second.messages.some((item) => item.type === "exit"));
    assert.match(second.messages.find((item) => item.type === "exit").result.error, /owner disconnected/);
    second.child.send("subscribe");
    await waitUntil(() => second.messages.some((item) => item.type === "started"));
    second.child.send("unsubscribe");
    await waitUntil(() => second.messages.some((item) => item.type === "stopped"));
    t.after(() => rm(directory, { recursive: true, force: true }));
});

test("simultaneous provider startup elects just one stream owner", { timeout: 15_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const workers = await Promise.all(Array.from({ length: 4 }, () => worker(t, directory, "race")));
    for (const item of workers) await waitUntil(() => item.messages.some((message) => message.type === "line"));
    assert.equal(workers.flatMap((item) => item.messages).filter((message) => message.type === "started").length, 1);
    for (const item of workers) item.child.send("unsubscribe");
    await waitUntil(() => workers.flatMap((item) => item.messages).some((message) => message.type === "stopped"));
    t.after(() => rm(directory, { recursive: true, force: true }));
});

test("a socket file left by a crashed owner is reclaimed by the next subscriber", { timeout: 15_000, skip: process.platform === "win32" && "named pipes leave no socket file" }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const sockets = async () => (await readdir(directory)).filter((name) => name.endsWith(".sock"));
    const crashed = await worker(t, directory, "stale");
    await waitUntil(() => crashed.messages.some((item) => item.type === "started"));
    const exited = new Promise((done) => crashed.child.once("exit", done));
    crashed.child.kill("SIGKILL");
    await exited;
    assert.equal((await sockets()).length, 1, "SIGKILL leaves the socket file behind");

    const next = await worker(t, directory, "stale");
    await waitUntil(() => next.messages.some((item) => item.type === "started"));
    assert.equal((await sockets()).length, 1);
    next.child.send("unsubscribe");
    await waitUntil(() => next.messages.some((item) => item.type === "stopped"));
});

test("the final subscriber terminates the real CLI child rather than just dropping its handle", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const lines = [];
    let starts = 0;
    let stopped = false;
    const subscribe = () => shareCliStream({
        directory, identity: "real-child", kind: "describe",
        start(options) {
            starts++;
            return streamProcess(process.execPath, ["-e", `
                process.stdout.write(JSON.stringify({name:"api",pid:process.pid})+"\\n");
                setInterval(()=>{},1000);
            `], { ...options, onExit(result) { stopped = true; options.onExit(result); } });
        },
        onLine: (line) => lines.push(JSON.parse(line)),
    });
    const handles = [subscribe()];
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stopped);
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => lines.length === 1);
    const pid = lines[0].pid;
    handles.push(subscribe());
    await waitUntil(() => lines.length === 2);
    assert.equal(starts, 1);
    assert.equal(lines[1].pid, pid);
    handles[0].kill();
    await delay(80);
    assert.equal(stopped, false);
    assert.doesNotThrow(() => process.kill(pid, 0), "the second subscriber still owns the child");
    handles[1].kill();
    await waitUntil(() => stopped);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("a throwing line observer neither ends its subscription nor stops the shared child", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const thrown = [];
    const exits = [];
    const healthy = [];
    let pid;
    let stopped = false;
    const start = (options) => streamProcess(process.execPath, ["-e", `
        let count = 0;
        setInterval(()=>process.stdout.write(JSON.stringify({name:"api",pid:process.pid,count:count++})+"\\n"),20);
    `], { ...options, onExit(result) { stopped = true; options.onExit(result); } });
    const handles = [shareCliStream({
        directory, identity: "throwing-observer", kind: "describe", start,
        onLine(line) {
            thrown.push(JSON.parse(line));
            throw new Error("observer failure");
        },
        onExit: (result) => exits.push(result),
    })];
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stopped);
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => thrown.length >= 3);
    pid = thrown[0].pid;
    handles.push(shareCliStream({
        directory, identity: "throwing-observer", kind: "describe", start,
        onLine: (line) => healthy.push(JSON.parse(line)),
    }));
    const seen = thrown.length;
    await waitUntil(() => healthy.length >= 3 && thrown.length >= seen + 3);
    assert.deepEqual(exits, [], "observer exceptions must not end the throwing subscription");
    assert.equal(stopped, false);
    assert.ok(healthy.every((line) => line.pid === pid), "both subscribers share one child");
    assert.doesNotThrow(() => process.kill(pid, 0));
});

test("provider exit cleans up a CLI stream even if its subscription was not closed", { timeout: 10_000 }, async (t) => {
    const url = new URL("../extensions/aspire-apphosts/lib/app-model.mjs", import.meta.url).href;
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
        import { streamProcess } from ${JSON.stringify(url)};
        streamProcess(process.execPath, ["-e", "console.log(process.pid);setInterval(()=>{},1000)"], {
            onLine: (line) => process.send(Number(line)),
        });
        process.on("message", () => process.exit(0));
    `], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true });
    let pid;
    child.on("message", (value) => { pid = value; });
    t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
    });
    await waitUntil(() => pid);
    const exited = new Promise((done) => child.once("exit", done));
    child.send("exit");
    await exited;
    await waitUntil(() => {
        try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; }
    });
});

test("the last subscriber escalates when a follow process ignores SIGTERM", {
    timeout: 10_000, skip: process.platform === "win32",
}, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let childExit;
    let ready = false;
    const handle = shareCliStream({
        directory, identity: "stubborn-follow", kind: "describe",
        start(options) {
            return streamProcess(process.execPath, ["-e", `
                process.on("SIGTERM",()=>{});
                console.log(JSON.stringify({name:"api"}));
                setInterval(()=>{},1000);
            `], { ...options, onExit(result) { childExit = result; options.onExit(result); } });
        },
        onLine: () => { ready = true; },
    });
    t.after(async () => {
        handle.kill();
        await waitUntil(() => childExit);
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => ready);
    handle.kill();
    await waitUntil(() => childExit, 5_000);
    assert.equal(childExit.code, null);
});

test("SIGTERM on the provider stops its active follow process", {
    timeout: 15_000, skip: process.platform === "win32",
}, async (t) => {
    const providerUrl = new URL("../extensions/aspire-apphosts/extension.mjs", import.meta.url).href;
    const child = spawn(process.execPath, ["--experimental-vm-modules", "--input-type=module", "-e", `
        import { readFile } from "node:fs/promises";
        import { SourceTextModule, SyntheticModule } from "node:vm";
        const providerUrl = ${JSON.stringify(providerUrl)};
        const original = await import(new URL("./lib/app-model.mjs", providerUrl));
        let canvas;
        const runner = {
            run: async () => ({ ok: true, code: 0, stdout: "[]", stderr: "" }),
            stream: (_args, options) => {
                const handle = original.streamProcess(process.execPath, [
                    "-e", "console.log(process.pid);setInterval(()=>{},1000)"
                ], {
                    ...options,
                    onLine(line) { process.send({ pid: Number(line) }); options.onLine(line); },
                });
                queueMicrotask(() => options.onReady?.());
                return handle;
            },
        };
        const sdk = {
            createCanvas: (value) => value,
            CanvasError: class extends Error {},
            joinSession: async (value) => { canvas = value.canvases[0]; return { log() {}, on() {} }; },
        };
        const module = new SourceTextModule(await readFile(new URL(providerUrl), "utf8"), {
            identifier: providerUrl,
            initializeImportMeta(meta) { meta.url = providerUrl; },
        });
        await module.link(async (specifier) => {
            const exports = specifier === "@github/copilot-sdk/extension" ? sdk
                : specifier === "./lib/app-model.mjs" ? { ...original, createAspireCliRunner: () => runner }
                    : specifier === "./lib/shared-stream.mjs" ? { createSharedCliRunner: (value) => value }
                        : await import(specifier.startsWith("node:") ? specifier : new URL(specifier, providerUrl));
            return new SyntheticModule(Object.keys(exports), function () {
                for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
            });
        });
        await module.evaluate();
        await canvas.open({ instanceId: "test", input: { viewMode: "global" }, session: { workingDirectory: process.cwd() } });
    `], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    let pid;
    let stderr = "";
    child.on("message", (value) => { pid = value.pid; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        if (pid) {
            try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
        }
    });
    await waitUntil(() => pid || child.exitCode !== null);
    assert.ok(pid, stderr);
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await exited;
    await waitUntil(() => {
        try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; }
    });
    pid = null;
});

test("SIGKILL on the provider still stops its active follow process", {
    timeout: 15_000, skip: process.platform === "win32" && "POSIX process groups only",
}, async (t) => {
    const url = new URL("../extensions/aspire-apphosts/lib/app-model.mjs", import.meta.url).href;
    const provider = spawn(process.execPath, ["--input-type=module", "-e", `
        import { streamProcess } from ${JSON.stringify(url)};
        streamProcess(process.execPath, ["-e", "console.log(process.pid);setInterval(()=>{},1000)"], {
            onLine: (line) => process.send(Number(line)),
        });
    `], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let pid;
    provider.on("message", (value) => { pid = value; });
    const alive = () => {
        try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
    };
    t.after(() => {
        if (provider.exitCode === null && provider.signalCode === null) provider.kill("SIGKILL");
        if (pid && alive()) process.kill(pid, "SIGKILL");
    });
    await waitUntil(() => pid);
    const exited = new Promise((done) => provider.once("exit", done));
    provider.kill("SIGKILL");
    await exited;
    await waitUntil(() => !alive(), 5_000);
});

test("IPC refuses unauthenticated consumers and does not expose cached resources", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const messages = [];
    let starts = 0;
    let stops = 0;
    const handle = shareCliStream({
        directory, identity: "auth", kind: "describe",
        start({ onLine }) {
            starts++;
            onLine('{"name":"private-resource","state":"Running"}');
            return { kill() { stops++; } };
        },
        onLine: (line) => messages.push(line),
    });
    t.after(async () => {
        handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => messages.length === 1);
    const { endpoint } = streamEndpoint(directory, await readFile(join(directory, "secret"), "utf8"), "auth");
    const attacker = createConnection(endpoint);
    attacker.setEncoding("utf8");
    let output = "";
    const closed = new Promise((done) => attacker.once("close", done));
    attacker.once("connect", () => attacker.write(`${JSON.stringify({ nonce: randomBytes(32).toString("hex") })}\n`));
    attacker.on("data", (chunk) => {
        output += chunk;
        attacker.write('{"proof":"incorrect"}\n');
    });
    attacker.on("error", () => {});
    await closed;
    assert.equal(starts, 1);
    assert.match(output, /"nonce"/, "the broker answers the consumer's nonce before rejecting its proof");
    assert.doesNotMatch(output, /private-resource|Running/);
});

test("ps replay keeps only the latest run and never resurrects stopped AppHosts", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [[], [], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "ps-replay", kind: "ps",
        start({ onLine }) {
            publish = (record) => onLine(JSON.stringify({ appHostPath: join(directory, "AppHost.cs"), ...record }));
            publish({ appHostPid: 1, status: "running" });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    await waitUntil(() => ready === 1);
    publish({ appHostPid: 2, status: "running" });
    publish({ appHostPid: 1, status: "stopped" });
    subscribe(1);
    await waitUntil(() => ready === 2);
    assert.deepEqual(lines[1].map(({ appHostPid, status }) => ({ appHostPid, status })), [
        { appHostPid: 2, status: "running" },
    ]);
    publish({ appHostPid: "2", status: "stopped" });
    subscribe(2);
    await waitUntil(() => ready === 3);
    assert.deepEqual(lines[2], [], "the broker must not replay removed hosts to a late subscriber");
});

test("ps replay keeps every live process for one AppHost path until each one stops", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [];
    const handles = [];
    const subscribe = () => {
        const index = lines.push([]) - 1;
        handles.push(shareCliStream({
            directory, identity: "ps-multi-pid", kind: "ps",
            start({ onLine }) {
                publish = (record) => onLine(JSON.stringify({ appHostPath: join(directory, "AppHost.cs"), ...record }));
                publish({ appHostPid: 10, status: "running" });
                publish({ appHostPid: 20, status: "running" });
                return { kill() { stops++; } };
            },
            onLine: (line) => lines[index].push(JSON.parse(line)),
            onReady: () => { ready++; },
        }));
        return index;
    };
    const pids = (index) => lines[index].map(({ appHostPid }) => appHostPid);
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe();
    await waitUntil(() => ready === 1);
    let late = subscribe();
    await waitUntil(() => ready === 2);
    assert.deepEqual(pids(late), [10, 20]);
    publish({ appHostPid: 20, status: "stopped" });
    late = subscribe();
    await waitUntil(() => ready === 3);
    assert.deepEqual(pids(late), [10], "stopping one process must not drop the other process for the path");
    publish({ appHostPid: 10, status: "stopped" });
    late = subscribe();
    await waitUntil(() => ready === 4);
    assert.deepEqual(lines[late], []);
});

test("a malformed ps PID cannot crash the shared stream", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let ready = 0;
    let stops = 0;
    const received = [];
    const handles = [];
    const subscribe = () => handles.push(shareCliStream({
        directory, identity: "malformed-ps-pid", kind: "ps",
        start({ onLine }) {
            publish = (record) => onLine(JSON.stringify({ appHostPath: join(directory, "AppHost.cs"), ...record }));
            publish({ appHostPid: 1, status: "running" });
            return { kill() { stops++; } };
        },
        onLine: (line) => received.push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe();
    await waitUntil(() => ready === 1);
    assert.doesNotThrow(() => publish({
        appHostPid: { toString: null, valueOf: null }, status: "running",
    }));
    subscribe();
    await waitUntil(() => ready === 2);
    assert.equal(received.at(-1).status, "running");
});

test("describe replay sends every resource from a snapshot to late subscribers", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [[], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "describe-snapshot", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            publish({ resources: [{ name: "api", state: "Running" }, { name: "cache", state: "Running" }, { name: "db", state: "Starting" }] });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    await waitUntil(() => ready === 1);
    publish({ name: "db", state: "Running" });
    publish({ resources: [{ name: "api", state: "Running" }, { name: "worker", state: "Running" }, { name: "db", state: "Running" }] });
    subscribe(1);
    await waitUntil(() => ready === 2);
    assert.deepEqual(lines[1].map(({ name, state }) => ({ name, state })), [
        { name: "api", state: "Running" },
        { name: "worker", state: "Running" },
        { name: "db", state: "Running" },
    ]);
});

test("large replay drains without disconnecting a healthy subscriber", { timeout: 30_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const handles = [];
    const received = [[], []];
    let publish;
    let ready = 0;
    let stops = 0;
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "large-replay", kind: "describe",
        start({ onLine }) {
            publish = (record) => onLine(JSON.stringify(record));
            return { kill() { stops++; } };
        },
        onLine: (line) => received[index].push(JSON.parse(line).name),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    await waitUntil(() => ready === 1);
    const payload = "\\".repeat(440_000);
    for (let index = 0; index < 10; index++) {
        publish({ name: `resource-${index}`, payload });
        await waitUntil(() => received[0].length === index + 1);
    }
    subscribe(1);
    await waitUntil(() => ready === 2, 20_000);
    assert.deepEqual(received[1], received[0]);
    assert.equal(stops, 0);
});

test("authoritative describe reconciliation removes stale replay for every subscriber but keeps newer updates", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [[], [], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "describe-reconcile", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            for (const name of ["api", "cache", "db"]) publish({ name, state: "Running" });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    subscribe(1);
    await waitUntil(() => ready === 2);
    const since = await handles[0].mark();
    assert.equal(handles[0].reconcile(since, [{ error: "bad resource" }]), false);
    assert.equal(since, 4);
    publish({ name: "db", state: "Finished" });
    await waitUntil(() => lines[0].some((line) => line.state === "Finished"));
    assert.equal(handles[0].reconcile(since, [{ name: "api", state: "Running" }, { name: "db", state: "Running" }]), true);
    await waitUntil(() => lines[1].some((line) => Array.isArray(line.resources)));
    assert.deepEqual(lines[1].at(-1).resources.map(({ name, state }) => ({ name, state })), [
        { name: "api", state: "Running" },
        { name: "db", state: "Finished" },
    ]);
    subscribe(2);
    await waitUntil(() => ready === 3);
    assert.deepEqual(lines[2].map(({ name, state }) => ({ name, state })), [
        { name: "api", state: "Running" },
        { name: "db", state: "Finished" },
    ], "late subscribers must not replay resources removed by an authoritative snapshot");

    const older = await handles[0].mark();
    publish({ resources: [{ name: "api", state: "Running" }] });
    await waitUntil(() => lines[0].at(-1)?.resources?.length === 1);
    const count = lines[0].length;
    assert.equal(handles[0].reconcile(older, [{ name: "api" }, { name: "db" }]), true);
    await waitUntil(() => lines[0].length > count);
    assert.deepEqual(lines[0].at(-1).resources.map(({ name }) => name), ["api"],
        "a later full stream snapshot must keep its deletions");
});

test("overlapping snapshot updates leave a reconciliation obligation for surviving and later subscribers", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let ready = 0;
    let stops = 0;
    const needed = [0, 0, 0];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "reconcile-obligation", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            publish({ name: "api", state: "Running" });
            return { kill() { stops++; } };
        },
        onReady: () => { ready++; },
        onReconciliationRequired: () => { needed[index]++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    subscribe(1);
    await waitUntil(() => ready === 2);
    let captureStarted = false;
    let releaseCapture;
    const capture = new Promise((resolve) => { releaseCapture = resolve; });
    const mark = handles[0].mark(() => { captureStarted = true; return capture; });
    await waitUntil(() => captureStarted);
    publish({ name: "db", state: "Running" });
    await waitUntil(() => needed[1] > 0);
    handles[0].kill();
    releaseCapture();
    await mark;

    subscribe(2);
    await waitUntil(() => ready === 3);
    assert.ok(needed[2] > 0, "a later subscriber inherits the unresolved obligation");
    const clean = await handles[1].mark();
    assert.equal(handles[1].reconcile(clean, [{ name: "api" }]), true);
});

test("an invalid streamed resource snapshot fails without broadcasting a reset", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let ready = false;
    const lines = [];
    const exits = [];
    const handle = shareCliStream({
        directory, identity: "invalid-describe-snapshot", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            publish({ name: "api", state: "Running" });
            return { kill() {} };
        },
        onLine: (line) => lines.push(JSON.parse(line)),
        onExit: (result) => exits.push(result),
        onReady: () => { ready = true; },
    });
    t.after(async () => { handle.kill(); await rm(directory, { recursive: true, force: true }); });
    await waitUntil(() => ready);
    publish({ resources: [{ error: "bad resource" }] });
    await waitUntil(() => exits.length > 0);
    assert.match(exits[0].error, /invalid resource snapshot/);
    assert.deepEqual(lines, [{ name: "api", state: "Running" }]);
});

test("an invalid streamed resource delta fails rather than poisoning the replay", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let ready = false;
    const lines = [];
    const exits = [];
    const handle = shareCliStream({
        directory, identity: "invalid-describe-delta", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            publish({ name: "api", state: "Running" });
            return { kill() {} };
        },
        onLine: (line) => lines.push(JSON.parse(line)),
        onExit: (result) => exits.push(result),
        onReady: () => { ready = true; },
    });
    t.after(async () => { handle.kill(); await rm(directory, { recursive: true, force: true }); });
    await waitUntil(() => ready);
    publish({ name: "api", state: { toString: null, valueOf: null } });
    await waitUntil(() => exits.length > 0);
    assert.match(exits[0].error, /invalid resource snapshot/);
    assert.deepEqual(lines, [{ name: "api", state: "Running" }]);
});

test("authoritative describe reconciliation above one frame is chunked and still removes stale replay", { timeout: 20_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [[], [], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "describe-reconcile-large", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            for (const name of ["api", "cache", "db"]) publish({ name, state: "Running" });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    subscribe(1);
    await waitUntil(() => ready === 2);
    const since = await handles[0].mark();
    const payload = "x".repeat(1_500_000);
    const snapshot = ["api", "db", "web"].map((name) => ({ name, state: "Running", payload }));
    assert.ok(Buffer.byteLength(JSON.stringify({ reconcile: { since, resources: snapshot } })) > 4 * 1024 * 1024);
    assert.equal(handles[0].reconcile(since, snapshot), true);
    await waitUntil(() => lines[1].some((line) => Array.isArray(line.resources)), 15_000);
    assert.deepEqual(lines[1].at(-1).resources.map(({ name }) => name), ["api", "db", "web"]);
    subscribe(2);
    await waitUntil(() => ready === 3, 15_000);
    assert.deepEqual(lines[2].map(({ name }) => name), ["api", "db", "web"],
        "oversized authoritative snapshots must not leave removed resources in replay");
    assert.equal(stops, 0, "a chunked reconciliation must not restart the shared stream");
});

test("authoritative describe reconciliation beyond the replay bound invalidates the shared stream", { timeout: 30_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let starts = 0;
    let stops = 0;
    let ready = 0;
    const exits = [];
    const lines = [[], [], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "describe-reconcile-overflow", kind: "describe",
        start({ onLine }) {
            starts++;
            publish = (value) => onLine(JSON.stringify(value));
            if (starts === 1) for (const name of ["api", "cache"]) publish({ name, state: "Running" });
            else publish({ name: "api", state: "Running" });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
        onExit: (result) => exits.push(result),
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === starts);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    subscribe(1);
    await waitUntil(() => ready === 2);
    const since = await handles[0].mark();
    const payload = "x".repeat(3_500_000);
    const snapshot = ["api", "a", "b", "c", "d"].map((name) => ({ name, payload }));
    assert.equal(handles[0].reconcile(since, snapshot), true);
    await waitUntil(() => exits.length === 2, 25_000);
    assert.ok(exits.every((result) => /replay exceeded/.test(result.error)), JSON.stringify(exits));
    assert.equal(stops, 1);
    subscribe(2);
    await waitUntil(() => ready === 3, 25_000);
    assert.equal(starts, 2);
    assert.deepEqual(lines[2].map(({ name }) => name), ["api"],
        "an unreplayable snapshot must not leave the stale cache for later subscribers");
});

test("ps replay treats status case-insensitively and a missing status as running", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [[], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "ps-status-case", kind: "ps",
        start({ onLine }) {
            publish = (name, record) => onLine(JSON.stringify({ appHostPath: join(directory, name), ...record }));
            publish("A.cs", { appHostPid: 1, status: "Running" });
            publish("B.cs", { appHostPid: 2 });
            publish("C.cs", { appHostPid: 3, status: "running" });
            publish("C.cs", { appHostPid: 3, status: "STOPPED" });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(0);
    await waitUntil(() => ready === 1);
    subscribe(1);
    await waitUntil(() => ready === 2);
    assert.deepEqual(lines[1].map(({ appHostPid }) => appHostPid).sort(), [1, 2]);
});

test("the runner shares equivalent streams but isolates executables, hidden resources, and mutations", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const starts = [];
    let stops = 0;
    const runner = (command) => createSharedCliRunner({
        run: async (args) => { starts.push({ mutation: args }); return { ok: true }; },
        stream(args, options) {
            starts.push({ command, args });
            options.onLine('{"name":"api","state":"Running"}');
            return { kill() { stops++; } };
        },
    }, { command, directory, resolveExecutable: async (value) => join(directory, value) });
    const first = runner("one");
    const second = runner("one");
    const received = [];
    const handles = [];
    const args = ["describe", "--follow", "--apphost", join(directory, "AppHost.cs"), "--format", "Json"];
    const subscribe = (cli, extra = []) => handles.push(cli.stream([...args, ...extra], {
        cwd: directory, onLine: (line) => received.push(line),
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === starts.filter((item) => !item.mutation).length);
        await rm(directory, { recursive: true, force: true });
    });
    subscribe(first, ["--log-file", join(directory, "first.log")]);
    await waitUntil(() => received.length === 1);
    subscribe(second, ["--log-file", join(directory, "second.log")]);
    await waitUntil(() => received.length === 2);
    assert.equal(starts.length, 1, "log-file names do not partition subscriptions");
    subscribe(second, ["--include-hidden"]);
    subscribe(runner("two"));
    await waitUntil(() => received.length === 4);
    assert.equal(starts.length, 3);
    await first.run(["resource", "api", "restart"]);
    await second.run(["resource", "api", "restart"]);
    assert.equal(starts.filter((item) => item.mutation).length, 2, "explicit operations must never coalesce");
});

test("ps streams share the resolved executable across working directories and isolate different installations", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const firstPath = join(directory, "path-first");
    const secondPath = join(directory, "path-second");
    const starts = [];
    const resolutions = [];
    const handles = [];
    let stops = 0;
    let ready = 0;
    const runner = createSharedCliRunner({
        stream(_args, options) {
            starts.push(options.executable);
            return { kill() { stops++; } };
        },
    }, {
        command: "aspire",
        directory,
        resolveExecutable: async (_command, env, options) => {
            resolutions.push({ env, ...options });
            return join(directory, env.PATH === firstPath ? "first" : "second", "aspire");
        },
    });
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === starts.length);
        await rm(directory, { recursive: true, force: true });
    });
    const subscribe = (cwd, path) => handles.push(runner.stream(["ps", "--follow"], {
        cwd, env: { PATH: path }, onReady: () => { ready++; },
    }));
    subscribe(join(directory, "workspace-one"), firstPath);
    subscribe(join(directory, "workspace-two"), firstPath);
    subscribe(join(directory, "workspace-one"), secondPath);
    await waitUntil(() => ready === 3);
    assert.deepEqual(starts.sort(), [join(directory, "first", "aspire"), join(directory, "second", "aspire")].sort());
    assert.ok(resolutions.every(({ forSharing }) => forSharing));
    assert.deepEqual(resolutions.map(({ cwd }) => cwd), [
        join(directory, "workspace-one"), join(directory, "workspace-two"), join(directory, "workspace-one"),
    ]);
});

test("ps streams isolate cwd-dependent PATH values even when the executable is absolute", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const starts = [];
    const handles = [];
    let stops = 0;
    let ready = 0;
    const runner = createSharedCliRunner({
        stream(_args, options) {
            starts.push(options.cwd);
            return { kill() { stops++; } };
        },
    }, {
        command: join(directory, "aspire"),
        directory,
        resolveExecutable: async (command) => command,
    });
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === starts.length);
        await rm(directory, { recursive: true, force: true });
    });
    const workspaces = [join(directory, "one"), join(directory, "two")];
    for (const cwd of workspaces) handles.push(runner.stream(["ps", "--follow"], {
        cwd, env: { PATH: "relative-bin" }, onReady: () => { ready++; },
    }));
    await waitUntil(() => ready === 2);
    assert.deepEqual(starts.sort(), [...workspaces].sort());
});

test("stream setup refuses shared directories and secrets other users can read or redirect", { timeout: 10_000, skip: process.platform === "win32" && "POSIX permissions only" }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const attempt = async (directory) => {
        let started = false;
        const exit = await new Promise((done) => shareCliStream({
            directory, identity: "private", kind: "describe",
            start() { started = true; return { kill() {} }; },
            onExit: done,
        }));
        assert.equal(started, false, "no CLI may start without a private broker");
        return exit.error;
    };
    const shared = join(root, "shared");
    await mkdir(shared, { mode: 0o700 });
    await chmod(shared, 0o755);
    assert.match(await attempt(shared), /directory is not private/);
    const readable = join(root, "readable");
    await mkdir(readable, { mode: 0o700 });
    await writeFile(join(readable, "secret"), "a".repeat(64), { mode: 0o644 });
    await chmod(join(readable, "secret"), 0o644);
    assert.match(await attempt(readable), /secret is not private/);
    const target = join(root, "target");
    await mkdir(target, { mode: 0o700 });
    await symlink(target, join(root, "redirected"), "dir");
    assert.match(await attempt(join(root, "redirected")), /directory is not private/);
});

test("an authoritative snapshot started before one already applied cannot restore removed resources", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let publish;
    let stops = 0;
    let ready = 0;
    const lines = [[], [], []];
    const handles = [];
    const subscribe = (index) => handles.push(shareCliStream({
        directory, identity: "describe-stale-reconcile", kind: "describe",
        start({ onLine }) {
            publish = (value) => onLine(JSON.stringify(value));
            for (const name of ["api", "cache", "db"]) publish({ name, state: "Running" });
            return { kill() { stops++; } };
        },
        onLine: (line) => lines[index].push(JSON.parse(line)),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    const snapshots = (index) => lines[index].filter((line) => Array.isArray(line.resources));
    subscribe(0);
    subscribe(1);
    await waitUntil(() => ready === 2);
    const older = await handles[0].mark();
    const newer = await handles[1].mark();
    assert.ok(newer > older);
    assert.equal(handles[1].reconcile(newer, [{ name: "api", state: "Running" }]), true);
    await waitUntil(() => snapshots(0).length === 1);
    assert.equal(handles[0].reconcile(older, ["api", "cache", "db"].map((name) => ({ name, state: "Running" }))), true);
    await waitUntil(() => snapshots(0).length === 2);
    assert.deepEqual(snapshots(0).at(-1).resources.map(({ name }) => name), ["api"],
        "the sender is resynced to the broker instead of keeping its stale snapshot");
    subscribe(2);
    await waitUntil(() => ready === 3);
    assert.deepEqual(lines[2].map(({ name }) => name), ["api"]);
    assert.equal(snapshots(1).length, 1, "a dropped snapshot is not broadcast");
});

test("the broker serializes marked snapshot captures", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let ready = 0;
    let firstStarted = false;
    let secondStarted = false;
    let releaseFirst;
    const held = new Promise((resolve) => { releaseFirst = resolve; });
    const handles = Array.from({ length: 2 }, () => shareCliStream({
        directory, identity: "describe-mark-capture-order", kind: "describe",
        start: () => ({ kill() {} }),
        onReady: () => { ready++; },
    }));
    t.after(async () => {
        releaseFirst();
        for (const handle of handles) handle.kill();
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => ready === 2);
    const first = handles[0].mark(() => { firstStarted = true; return held; });
    await waitUntil(() => firstStarted);
    const second = handles[1].mark(() => { secondStarted = true; });
    await delay(100);
    assert.equal(secondStarted, false, "the next capture must wait until the first completes");
    releaseFirst();
    const firstMark = await first;
    const secondMark = await second;
    assert.ok(secondMark > firstMark);
    assert.equal(secondStarted, true);
    await assert.rejects(handles[0].mark(async () => { throw new Error("capture failed"); }), /capture failed/);
    assert.ok(await handles[1].mark() > secondMark, "a failed capture must release the next mark");
});

test("queued marks keep waiting while earlier healthy captures make progress", { timeout: 10_000 }, async (t) => {
    const originalTimeout = globalThis.setTimeout;
    const originalInterval = globalThis.setInterval;
    globalThis.setTimeout = (callback, ms, ...args) =>
        originalTimeout(callback, ms === 120_000 ? 300 : ms, ...args);
    globalThis.setInterval = (callback, ms, ...args) =>
        originalInterval(callback, ms === 60_000 ? 40 : ms, ...args);
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const handles = [];
    let ready = 0;
    const releases = [];
    const started = [];
    t.after(async () => {
        for (const release of releases) release();
        for (const handle of handles) handle.kill();
        globalThis.setTimeout = originalTimeout;
        globalThis.setInterval = originalInterval;
        await rm(directory, { recursive: true, force: true });
    });
    for (let index = 0; index < 3; index++) handles.push(shareCliStream({
        directory, identity: "queued-capture-progress", kind: "describe",
        start: () => ({ kill() {} }),
        onReady: () => { ready++; },
    }));
    await waitUntil(() => ready === 3);
    const marks = handles.map((handle, index) => handle.mark(() => {
        started.push(index);
        return index === 2 ? undefined : new Promise((resolve) => { releases[index] = resolve; });
    }));
    await waitUntil(() => started.length === 1);
    await delay(200);
    releases[0]();
    await waitUntil(() => started.length === 2);
    await delay(200);
    releases[1]();
    const results = await Promise.all(marks);
    assert.deepEqual(started, [0, 1, 2]);
    assert.ok(results.every(Number.isSafeInteger));
});

test("the broker releases a disconnected marked snapshot", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const identity = "describe-mark-start-order";
    let ready = false;
    const handle = shareCliStream({
        directory, identity, kind: "describe",
        start: () => ({ kill() {} }),
        onReady: () => { ready = true; },
    });
    t.after(async () => {
        handle.kill();
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => ready);

    const secret = await readFile(join(directory, "secret"), "utf8");
    const { key, endpoint } = streamEndpoint(directory, secret, identity);
    const clientNonce = randomBytes(32).toString("hex");
    const prove = (role, serverNonce) => createHmac("sha256", secret)
        .update(`${role}\0${key}\0${clientNonce}\0${serverNonce}`).digest("hex");
    const frames = [];
    let verified = false;
    let pending = "";
    const socket = createConnection(endpoint);
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("connect", () => socket.write(`${JSON.stringify({ nonce: clientNonce })}\n`));
    socket.on("data", (chunk) => {
        pending += chunk;
        let newline;
        while ((newline = pending.indexOf("\n")) >= 0) {
            const frame = JSON.parse(pending.slice(0, newline));
            pending = pending.slice(newline + 1);
            if (frame.nonce) {
                verified = frame.proof === prove("server", frame.nonce);
                socket.write(`${JSON.stringify({ proof: prove("client", frame.nonce) })}\n`);
            } else {
                frames.push(frame);
            }
        }
    });
    t.after(() => socket.destroy());
    await waitUntil(() => frames.some((frame) => frame.ready));
    assert.equal(verified, true);

    socket.write(`${JSON.stringify({ mark: 1 })}\n`);
    await waitUntil(() => frames.some((frame) => frame.marked === 1));
    let started = false;
    const next = handle.mark(() => { started = true; });
    await delay(100);
    assert.equal(started, false, "a later snapshot cannot start before the earlier mark is released");
    socket.destroy();
    assert.ok(await next > frames.find((frame) => frame.marked === 1).seq);
    assert.equal(started, true, "disconnect releases the start barrier");
});

test("the runner reports executable resolution failures without starting a stream", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    let streams = 0;
    const runner = createSharedCliRunner({ stream() { streams++; return { kill() {} }; } }, {
        command: "aspire", directory, resolveExecutable: async () => { throw new Error("not on PATH"); },
    });
    const exit = await new Promise((done) => runner.stream(["ps", "--follow"], { onExit: done }));
    assert.match(exit.error, /Unable to resolve shared Aspire CLI: not on PATH/);
    assert.equal(streams, 0);
});

test("a released owner reports a broker stop as cancelled and only a later process failure as after release", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    let processExit;
    const runner = createSharedCliRunner({
        stream(_args, options) {
            processExit = options.onExit;
            return { kill() { options.onExit({ code: null, cancelled: true }); } };
        },
    }, { command: "aspire", directory, resolveExecutable: async () => join(directory, "aspire") });
    const subscribe = (onExit) => {
        let ready = false;
        const handle = runner.stream(["ps", "--follow"], { onReady: () => { ready = true; }, onExit });
        return { handle, ready: () => ready };
    };

    const exits = [];
    const sole = subscribe((result) => exits.push(result));
    await waitUntil(sole.ready);
    sole.handle.kill();
    await waitUntil(() => exits.length === 1);
    assert.deepEqual(exits, [{ code: null, cancelled: true }]);

    const ownerExits = [];
    const otherExits = [];
    const owner = subscribe((result) => ownerExits.push(result));
    await waitUntil(owner.ready);
    const other = subscribe((result) => otherExits.push(result));
    await waitUntil(other.ready);
    owner.handle.kill();
    await delay(50);
    assert.deepEqual(ownerExits, [], "the owner's log is kept until its process exits");
    processExit({ code: 1, error: "boom", stderrTail: "tail" });
    await waitUntil(() => ownerExits.length === 1 && otherExits.length === 1);
    assert.deepEqual(ownerExits, [{ code: 1, error: "boom", stderrTail: "tail", afterRelease: true }]);
    assert.equal(otherExits[0].error, "boom");
    assert.equal(otherExits[0].stderrTail, "tail");

    const cleanExits = [];
    const cleanOtherExits = [];
    const cleanOwner = subscribe((result) => cleanExits.push(result));
    await waitUntil(cleanOwner.ready);
    const cleanOther = subscribe((result) => cleanOtherExits.push(result));
    await waitUntil(cleanOther.ready);
    cleanOwner.handle.kill();
    await delay(50);
    processExit({ code: 0 });
    await waitUntil(() => cleanExits.length === 1 && cleanOtherExits.length === 1);
    assert.deepEqual(cleanExits, [{ code: null, cancelled: true }], "a clean exit after release is not a failure");
    assert.deepEqual(cleanOtherExits, [{ code: 0 }]);
});

test("a released owner keeps a process failure that races its cancel", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    let processExit;
    const runner = createSharedCliRunner({
        stream(_args, options) {
            processExit = options.onExit;
            return { kill() { options.onExit({ code: null, cancelled: true }); } };
        },
    }, { command: "aspire", directory, resolveExecutable: async () => join(directory, "aspire") });
    const ownerExits = [];
    const otherExits = [];
    let ready = 0;
    const owner = runner.stream(["ps", "--follow"], { onReady: () => { ready++; }, onExit: (result) => ownerExits.push(result) });
    await waitUntil(() => ready === 1);
    runner.stream(["ps", "--follow"], { onReady: () => { ready++; }, onExit: (result) => otherExits.push(result) });
    await waitUntil(() => ready === 2);
    // The cancel lands before the owner reads the broker's exit frame.
    processExit({ code: 1, error: "boom" });
    owner.kill();
    await waitUntil(() => otherExits.length === 1);
    assert.deepEqual(ownerExits, [{ code: 1, error: "boom", afterRelease: true }]);
});

test("the runner forwards authoritative describe snapshots to the shared broker", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    let stops = 0;
    const runner = createSharedCliRunner({ stream() { return { kill() { stops++; } }; } }, {
        command: "aspire", directory, resolveExecutable: async () => join(directory, "aspire"),
    });
    let ready = false;
    const lines = [];
    const handle = runner.stream(["describe", "--follow"], {
        cwd: directory,
        onReady: () => { ready = true; },
        onLine: (line) => lines.push(JSON.parse(line)),
    });
    t.after(async () => {
        handle.kill();
        await waitUntil(() => stops === 1);
        await rm(directory, { recursive: true, force: true });
    });
    await waitUntil(() => ready);
    const mark = await handle.mark();
    assert.equal(typeof mark, "number");
    assert.equal(handle.reconcile(mark, [{ name: "api", state: "Running" }]), true);
    await waitUntil(() => lines.some((line) => Array.isArray(line.resources)));
    assert.deepEqual(lines.find((line) => Array.isArray(line.resources)).resources, [{ name: "api", state: "Running" }]);
});

test("the runner shares a stream only between matching Aspire CLI environments", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const saved = { ACS_TEST_UNRELATED: process.env.ACS_TEST_UNRELATED, ASPIRE_ACS_TEST: process.env.ASPIRE_ACS_TEST };
    const handles = [];
    let starts = 0;
    let stops = 0;
    let ready = 0;
    t.after(async () => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === starts);
        await rm(directory, { recursive: true, force: true });
    });
    const runner = createSharedCliRunner({ stream() { starts++; return { kill() { stops++; } }; } }, {
        command: "aspire", directory, resolveExecutable: async () => join(directory, "aspire"),
    });
    const subscribe = async () => {
        const expected = ready + 1;
        handles.push(runner.stream(["ps", "--follow"], { onReady: () => { ready++; } }));
        await waitUntil(() => ready === expected);
    };

    await subscribe();
    process.env.ACS_TEST_UNRELATED = "1";
    await subscribe();
    assert.equal(starts, 1, "unrelated environment variables do not split a shared stream");
    process.env.ASPIRE_ACS_TEST = "1";
    await subscribe();
    assert.equal(starts, 2, "a different Aspire environment gets its own stream");
});

test("Windows environment key casing does not split equivalent streams", {
    timeout: 10_000, skip: process.platform !== "win32",
}, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    const handles = [];
    let starts = 0;
    let stops = 0;
    let ready = 0;
    const runner = createSharedCliRunner({ stream() { starts++; return { kill() { stops++; } }; } }, {
        command: "aspire", directory, resolveExecutable: async () => join(directory, "aspire.exe"),
    });
    t.after(async () => {
        for (const handle of handles) handle.kill();
        await waitUntil(() => stops === starts);
        await rm(directory, { recursive: true, force: true });
    });
    const subscribe = async (env) => {
        const expected = ready + 1;
        handles.push(runner.stream(["ps", "--follow"], { env, onReady: () => { ready++; } }));
        await waitUntil(() => ready === expected);
    };
    await subscribe({ PATH: "same" });
    await subscribe({ Path: "same" });
    await subscribe({ PATH: "same", Path: "ignored" });
    assert.equal(starts, 1, "Node uses the first lexicographic alias when keys differ only by case");
    await subscribe({ PATH: "different", Path: "same" });
    assert.equal(starts, 2, "different effective values must remain isolated");
});

test("a subscriber refuses a broker that cannot prove the shared secret", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const secret = randomBytes(32).toString("hex");
    await writeFile(join(directory, "secret"), secret, { mode: 0o600 });
    const { endpoint } = streamEndpoint(directory, secret, "impostor");
    let received = "";
    await listenAt(t, endpoint, (socket) => {
        socket.setEncoding("utf8");
        let answered = false;
        socket.on("data", (chunk) => {
            received += chunk;
            if (answered) return;
            answered = true;
            socket.write(`${JSON.stringify({ nonce: "a".repeat(64), proof: "0".repeat(64) })}\n`);
        });
    });
    let started = false;
    const lines = [];
    const exit = await new Promise((done) => shareCliStream({
        directory, identity: "impostor", kind: "describe",
        start() { started = true; return { kill() {} }; },
        onLine: (line) => lines.push(line),
        onExit: done,
    }));
    assert.match(exit.error, /server authentication failed/);
    assert.equal(started, false);
    assert.deepEqual(lines, []);
    await delay(50);
    assert.match(received, /"nonce"/);
    assert.doesNotMatch(received, /"proof"/, "the subscriber never proves itself to an unauthenticated broker");
});

test("a subscriber rejects a broker proof replayed from another connection", { timeout: 15_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    let stops = 0;
    let ready = false;
    const owner = shareCliStream({
        directory, identity: "replay", kind: "describe",
        start() { return { kill() { stops++; } }; },
        onReady: () => { ready = true; },
    });
    await waitUntil(() => ready);
    const { endpoint } = streamEndpoint(directory, await readFile(join(directory, "secret"), "utf8"), "replay");
    // An observer that can talk to the broker records its proof for one nonce.
    const observer = createConnection(endpoint);
    observer.setEncoding("utf8");
    observer.on("error", () => {});
    const captured = await new Promise((done) => {
        let output = "";
        observer.once("connect", () => observer.write(`${JSON.stringify({ nonce: randomBytes(32).toString("hex") })}\n`));
        observer.on("data", (chunk) => {
            output += chunk;
            if (output.includes("\n")) done(output.slice(0, output.indexOf("\n")));
        });
    });
    observer.destroy();
    assert.match(captured, /"proof"/);
    owner.kill();
    await waitUntil(() => stops === 1);

    let received = "";
    await listenAt(t, endpoint, (socket) => {
        socket.setEncoding("utf8");
        let answered = false;
        socket.on("data", (chunk) => {
            received += chunk;
            if (answered) return;
            answered = true;
            // Ending the connection makes a wrongly accepted replay fail as a disconnect instead of hanging.
            socket.end(`${captured}\n${JSON.stringify({ ready: true, seq: 1 })}\n${JSON.stringify({ line: '{"name":"spoofed"}', seq: 2 })}\n`);
        });
    });
    let started = false;
    const lines = [];
    const exit = await new Promise((done) => shareCliStream({
        directory, identity: "replay", kind: "describe",
        start() { started = true; return { kill() {} }; },
        onLine: (line) => lines.push(line),
        onExit: done,
    }));
    assert.match(exit.error, /server authentication failed/);
    assert.equal(started, false);
    assert.deepEqual(lines, []);
    await delay(50);
    assert.match(received, /"nonce"/);
    assert.doesNotMatch(received, /"proof"/, "a replayed proof does not authenticate the broker");
});

test("a subscriber discards replay from a broker that disconnects before ready", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const broker = await fakeBroker(t, directory, "reconnect", (socket, index) => {
        // The first broker replays a late position and then stops before admitting the subscriber.
        if (index === 0) socket.end(`${JSON.stringify({ line: '{"name":"api"}', seq: 50 })}\n`);
        else socket.write(`${JSON.stringify({ line: '{"name":"worker"}', seq: 2 })}\n${JSON.stringify({ ready: true, seq: 2 })}\n`);
    });
    let ready = false;
    const lines = [];
    const handle = shareCliStream({
        directory, identity: "reconnect", kind: "describe",
        start() { throw new Error("the subscriber must not own this stream"); },
        onLine: (line) => lines.push(JSON.parse(line)),
        onReady: () => { ready = true; },
    });
    t.after(() => handle.kill());
    await waitUntil(() => ready);
    assert.equal(broker.connections, 2);
    assert.deepEqual(lines, [{ name: "worker" }], "unadmitted replay must not survive the retry");
});

test("closing a subscriber settles an outstanding mark", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await fakeBroker(t, directory, "pending-mark", (socket) => {
        socket.write(`${JSON.stringify({ ready: true, seq: 0 })}\n`);
    });
    let ready = false;
    const handle = shareCliStream({
        directory, identity: "pending-mark", kind: "describe",
        start() { throw new Error("the subscriber must not own this stream"); },
        onReady: () => { ready = true; },
    });
    await waitUntil(() => ready);
    const pending = handle.mark();
    handle.kill();
    assert.equal(await pending, null);
});

test("a runner subscription killed before the CLI resolves never prepares a shared stream", { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    let streams = 0;
    let resolveCli;
    const runner = createSharedCliRunner({ stream() { streams++; return { kill() {} }; } }, {
        command: "aspire", directory, resolveExecutable: () => new Promise((done) => { resolveCli = done; }),
    });
    const exits = [];
    const handle = runner.stream(["ps", "--follow"], { onExit: (result) => exits.push(result) });
    handle.kill();
    resolveCli(join(directory, "aspire"));
    await delay(100);
    assert.deepEqual(exits, [{ code: null, cancelled: true }]);
    assert.equal(streams, 0);
    assert.equal(handle.mark(), null);
    assert.deepEqual(await readdir(directory), [], "no shared secret or endpoint is created");
});

test("a broker left by a finished subscription does not start its command for a later subscriber", { timeout: 20_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "acs-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const starts = [];
    const first = new Promise((done) => shareCliStream({
        directory, identity: "abandoned", kind: "describe",
        start() { starts.push("first"); return { kill() {} }; },
        onExit: done,
    }));
    // Blocking past the connection deadline makes the first subscription create its broker and
    // give up before it is admitted, so the broker outlives it.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_100);
    assert.match((await first).error, /Timed out connecting/);

    let ready = false;
    const second = shareCliStream({
        directory, identity: "abandoned", kind: "describe",
        start() { starts.push("second"); return { kill() {} }; },
        onReady: () => { ready = true; },
    });
    t.after(() => second.kill());
    await waitUntil(() => ready);
    assert.deepEqual(starts, ["second"]);
});

// These scenarios each wait out a connection timeout, so they run concurrently.
describe("shared stream timeouts", { concurrency: true }, () => {
    test("a subscriber stops waiting for an authenticated broker that never admits it", { timeout: 20_000 }, async (t) => {
        const directory = await mkdtemp(join(tmpdir(), "acs-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        const broker = await fakeBroker(t, directory, "silent", () => {});
        let ready = false;
        let started = false;
        const exit = await new Promise((done) => shareCliStream({
            directory, identity: "silent", kind: "describe",
            start() { started = true; return { kill() {} }; },
            onReady: () => { ready = true; },
            onExit: done,
        }));
        assert.match(exit.error, /Timed out authenticating/);
        assert.equal(ready, false);
        assert.equal(started, false);
        assert.equal(broker.connections, 1);
        assert.equal(broker.verified, 1);
    });

    test("a ready subscription survives a quiet period longer than the connection timeout", { timeout: 20_000 }, async (t) => {
        const directory = await mkdtemp(join(tmpdir(), "acs-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        let observers;
        let starts = 0;
        let ready = false;
        const lines = [];
        const exits = [];
        const handle = shareCliStream({
            directory, identity: "quiet", kind: "describe",
            start(options) {
                starts++;
                observers = options;
                return { kill() {} };
            },
            onLine: (line) => lines.push(line),
            onReady: () => { ready = true; },
            onExit: (result) => exits.push(result),
        });
        t.after(() => handle.kill());
        await waitUntil(() => ready);
        // Outlasts every connection and handshake timeout on both ends of the socket.
        await delay(6_000);
        observers.onLine(JSON.stringify({ name: "api", state: "Running" }));
        await waitUntil(() => lines.length === 1);
        assert.deepEqual(exits, []);
        assert.equal(starts, 1);
    });

    test("a subscriber that keeps losing its broker before ready stops at its original deadline", { timeout: 20_000 }, async (t) => {
        const directory = await mkdtemp(join(tmpdir(), "acs-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        const broker = await fakeBroker(t, directory, "closing", (socket) => socket.end());
        let started = false;
        const exit = await new Promise((done) => shareCliStream({
            directory, identity: "closing", kind: "describe",
            start() { started = true; return { kill() {} }; },
            onExit: done,
        }));
        assert.match(exit.error, /Timed out connecting/);
        assert.ok(broker.connections > 1, "the subscriber retried before giving up");
        assert.equal(started, false);
    });

    test("a runner subscription stops waiting for a CLI that never resolves", { timeout: 20_000 }, async (t) => {
        const directory = await mkdtemp(join(tmpdir(), "acs-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        let streams = 0;
        const runner = createSharedCliRunner({ stream() { streams++; return { kill() {} }; } }, {
            command: "aspire", directory, resolveExecutable: () => new Promise(() => {}),
        });
        let handle;
        const exit = await new Promise((done) => {
            handle = runner.stream(["ps", "--follow"], { onExit: done });
        });
        assert.match(exit.error, /Timed out resolving/);
        assert.equal(streams, 0);
        assert.equal(handle.mark(), null);
        assert.deepEqual(await readdir(directory), [], "no shared secret or endpoint is created");
    });

    test("a subscriber stops waiting for an endpoint that trickles bytes without authenticating", { timeout: 20_000 }, async (t) => {
        const directory = await mkdtemp(join(tmpdir(), "acs-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        const secret = randomBytes(32).toString("hex");
        await writeFile(join(directory, "secret"), secret, { mode: 0o600 });
        const timers = new Set();
        t.after(() => { for (const timer of timers) clearInterval(timer); });
        await listenAt(t, streamEndpoint(directory, secret, "trickle").endpoint, (socket) => {
            socket.once("data", () => {
                // Each byte would reset an idle timeout without ever completing the handshake.
                const timer = setInterval(() => socket.write(" "), 200);
                timers.add(timer);
                socket.once("close", () => clearInterval(timer));
            });
        });
        let ready = false;
        const exit = await new Promise((done) => shareCliStream({
            directory, identity: "trickle", kind: "describe",
            start() { throw new Error("the subscriber must not own this stream"); },
            onReady: () => { ready = true; },
            onExit: done,
        }));
        assert.match(exit.error, /Timed out authenticating/);
        assert.equal(ready, false);
    });
});