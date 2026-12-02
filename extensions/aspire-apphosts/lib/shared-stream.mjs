import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { constants, linkSync, lstatSync, mkdirSync, openSync, readFileSync, closeSync, writeFileSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
    assertLocalAppHostPath, cliDependsOnWorkingDirectory, defaultAspireCliCommand,
    isResourceSnapshot, pathKey, psRecordPid, psRecordStatus,
} from "./app-model.mjs";

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_REPLAY_BYTES = 16 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 5_000;
const MARK_TIMEOUT_MS = 120_000;
const owners = new Map();
const writers = new WeakMap();
// Secrets and nonces are 32 random bytes in lowercase hex.
const isRandomHex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function privateDirectory(directory) {
    try {
        assertLocalAppHostPath(directory);
    } catch (error) {
        if (error.code !== "network_apphost_target") throw error;
        throw new Error("Network paths are not supported for the shared Aspire stream directory.", { cause: error });
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink()
        || (process.platform !== "win32" && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
        throw new Error("The shared Aspire stream directory is not private.");
    }
}

function unixEndpoint(directory, key) {
    const endpoint = join(directory, `${key}.sock`);
    if (Buffer.byteLength(endpoint) < 100) return endpoint;
    const directoryHash = createHash("sha256").update(directory).digest("hex").slice(0, 12);
    const shortDirectory = join(sep, "tmp", `ac-${process.getuid()}-${directoryHash}`);
    privateDirectory(shortDirectory);
    return join(shortDirectory, `${key}.sock`);
}

function sharedSecret(directory) {
    privateDirectory(directory);
    const path = join(directory, "secret");
    const temporary = join(directory, `secret-${randomBytes(12).toString("hex")}.tmp`);
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
        try {
            writeFileSync(fd, randomBytes(32).toString("hex"));
        } finally {
            closeSync(fd);
        }
        // Publish a complete key without replacing a key won by another provider.
        try {
            linkSync(temporary, path);
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }
    } finally {
        unlinkSync(temporary);
    }
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()
        || (process.platform !== "win32" && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
        throw new Error("The shared Aspire stream secret is not private.");
    }
    const secret = readFileSync(path, "utf8");
    if (!isRandomHex(secret)) {
        throw new Error("The shared Aspire stream secret is invalid.");
    }
    return secret;
}

// Proofs bind the stream key and fresh nonces from both peers, so an exchange observed
// on one connection cannot authenticate another connection or stream.
function proof(secret, role, key, clientNonce, serverNonce) {
    return createHmac("sha256", secret).update(`${role}\0${key}\0${clientNonce}\0${serverNonce}`).digest("hex");
}

function matches(actual, expected) {
    if (typeof actual !== "string") return false;
    const left = Buffer.from(actual);
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
}

function writerFor(socket) {
    let writer = writers.get(socket);
    if (writer) return writer;
    writer = { queue: [], queuedBytes: 0, replays: 0, waiting: false };
    writers.set(socket, writer);
    socket.on("drain", () => {
        writer.waiting = false;
        drainWrites(socket, writer);
    });
    socket.once("close", () => {
        writer.queue.length = 0;
        writer.queuedBytes = 0;
    });
    return writer;
}

function drainWrites(socket, writer) {
    if (writer.waiting || socket.destroyed) return;
    while (writer.queue.length) {
        const next = writer.queue[0];
        let text;
        if (next.replay) {
            const item = next.replay.next();
            if (item.done) {
                writer.queue.shift();
                writer.replays -= 1;
                continue;
            }
            text = `{"resource":${item.value.text},"seq":${item.value.seq}}`;
        } else if (next.end) {
            writer.queue.shift();
            socket.end();
            return;
        } else {
            writer.queue.shift();
            writer.queuedBytes -= next.bytes;
            text = next.text;
        }
        if (Buffer.byteLength(text) > MAX_FRAME_BYTES) {
            socket.destroy(new Error("Shared Aspire stream frame is too large."));
            return;
        }
        if (!socket.write(`${text}\n`)) {
            writer.waiting = true;
            return;
        }
    }
}

function sendText(socket, text) {
    if (socket.destroyed) return;
    const writer = writerFor(socket);
    const bytes = Buffer.byteLength(text) + 1;
    if (writer.queuedBytes + socket.writableLength + bytes > MAX_REPLAY_BYTES) {
        socket.destroy(new Error("Shared Aspire stream consumer is too slow."));
        return;
    }
    writer.queue.push({ text, bytes });
    writer.queuedBytes += bytes;
    drainWrites(socket, writer);
}

function sendReplay(socket, cache) {
    if (socket.destroyed) return;
    const writer = writerFor(socket);
    if (writer.replays >= 2) {
        socket.destroy(new Error("Shared Aspire stream consumer is too slow."));
        return;
    }
    writer.replays += 1;
    writer.queue.push({ replay: [...cache.values()].values() });
    drainWrites(socket, writer);
}

function endAfterWrites(socket) {
    if (socket.destroyed) return;
    const writer = writerFor(socket);
    writer.queue.push({ end: true });
    drainWrites(socket, writer);
}

function send(socket, frame) {
    sendText(socket, JSON.stringify(frame));
}

function receive(socket, onFrame) {
    let pending = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
        pending += chunk;
        let index;
        while ((index = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, index);
            pending = pending.slice(index + 1);
            if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
                socket.destroy(new Error("Shared Aspire stream frame is too large."));
                return;
            }
            try {
                onFrame(JSON.parse(line));
            } catch (error) {
                socket.destroy(error);
                return;
            }
        }
        if (Buffer.byteLength(pending) > MAX_FRAME_BYTES) {
            socket.destroy(new Error("Shared Aspire stream frame is too large."));
        }
    });
}

// Cache entries record the broker sequence that last changed them so authoritative
// reconciliation can keep updates that arrived after the subscriber's snapshot began.
function cacheSet(cache, key, text, seq, bytes) {
    bytes -= Buffer.byteLength(cache.get(key)?.text ?? "");
    if (text === null) cache.delete(key);
    else {
        cache.set(key, { text, seq });
        bytes += Buffer.byteLength(text);
    }
    return bytes;
}

function cacheLine(cache, line, kind, bytes, seq) {
    let value;
    try { value = JSON.parse(line); } catch { return { bytes, snapshot: false }; }
    const set = (key, text) => { bytes = cacheSet(cache, key, text, seq, bytes); };
    if (kind === "ps") {
        const status = psRecordStatus(value);
        if (!status) return { bytes, snapshot: false };
        const key = pathKey(value.appHostPath);
        const stopped = status === "stopped";
        const previousPid = cache.has(key) ? psRecordPid(JSON.parse(cache.get(key).text)) : null;
        const currentPid = psRecordPid(value);
        if (stopped && cache.has(key)
            && (previousPid == null || currentPid == null || previousPid !== currentPid)) {
            return { bytes, snapshot: false };
        }
        set(key, stopped ? null : line);
    } else {
        const resources = value?.resources;
        if (typeof value?.name === "string" && !isResourceSnapshot([value])) {
            return { bytes, snapshot: false, invalidSnapshot: true };
        }
        if (Array.isArray(resources)) {
            if (!isResourceSnapshot(resources)) return { bytes, snapshot: false, invalidSnapshot: true };
            cache.clear();
            bytes = 0;
        }
        for (const resource of Array.isArray(resources) ? resources : [value]) {
            if (typeof resource?.name === "string") {
                set(resource.name, JSON.stringify(resource));
            }
        }
        return { bytes, snapshot: Array.isArray(resources) };
    }
    return { bytes, snapshot: false };
}

function ownStream(endpoint, key, secret, kind, start) {
    if (owners.has(endpoint)) return Promise.resolve();
    return new Promise((resolveListen, rejectListen) => {
        const clients = new Set();
        const sockets = new Set();
        const cache = new Map();
        let handle;
        let stopped = false;
        let startupTimer;
        let cacheBytes = 0;
        let seq = 0;
        let reconciledSince = -1;
        let streamedSnapshotSince = -1;
        let needsReconciliation = false;
        const markQueue = [];
        let marking = null;
        let markTimer;
        let queueTimer;
        const notifyQueuedMarks = () => {
            for (const queued of markQueue) send(queued.socket, { markQueued: queued.id });
        };
        const updateQueueTimer = () => {
            if (markQueue.length && !queueTimer) {
                queueTimer = setInterval(notifyQueuedMarks, MARK_TIMEOUT_MS / 2);
                queueTimer.unref?.();
            } else if (!markQueue.length && queueTimer) {
                clearInterval(queueTimer);
                queueTimer = null;
            }
        };
        const grantMark = () => {
            if (stopped || marking) return;
            while (markQueue.length) {
                const next = markQueue.shift();
                if (next.socket.destroyed || !clients.has(next.socket)) continue;
                marking = next;
                markTimer = setTimeout(() => next.socket.destroy(), MARK_TIMEOUT_MS);
                markTimer.unref?.();
                send(next.socket, { marked: next.id, seq: ++seq });
                notifyQueuedMarks();
                updateQueueTimer();
                return;
            }
            updateQueueTimer();
        };
        const releaseMark = () => {
            clearTimeout(markTimer);
            marking = null;
            grantMark();
        };
        const close = () => {
            stopped = true;
            clearTimeout(startupTimer);
            clearTimeout(markTimer);
            clearInterval(queueTimer);
            server.close();
            if (owners.get(endpoint) === stop) owners.delete(endpoint);
        };
        const stop = () => {
            if (stopped) return;
            stopped = true;
            handle?.kill();
            for (const socket of sockets) socket.destroy();
            close();
        };
        const finish = (result) => {
            if (stopped) return;
            for (const socket of clients) {
                send(socket, { exit: result });
                endAfterWrites(socket);
            }
            for (const socket of sockets) {
                if (!clients.has(socket)) socket.destroy();
            }
            // Let the exit frame drain before destroying subscriptions.
            close();
        };
        const overLimit = () => {
            if (cacheBytes <= MAX_REPLAY_BYTES) return false;
            replayOverflow();
            return true;
        };
        const replayOverflow = () => {
            finish({ code: null, error: "Shared Aspire stream replay exceeded its memory limit." });
            handle?.kill();
        };
        // An authoritative describe replaces cached resources for every subscriber. Preserve
        // stream updates received after `since`, and retain the mark on snapshot entries.
        const resetClient = (client) => {
            send(client, { reset: true });
            sendReplay(client, cache);
            send(client, { resetEnd: true, seq, needsReconciliation });
        };
        const reconcile = (since, entries, source) => {
            // A snapshot started before one already applied is older and could restore removed
            // resources. Drop it and resync only the sender, which already applied it locally.
            if (since < Math.max(reconciledSince, streamedSnapshotSince)) {
                resetClient(source);
                return;
            }
            reconciledSince = since;
            const newer = [...cache].filter(([, entry]) => entry.seq > since);
            needsReconciliation = newer.length > 0;
            cache.clear();
            cacheBytes = 0;
            for (const [name, text] of entries) cacheBytes = cacheSet(cache, name, text, since, cacheBytes);
            for (const [name, entry] of newer) cacheBytes = cacheSet(cache, name, entry.text, entry.seq, cacheBytes);
            if (overLimit()) return;
            for (const client of clients) resetClient(client);
        };
        const server = createServer((socket) => {
            sockets.add(socket);
            socket.on("error", () => {});
            let clientNonce;
            let serverNonce;
            let authenticated = false;
            // An authoritative snapshot arrives as begin, chunks, end so it is never limited
            // by a single frame; buffering stays within the replay bound.
            let pending = null;
            socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy());
            receive(socket, (frame) => {
                if (authenticated) {
                    if (kind !== "describe" || stopped || !clients.has(socket)) return;
                    if (frame.mark !== undefined) {
                        if (!Number.isSafeInteger(frame.mark) || frame.mark < 1
                            || marking?.socket === socket || markQueue.some((item) => item.socket === socket)) {
                            throw new Error("Invalid shared Aspire stream mark.");
                        }
                        markQueue.push({ socket, id: frame.mark });
                        grantMark();
                        updateQueueTimer();
                        return;
                    }
                    if (frame.markFinished !== undefined) {
                        if (!marking || marking.socket !== socket || marking.id !== frame.markFinished) {
                            throw new Error("Invalid shared Aspire stream mark release.");
                        }
                        releaseMark();
                        return;
                    }
                    const request = frame.reconcile;
                    if (request?.begin === true || request?.overflow === true) {
                        if (pending || !Number.isSafeInteger(request.since) || request.since < 0 || request.since > seq) {
                            throw new Error("Invalid shared Aspire stream reconciliation.");
                        }
                        // A snapshot that cannot be replayed must not leave stale replay behind.
                        if (request.overflow) return replayOverflow();
                        pending = { since: request.since, entries: [], bytes: 0 };
                    } else if (pending && Array.isArray(request?.chunk)) {
                        for (const resource of request.chunk) {
                            if (typeof resource?.name !== "string") continue;
                            const text = JSON.stringify(resource);
                            pending.bytes += Buffer.byteLength(text);
                            if (pending.bytes > MAX_REPLAY_BYTES) {
                                pending = null;
                                return replayOverflow();
                            }
                            pending.entries.push([resource.name, text]);
                        }
                    } else if (pending && request?.end === true) {
                        const { since, entries } = pending;
                        pending = null;
                        reconcile(since, entries, socket);
                    } else {
                        throw new Error("Invalid shared Aspire stream reconciliation.");
                    }
                    return;
                }
                // The client speaks first so a peer that cannot write never sees a server proof.
                if (!serverNonce) {
                    if (!isRandomHex(frame.nonce)) throw new Error("Shared Aspire stream authentication failed.");
                    clientNonce = frame.nonce;
                    serverNonce = randomBytes(32).toString("hex");
                    send(socket, { nonce: serverNonce, proof: proof(secret, "server", key, clientNonce, serverNonce) });
                    return;
                }
                if (!matches(frame.proof, proof(secret, "client", key, clientNonce, serverNonce))) {
                    throw new Error("Shared Aspire stream authentication failed.");
                }
                authenticated = true;
                socket.setTimeout(0);
                if (stopped) return socket.end();
                clearTimeout(startupTimer);
                clients.add(socket);
                sendReplay(socket, cache);
                if (!handle) {
                    handle = start({
                        onLine(line) {
                            if (stopped) return;
                            seq += 1;
                            const update = cacheLine(cache, line, kind, cacheBytes, seq);
                            if (update.invalidSnapshot) {
                                finish({ code: null, error: "The Aspire stream returned an invalid resource snapshot." });
                                handle?.kill();
                                return;
                            }
                            cacheBytes = update.bytes;
                            if (update.snapshot) {
                                streamedSnapshotSince = seq;
                                if (!marking) needsReconciliation = false;
                            }
                            if (overLimit()) return;
                            if (kind === "describe" && marking && !needsReconciliation) {
                                needsReconciliation = true;
                                for (const client of clients) send(client, { reconciliationRequired: true });
                            }
                            for (const client of clients) send(client, { line, seq });
                        },
                        onExit: finish,
                    });
                    // The subscription that created this broker has finished. Stopping destroys this socket
                    // before `ready`, so the subscriber retries and owns a broker with its own `start`.
                    if (!handle) return stop();
                    if (stopped) handle.kill();
                }
                send(socket, { ready: true, seq, needsReconciliation });
            });
            socket.once("close", () => {
                sockets.delete(socket);
                clients.delete(socket);
                for (let index = markQueue.length - 1; index >= 0; index--) {
                    if (markQueue[index].socket === socket) markQueue.splice(index, 1);
                }
                if (marking?.socket === socket) releaseMark();
                else updateQueueTimer();
                if (!stopped && clients.size === 0 && (handle || sockets.size === 0)) stop();
            });
        });
        server.once("error", rejectListen);
        server.listen(endpoint, () => {
            server.off("error", rejectListen);
            server.on("error", (error) => {
                finish({ code: null, error: `Shared Aspire stream listener failed: ${error.code ?? "unknown error"}.` });
                handle?.kill();
            });
            owners.set(endpoint, stop);
            startupTimer = setTimeout(stop, CONNECT_TIMEOUT_MS);
            startupTimer.unref?.();
            resolveListen();
        });
    });
}

// Each provider can own a broker. Other sessions subscribe over authenticated local IPC;
// no daemon, command execution endpoint, or renderer-visible discovery data is needed.
export function shareCliStream({
    identity,
    kind,
    start,
    onLine,
    onExit,
    onReady,
    onReconciliationRequired,
    directory = process.platform === "win32"
        ? join(homedir(), ".aspire", "canvas-streams")
        : join(tmpdir(), `ac-${process.getuid()}`),
}) {
    let socket;
    let killed = false;
    let finished = false;
    let retryTimer;
    let ready = false;
    let resetResources = null;
    let replay = [];
    let nextMark = 0;
    const pendingMarks = new Map();
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    const finish = (result) => {
        if (finished) return;
        finished = true;
        clearTimeout(retryTimer);
        resetResources = null;
        replay = [];
        for (const { resolve: resolveMark, timer } of pendingMarks.values()) {
            clearTimeout(timer);
            resolveMark(null);
        }
        pendingMarks.clear();
        const current = socket;
        socket = null;
        current?.destroy();
        onExit?.(result);
    };
    const retry = () => {
        if (killed || finished) return;
        if (Date.now() >= deadline) {
            finish({ code: null, error: "Timed out connecting to the shared Aspire stream." });
            return;
        }
        retryTimer = setTimeout(connect, 25);
        retryTimer.unref?.();
    };
    const connect = () => {
        if (killed || finished) return;
        resetResources = null;
        replay = [];
        let secret;
        let key;
        let endpoint;
        let socketInfo;
        try {
            secret = sharedSecret(directory);
            key = createHash("sha256").update(`v4\0${secret}\0${identity}`).digest("hex").slice(0, 32);
            endpoint = process.platform === "win32"
                ? `\\\\.\\pipe\\aspire-canvas-${key}`
                : unixEndpoint(directory, key);
            if (process.platform !== "win32") {
                try { socketInfo = lstatSync(endpoint); } catch (error) {
                    if (error.code !== "ENOENT") throw error;
                }
            }
        } catch (error) {
            if (error.code === "EAGAIN") return retry();
            finish({ code: null, error: `Unable to prepare shared Aspire streams: ${error.message}` });
            return;
        }
        let authenticated = false;
        const nonce = randomBytes(32).toString("hex");
        const current = createConnection(endpoint);
        socket = current;
        const timedOut = () => finish({ code: null, error: "Timed out authenticating the shared Aspire stream." });
        // Any byte resets an idle timeout, so an unauthenticated peer gets an absolute one.
        const authenticationTimer = setTimeout(timedOut, CONNECT_TIMEOUT_MS);
        authenticationTimer.unref?.();
        current.once("connect", () => send(current, { nonce }));
        receive(current, (frame) => {
            if (finished || killed) return;
            if (!authenticated) {
                if (!isRandomHex(frame.nonce) || !matches(frame.proof, proof(secret, "server", key, nonce, frame.nonce))) {
                    throw new Error("Shared Aspire stream server authentication failed.");
                }
                authenticated = true;
                clearTimeout(authenticationTimer);
                // A verified broker can replay a large cache before `ready`, so it only has to keep making progress.
                current.setTimeout(CONNECT_TIMEOUT_MS, timedOut);
                send(current, { proof: proof(secret, "client", key, nonce, frame.nonce) });
            } else if (typeof frame.line === "string" || (frame.resource && typeof frame.resource === "object")) {
                const line = typeof frame.line === "string" ? frame.line : JSON.stringify(frame.resource);
                if (resetResources) {
                    try { resetResources.push(JSON.parse(line)); } catch { /* ignored like stream noise */ }
                } else if (!ready) {
                    replay.push({ line, seq: frame.seq });
                } else {
                    onLine?.(line, frame.seq);
                }
            } else if (frame.reset) {
                resetResources = [];
            } else if (frame.resetEnd && resetResources) {
                // Deliver the reconciled cache as one snapshot so consumers never observe it half-applied.
                const resources = resetResources;
                resetResources = null;
                const line = JSON.stringify({ resources });
                if (!ready) replay.push({ line, seq: frame.seq });
                else onLine?.(line, frame.seq);
                if (frame.needsReconciliation) onReconciliationRequired?.();
            } else if (frame.reconciliationRequired) {
                onReconciliationRequired?.();
            } else if (frame.markQueued !== undefined) {
                const pending = pendingMarks.get(frame.markQueued);
                if (pending && !pending.started) pending.timer.refresh();
            } else if (frame.marked !== undefined) {
                const pending = pendingMarks.get(frame.marked);
                if (!pending || pending.started || !Number.isSafeInteger(frame.seq) || frame.seq < 0) {
                    throw new Error("Invalid shared Aspire stream mark response.");
                }
                pending.started = true;
                pending.timer.refresh();
                const complete = (ok, error) => {
                    if (pendingMarks.get(frame.marked) !== pending) return;
                    pendingMarks.delete(frame.marked);
                    clearTimeout(pending.timer);
                    send(current, { markFinished: frame.marked });
                    if (ok) pending.resolve(frame.seq);
                    else pending.reject(error);
                };
                try {
                    Promise.resolve(pending.onStart?.(frame.seq)).then(
                        () => complete(true),
                        (error) => complete(false, error),
                    );
                } catch (error) {
                    complete(false, error);
                }
            } else if (frame.exit) {
                finish(frame.exit);
            } else if (frame.ready) {
                current.setTimeout(0);
                ready = true;
                for (const item of replay) onLine?.(item.line, item.seq);
                replay = [];
                if (frame.needsReconciliation) onReconciliationRequired?.();
                onReady?.();
            }
        });
        current.once("error", async (error) => {
            if (killed || finished) return;
            // The broker can stop at any point before `ready`, including during the handshake; take over instead of failing.
            if (!ready && (error.code === "ECONNRESET" || error.code === "EPIPE")) return retry();
            if (error.code !== "ENOENT" && error.code !== "ECONNREFUSED") {
                finish({ code: null, error: `Shared Aspire stream connection failed: ${error.code ?? error.message}.` });
                return;
            }
            try {
                // Unix retains socket files after a crash. Reclaim only refused sockets
                // whose identity still matches the failed connection attempt.
                if (error.code === "ECONNREFUSED" && socketInfo?.isSocket()) {
                    const now = lstatSync(endpoint);
                    if (now.ino === socketInfo.ino && now.mtimeMs === socketInfo.mtimeMs) unlinkSync(endpoint);
                }
                // A broker outlives a subscription that gives up, so only a live subscription starts its command.
                await ownStream(endpoint, key, secret, kind, (observers) => (finished ? null : start(observers)));
            } catch (listenError) {
                if (!["EADDRINUSE", "ENOENT"].includes(listenError.code)) {
                    finish({ code: null, error: `Unable to start shared Aspire streams: ${listenError.message}` });
                    return;
                }
            }
            retry();
        });
        current.once("close", (hadError) => {
            clearTimeout(authenticationTimer);
            if (killed || finished || hadError) return;
            // Until `ready`, the broker has not admitted this subscriber and may have stopped.
            if (!ready) return retry();
            finish({ code: null, error: "The shared Aspire stream owner disconnected." });
        });
    };
    queueMicrotask(connect);
    return {
        kill() {
            if (killed) return;
            killed = true;
            finish({ code: null, cancelled: true });
        },
        // onStart begins the capture when granted and holds the mark until its promise settles.
        mark(onStart) {
            if (!ready || finished || killed) return null;
            const id = ++nextMark;
            return new Promise((resolveMark, rejectMark) => {
                const timer = setTimeout(() => {
                    finish({ code: null, error: "Timed out marking the shared Aspire stream." });
                }, MARK_TIMEOUT_MS);
                timer.unref?.();
                pendingMarks.set(id, { resolve: resolveMark, reject: rejectMark, onStart, timer });
                send(socket, { mark: id });
            });
        },
        // Publish the snapshot captured by onStart to the broker and its subscribers.
        reconcile(since, resources) {
            if (!ready || finished || killed || !Number.isSafeInteger(since) || !isResourceSnapshot(resources)) return false;
            const prefix = '{"reconcile":{"chunk":[';
            const suffix = "]}}";
            const frames = [];
            let batch = [];
            let batchBytes = 0;
            let total = socket.writableLength;
            let overflow = false;
            const flush = () => {
                if (!batch.length) return;
                const text = `${prefix}${batch.join(",")}${suffix}`;
                frames.push(text);
                total += batchBytes;
                batch = [];
            };
            for (const resource of resources) {
                const text = JSON.stringify(resource);
                const bytes = Buffer.byteLength(text) + 1;
                // A resource that cannot fit in one frame could not be replayed either.
                if (bytes + prefix.length + suffix.length > MAX_FRAME_BYTES) {
                    overflow = true;
                    break;
                }
                if (batch.length && batchBytes + bytes + prefix.length + suffix.length > MAX_FRAME_BYTES) flush();
                if (!batch.length) batchBytes = prefix.length + suffix.length;
                batch.push(text);
                batchBytes += bytes;
                if (total + batchBytes > MAX_REPLAY_BYTES) {
                    overflow = true;
                    break;
                }
            }
            if (overflow) {
                send(socket, { reconcile: { since, overflow: true } });
                return true;
            }
            flush();
            send(socket, { reconcile: { since, begin: true } });
            for (const text of frames) sendText(socket, text);
            send(socket, { reconcile: { end: true } });
            return true;
        },
    };
}

export function createSharedCliRunner(runner, {
    command = runner.command ?? defaultAspireCliCommand(),
    resolveExecutable,
    directory,
} = {}) {
    return {
        ...runner,
        stream(args, options = {}) {
            if (!["ps", "describe"].includes(args[0]) || !args.includes("--follow")) {
                return runner.stream(args, options);
            }
            let subscription;
            let killed = false;
            let exited = false;
            // Owned processes write this subscription's diagnostic log until they exit.
            let ownedRunning = 0;
            let ownedFailure = null;
            const onExit = (result) => {
                if (exited) return;
                // The owner's diagnostic file belongs to the physical process, not its original
                // subscription, so a cancel waits until every process this subscription started has exited.
                if (result.cancelled && ownedRunning > 0) return;
                exited = true;
                // A subscription that leaves after its process failed reports that failure so the
                // diagnostic log is kept, including when the cancel races the broker's exit frame.
                options.onExit?.(result.cancelled && ownedFailure ? { ...ownedFailure, afterRelease: true } : result);
            };
            const timer = setTimeout(() => {
                killed = true;
                onExit({ code: null, error: "Timed out resolving the shared Aspire CLI executable." });
            }, CONNECT_TIMEOUT_MS);
            timer.unref?.();
            resolveExecutable(command, options.env ?? process.env, {
                cwd: options.cwd,
                forSharing: true,
            }).then((executable) => {
                clearTimeout(timer);
                if (killed) return;
                const sharedArgs = args.filter((arg, index) => arg !== "--log-file" && args[index - 1] !== "--log-file");
                const appHostIndex = sharedArgs.indexOf("--apphost");
                if (appHostIndex >= 0) sharedArgs[appHostIndex + 1] = pathKey(sharedArgs[appHostIndex + 1]);
                const environment = options.env ?? Object.fromEntries(Object.entries(process.env)
                    .filter(([name]) => /^(ASPIRE_|DOTNET_ROOT|HOME$|USERPROFILE$|PATH$)/i.test(name)));
                const environmentEntries = Object.entries(environment).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
                const seenEnvironmentKeys = new Set();
                const identityEnvironment = process.platform === "win32"
                    ? environmentEntries.flatMap(([name, value]) => {
                        const key = name.toUpperCase();
                        if (seenEnvironmentKeys.has(key)) return [];
                        seenEnvironmentKeys.add(key);
                        return [[key, value]];
                    })
                    : environmentEntries;
                const identity = JSON.stringify({
                    executable: pathKey(executable),
                    args: sharedArgs,
                    cwd: args[0] === "ps" && !cliDependsOnWorkingDirectory(command, environment)
                        ? null : pathKey(options.cwd ?? process.cwd()),
                    environment: identityEnvironment,
                });
                subscription = shareCliStream({
                    identity,
                    kind: args[0],
                    directory,
                    start: (observers) => {
                        ownedRunning += 1;
                        ownedFailure = null;
                        let stopping = false;
                        const handle = runner.stream(args, {
                            ...options,
                            ...observers,
                            executable,
                            onExit(result) {
                                ownedRunning -= 1;
                                // A broker stop kills the process; only an unrequested failure needs its log kept.
                                if (!stopping && (result.error || result.code !== 0)) ownedFailure = result;
                                observers.onExit(result);
                                // This subscription already left and was held back until its owned processes exit.
                                if (killed && ownedRunning === 0) onExit({ code: null, cancelled: true });
                            },
                        });
                        return {
                            ...handle,
                            kill() {
                                stopping = true;
                                handle.kill();
                            },
                        };
                    },
                    onLine: options.onLine,
                    onExit,
                    onReady: options.onReady,
                    onReconciliationRequired: options.onReconciliationRequired,
                });
            }, (error) => {
                clearTimeout(timer);
                if (!killed) onExit({ code: null, error: `Unable to resolve shared Aspire CLI: ${error.message}` });
            });
            return {
                kill() {
                    killed = true;
                    clearTimeout(timer);
                    subscription?.kill();
                    onExit({ code: null, cancelled: true });
                },
                mark(onStart) {
                    return killed ? null : subscription?.mark(onStart) ?? null;
                },
                reconcile(since, resources) {
                    return killed ? false : subscription?.reconcile(since, resources) ?? false;
                },
            };
        },
    };
}
