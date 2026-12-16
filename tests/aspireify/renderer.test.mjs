import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import * as interactionModel from "../../extensions/aspireify/ui/interaction-model.js";
import * as resourceTypes from "../../extensions/aspireify/ui/resource-types.js";
import * as connectionsTreeModel from "../../extensions/aspireify/ui/connections-tree.js";
import { createCanvasTestDom } from "../fixtures/canvas-test-dom.mjs";

const rendererSource = (await readFile(
    new URL("../../extensions/aspireify/ui/app.js", import.meta.url),
    "utf8",
)).replace(/^import \{[\s\S]*?\} from "\.\/[^"]+";\r?\n/gm, "");
const indexSource = await readFile(new URL("../../extensions/aspireify/ui/index.html", import.meta.url), "utf8");
const targetA = "C:\\reviews\\A.AppHost.csproj";
const targetB = "C:\\reviews\\B.AppHost.csproj";

function review(appHostPath, revision, overrides = {}) {
    return {
        appHostPath,
        apphostStyle: "csharp-sdk",
        revision,
        proposalLoaded: true,
        confirmed: true,
        confirmationDelivered: true,
        proposalGeneration: 1,
        confirmedGeneration: 1,
        services: [],
        proposalHash: "a".repeat(64),
        proposal: {
            generatedAt: "2026-01-01T00:00:00.000Z",
            resources: [],
            edges: [],
        },
        validation: { issues: [], resourceIssues: {} },
        ...overrides,
    };
}

async function createRenderer(initialSnapshot, { renderPlan = false, narrow = false, deferAnimationFrames = false } = {}) {
    const dom = createCanvasTestDom(indexSource);
    const documentListeners = dom.listeners;
    const requests = [];
    let currentSnapshot = initialSnapshot;
    let events;
    const animationFrames = [];
    const flushAnimationFrames = () => {
        while (animationFrames.length) animationFrames.shift()();
    };
    const windowListeners = new Map();
    const resizeObservers = [];
    const node = (id) => id === "body" ? dom.document.body : dom.document.getElementById(id);
    const context = createContext({
        ...interactionModel,
        ...resourceTypes,
        ...connectionsTreeModel,
        URLSearchParams,
        structuredClone,
        setTimeout,
        clearInterval,
        HTMLElement: dom.HTMLElement,
        HTMLInputElement: dom.HTMLInputElement,
        HTMLTextAreaElement: dom.HTMLTextAreaElement,
        ResizeObserver: class {
            constructor(callback) {
                this.callback = callback;
                this.observed = new Set();
                resizeObservers.push(this);
            }
            observe(target) { this.observed.add(target); }
            unobserve(target) { this.observed.delete(target); }
            disconnect() { this.observed.clear(); }
            trigger(entries = []) { this.callback(entries, this); }
        },
        requestAnimationFrame: (callback) => deferAnimationFrames ? animationFrames.push(callback) : callback(),
        document: dom.document,
        window: {
            location: { search: "?token=renderer-test" },
            addEventListener(type, listener) {
                const previous = windowListeners.get(type);
                windowListeners.set(type, previous
                    ? (event) => { previous(event); listener(event); }
                    : listener);
            },
            matchMedia: (query) => ({ matches: query.includes("max-width") ? narrow : true }),
        },
        EventSource: class {
            constructor() { events = this; }
        },
        fetch: async (path, options) => {
            if (path === "/api/snapshot") {
                return { ok: true, json: async () => structuredClone(currentSnapshot) };
            }
            const response = Promise.withResolvers();
            requests.push({ path, body: JSON.parse(options.body), resolve: response.resolve });
            return response.promise;
        },
    });
    runInContext(rendererSource, context, { filename: "aspireify/ui/app.js" });
    if (!renderPlan) {
        runInContext("renderResourcePlan = () => {}; renderNotProposedItems = () => {};", context);
    }
    documentListeners.get("DOMContentLoaded")();
    await new Promise((resolve) => setImmediate(resolve));
    events.onopen();
    flushAnimationFrames();
    assert.equal(node("error").hidden, true);
    assert.equal(node("restart-review").hidden, !initialSnapshot.confirmed);

    return {
        node,
        requests,
        document: dom.document,
        documentListeners,
        windowListeners,
        resizeObservers,
        flushAnimationFrames,
        evaluate: (source) => runInContext(source, context),
        nodes() { return node("topology-nodes").querySelectorAll(".topology-node"); },
        paths() { return node("topology-lines").querySelectorAll(".topology-edge"); },
        select(id) {
            const button = this.nodes().find((candidate) => candidate.dataset.resourceId === id);
            assert.ok(button, `Resource ${id} is present on the map`);
            button.listeners.get("click")();
        },
        // Pin disc centers so spatial keyboard tests don't depend on the force layout.
        place(positions) {
            runInContext(`for (const [id, point] of Object.entries(${JSON.stringify(positions)})) {
                Object.assign(topology.nodes.get(id), point);
            }`, context);
        },
        press(key, target = dom.document.activeElement, { prevented: expected = true, ...modifiers } = {}) {
            let prevented = false;
            node("topology-nodes").listeners.get("keydown")({
                key, target, ...modifiers, preventDefault() { prevented = true; },
            });
            assert.equal(prevented, expected);
        },
        openRestart() {
            assert.equal(node("restart-review").disabled, false);
            node("restart-review").listeners.get("click")();
        },
        submitRestart() {
            assert.equal(node("restart-review-dialog").open, true);
            assert.equal(node("approve-restart").disabled, false);
            return node("restart-review-form").listeners.get("submit")({ preventDefault() {} });
        },
        pushSnapshot(nextSnapshot) {
            currentSnapshot = nextSnapshot;
            events.onmessage({ data: JSON.stringify({ type: "snapshot", snapshot: nextSnapshot }) });
            assert.equal(runInContext("snapshot.appHostPath", context), nextSnapshot.appHostPath);
        },
        respond(request, payload, status = 200) {
            request.resolve({ ok: status < 400, status, json: async () => payload });
        },
    };
}

for (const retargetBeforeResponse of [true, false]) {
    test(`retargeting ${retargetBeforeResponse ? "during" : "after"} a failed restart handoff closes its dialog`, async () => {
        const renderer = await createRenderer(review(targetA, 4));
        renderer.openRestart();
        assert.match(renderer.node("restart-review-target").textContent, /A\.AppHost\.csproj/);
        const submitted = renderer.submitRestart();
        assert.equal(renderer.requests[0].body.expectedAppHostPath, targetA);

        renderer.pushSnapshot(retargetBeforeResponse
            ? review(targetB, 9)
            : review(targetA, 5, { restartApproved: true, restartNotificationPending: true }));
        renderer.respond(renderer.requests[0], { delivered: false, error: "Chat unavailable." }, 202);
        await submitted;
        if (!retargetBeforeResponse) {
            assert.equal(renderer.node("restart-review-dialog").open, true);
            renderer.pushSnapshot(review(targetB, 9));
        }

        assert.equal(renderer.node("restart-review-dialog").open, false);
        assert.equal(renderer.requests.length, 1);
        renderer.openRestart();
        assert.match(renderer.node("restart-review-target").textContent, /B\.AppHost\.csproj/);
        const restarted = renderer.submitRestart();
        assert.equal(renderer.requests[1].body.expectedAppHostPath, targetB);
        assert.equal(renderer.requests[1].body.expectedRevision, 9);
        renderer.pushSnapshot(review(targetB, 10, { restartApproved: true }));
        renderer.respond(renderer.requests[1], { delivered: true });
        await restarted;
        assert.equal(renderer.node("restart-review-dialog").open, false);
    });
}

test("a same-target restart notification failure keeps the dialog available for retry", async () => {
    const renderer = await createRenderer(review(targetA, 4));
    renderer.openRestart();
    const submitted = renderer.submitRestart();
    renderer.pushSnapshot(review(targetA, 5, { restartApproved: true, restartNotificationPending: true }));
    renderer.respond(renderer.requests[0], { delivered: false, error: "Chat unavailable." }, 202);
    await submitted;

    assert.equal(renderer.node("restart-review-dialog").open, true);
    assert.equal(renderer.node("restart-review-error").textContent, "Chat unavailable.");
    assert.equal(renderer.node("approve-restart").disabled, false);
    const retried = renderer.submitRestart();
    assert.equal(renderer.requests[1].body.expectedAppHostPath, targetA);
    assert.equal(renderer.requests[1].body.expectedRevision, 5);
    renderer.pushSnapshot(review(targetA, 6, { restartApproved: true }));
    renderer.respond(renderer.requests[1], { delivered: true });
    await retried;
    assert.equal(renderer.node("restart-review-dialog").open, false);
});

function graphReview(names = ["api", "worker", "db", "isolated"], edges = [
    { id: "api-db", from: "api", to: "db", kind: "reference" },
    { id: "worker-db", from: "worker", to: "db", kind: "waitFor" },
], overrides = {}) {
    return review(targetA, 4, {
        confirmed: false,
        confirmationDelivered: false,
        confirmedGeneration: null,
        proposal: {
            generatedAt: "2026-01-01T00:00:00.000Z",
            resources: names.map((name) => ({ id: name, name, type: "Container", include: true })),
            edges,
        },
        ...overrides,
    });
}

test("one topology contains each resource once, nests children, and draws every connection beside the inspector", async () => {
    const renderer = await createRenderer(graphReview(
        ["web", "worker", "api", "postgres", "catalog", "queue"],
        [
            { id: "web-api", from: "web", to: "api", kind: "reference" },
            { id: "api-catalog", from: "api", to: "catalog", kind: "reference" },
            { id: "worker-catalog", from: "worker", to: "catalog", kind: "waitFor" },
            { id: "worker-queue", from: "worker", to: "queue", kind: "reference" },
            { id: "catalog-postgres", from: "catalog", to: "postgres", kind: "parent" },
        ],
    ), { renderPlan: true });
    const before = renderer.evaluate("JSON.stringify(snapshot)");
    const nodes = renderer.nodes();
    assert.equal(nodes.length, 6);
    assert.equal(new Set(nodes.map((node) => node.dataset.resourceId)).size, 6);
    const child = nodes.find((node) => node.dataset.resourceId === "catalog");
    const group = child.parentElement.parentElement;
    assert.equal(group.tagName, "ul");
    assert.equal(group.getAttribute("aria-label"), "Children of postgres");
    assert.equal(group.parentElement.children[0].dataset.resourceId, "postgres");
    assert.equal(renderer.paths().length, 5);
    assert.equal(renderer.paths().filter((path) => path.matches(".topology-edge-reference")).length, 3);
    assert.equal(renderer.paths().filter((path) => path.matches(".topology-edge-wait")).length, 1);
    const parentEdge = renderer.paths().find((path) => path.matches(".topology-edge-parent"));
    assert.equal(parentEdge.dataset.edgeId, "catalog-postgres");
    assert.equal(parentEdge.getAttribute("marker-end"), null, "a child link has no arrowhead");
    assert.ok(renderer.paths().filter((path) => path !== parentEdge)
        .every((path) => path.getAttribute("marker-end") === "url(#topology-arrow)"));
    assert.equal(renderer.node("topology-lines").getAttribute("aria-hidden"), "true");
    // The details pane is closed on load while the first resource keeps the single tab stop.
    assert.equal(renderer.node("plan-inspector").hidden, true);
    assert.equal(renderer.node("relationship-workspace").matches(".pane-open"), false);
    assert.equal(renderer.node("plan-inspector").children.length, 0);
    assert.equal(renderer.evaluate("selectedResourceId"), "web");
    assert.deepEqual(renderer.nodes().filter((node) => node.tabIndex === 0).map((node) => node.dataset.resourceId), ["web"]);
    assert.ok(renderer.nodes().every((node) => node.getAttribute("aria-expanded") === "false"));
    assert.ok(renderer.nodes().every((node) => !node.matches(".is-selected") && !node.matches(".is-connected")));
    renderer.select("web");
    assert.match(renderer.node("plan-inspector").textContent, /web/);
    assert.equal(renderer.node("plan-inspector").hidden, false);
    assert.equal(renderer.node("relationship-workspace").matches(".pane-open"), true);
    const web = renderer.nodes().find((node) => node.dataset.resourceId === "web");
    assert.equal(web.getAttribute("aria-expanded"), "true");
    assert.equal(web.matches(".is-selected"), true);
    assert.equal(renderer.node("relationship-workspace").contains(renderer.node("plan-overview")), true);
    assert.equal(renderer.node("relationship-workspace").contains(renderer.node("plan-inspector")), true);
    assert.equal(renderer.evaluate("JSON.stringify(snapshot)"), before);
    assert.equal(renderer.requests.length, 0);
});

test("selecting a resource highlights its exact connections and the inspector edits them", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    assert.ok(renderer.paths().every((path) => !path.matches(".is-highlighted")));
    renderer.select("worker");
    const nodes = renderer.nodes();
    assert.equal(nodes.find((node) => node.dataset.resourceId === "worker").getAttribute("aria-expanded"), "true");
    assert.equal(nodes.find((node) => node.dataset.resourceId === "worker").matches(".is-selected"), true);
    assert.equal(nodes.find((node) => node.dataset.resourceId === "api").getAttribute("aria-expanded"), "false");
    assert.equal(nodes.find((node) => node.dataset.resourceId === "db").matches(".is-connected"), true);
    assert.equal(nodes.find((node) => node.dataset.resourceId === "api").matches(".is-connected"), false);
    assert.equal(renderer.paths().find((path) => path.dataset.edgeId === "worker-db").matches(".is-highlighted"), true);
    assert.equal(renderer.paths().find((path) => path.dataset.edgeId === "api-db").matches(".is-muted"), true);
    assert.match(renderer.node("plan-inspector").textContent, /worker.*waits for db/);
    const chip = renderer.node("plan-inspector").querySelector(".connection-chip");
    assert.equal(chip.getAttribute("aria-label"), "Edit wait-for connection from worker to db");
    chip.listeners.get("click")();
    assert.equal(renderer.node("connection-dialog").open, true);
    assert.equal(renderer.node("connection-id").value, "worker-db");
    assert.equal(renderer.requests.length, 0);
});

test("keyboard selection follows nested resources, has one tab stop, and leaves browser shortcuts alone", async () => {
    const renderer = await createRenderer(graphReview(["api", "postgres", "catalog"], [
        { id: "api-catalog", from: "api", to: "catalog", kind: "reference" },
        { id: "catalog-postgres", from: "catalog", to: "postgres", kind: "parent" },
    ]), { renderPlan: true });
    const map = { postgres: { x: 0, y: 0 }, catalog: { x: 200, y: 0 }, api: { x: 100, y: 200 } };
    renderer.select("postgres");
    assert.equal(renderer.document.activeElement.dataset.resourceId, "postgres");
    renderer.place(map);
    renderer.press("ArrowRight");
    assert.equal(renderer.document.activeElement.dataset.resourceId, "catalog");
    assert.match(renderer.node("plan-inspector").textContent, /catalog/);
    renderer.place(map);
    renderer.press("ArrowLeft");
    assert.equal(renderer.document.activeElement.dataset.resourceId, "postgres");
    const order = renderer.nodes().map((node) => node.dataset.resourceId);
    renderer.press("Home");
    assert.equal(renderer.document.activeElement.dataset.resourceId, order[0]);
    renderer.press("End");
    assert.equal(renderer.document.activeElement.dataset.resourceId, order.at(-1));
    renderer.press("a");
    assert.equal(renderer.document.activeElement.dataset.resourceId, "api");
    assert.equal(renderer.nodes().filter((node) => node.tabIndex === 0).length, 1);
    const current = renderer.document.activeElement;
    renderer.press("Tab", current, { prevented: false });
    renderer.press("Tab", current, { prevented: false, shiftKey: true });
    for (const modifier of ["ctrlKey", "altKey", "metaKey", "shiftKey"]) {
        renderer.press("ArrowDown", current, { prevented: false, [modifier]: true });
    }
    assert.equal(renderer.document.activeElement, current);
    renderer.press("F2", current);
    assert.equal(renderer.document.activeElement.matches(".connection-chip"), true);
});

test("selection and focus survive renames, fall back after removal, and reset for a different AppHost", async () => {
    const initial = graphReview();
    const renderer = await createRenderer(initial, { renderPlan: true });
    renderer.select("db");
    const renamed = structuredClone(initial);
    renamed.revision++;
    renamed.proposal.resources.find((resource) => resource.id === "db").name = "storage";
    renamed.proposal.edges.forEach((edge) => { edge.to = "storage"; });
    renderer.pushSnapshot(renamed);
    assert.equal(renderer.document.activeElement.dataset.resourceId, "db");
    assert.match(renderer.node("plan-inspector").textContent, /storage/);
    const removed = structuredClone(renamed);
    removed.revision++;
    removed.proposal.resources = removed.proposal.resources.filter((resource) => resource.id !== "db");
    removed.proposal.edges = [];
    renderer.pushSnapshot(removed);
    assert.equal(renderer.document.activeElement.dataset.resourceId, "api");
    assert.equal(renderer.nodes().filter((node) => node.tabIndex === 0).length, 1);
    renderer.select("worker");
    renderer.pushSnapshot({ ...removed, appHostPath: targetB, revision: 1 });
    assert.equal(renderer.evaluate("selectedResourceId"), "api");
    assert.equal(renderer.requests.length, 0);
});

test("removing the final focused resource moves focus to Add resource", async () => {
    const initial = graphReview(["api"], []);
    const renderer = await createRenderer(initial, { renderPlan: true });
    renderer.select("api");
    renderer.pushSnapshot({
        ...initial,
        revision: 5,
        proposal: { ...initial.proposal, resources: [] },
    });
    assert.equal(renderer.document.activeElement, renderer.node("compact-add-resource"));
    assert.equal(renderer.node("topology-surface").hidden, true);
});

test("narrow-screen activation focuses the close button, which closes the details and returns to the node", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true, narrow: true });
    renderer.select("worker");
    const close = renderer.node("plan-inspector").querySelector(".inspector-close");
    assert.equal(close.getAttribute("aria-label"), "Close details");
    assert.equal(renderer.node("plan-inspector").querySelector(".inspector-back"), null);
    assert.equal(renderer.document.activeElement, close);
    close.listeners.get("click")();
    assert.equal(renderer.node("plan-inspector").hidden, true);
    assert.equal(renderer.node("relationship-workspace").matches(".pane-open"), false);
    assert.equal(renderer.document.activeElement.dataset.resourceId, "worker");
    assert.equal(renderer.document.activeElement.getAttribute("aria-expanded"), "false");
    renderer.place({ api: { x: 0, y: 0 }, worker: { x: 0, y: 200 }, db: { x: 200, y: 100 }, isolated: { x: 400, y: 400 } });
    renderer.press("ArrowUp");
    assert.equal(renderer.document.activeElement.dataset.resourceId, "api");
    assert.equal(renderer.node("plan-inspector").hidden, true, "arrow navigation does not open the details");
});

test("changing selection preserves invalid field drafts and blocks confirmation", async () => {
    const renderer = await createRenderer(graphReview(["api", "worker"], []), { renderPlan: true });
    renderer.select("api");
    const input = renderer.document.querySelectorAll("input")
        .find((candidate) => candidate.getAttribute("aria-label") === "Resource name for api");
    input.value = "invalid name";
    input.listeners.get("input")();
    assert.equal(renderer.node("confirm").disabled, true);
    const note = renderer.node("footer-note").textContent;
    renderer.select("worker");
    assert.equal(renderer.node("confirm").disabled, true);
    assert.equal(renderer.node("footer-note").textContent, note);
    renderer.select("api");
    assert.equal(renderer.document.querySelectorAll("input")
        .find((candidate) => candidate.getAttribute("aria-label") === "Resource name for api").value, "invalid name");
    assert.equal(renderer.evaluate("snapshot.proposal.resources[0].name"), "api");
    assert.equal(renderer.requests.length, 0);
});

test("selecting another node during a pending save keeps confirmation blocked without a second mutation", async () => {
    const initial = graphReview(["api", "worker"], []);
    const renderer = await createRenderer(initial, { renderPlan: true });
    renderer.select("api");
    const input = renderer.document.querySelectorAll("input")
        .find((candidate) => candidate.getAttribute("aria-label") === "Resource name for api");
    input.value = "renamed-api";
    input.listeners.get("input")();
    input.listeners.get("change")();
    assert.equal(renderer.requests.length, 1);
    renderer.select("worker");
    assert.equal(renderer.node("confirm").disabled, true);
    assert.equal(renderer.requests.length, 1);
    const next = structuredClone(initial);
    next.revision++;
    next.proposal.resources[0].name = "renamed-api";
    renderer.pushSnapshot(next);
    renderer.respond(renderer.requests[0], { ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(renderer.node("confirm").disabled, false);
    assert.match(renderer.nodes().find((node) => node.dataset.resourceId === "api").textContent, /renamed-api/);
});

test("confirmation preserves snapshot identity and leaves the topology and inspector read-only", async () => {
    const initial = graphReview();
    const renderer = await createRenderer(initial, { renderPlan: true });
    renderer.select("worker");
    const proposal = renderer.evaluate("JSON.stringify(snapshot.proposal)");
    renderer.node("confirm").listeners.get("click")();
    assert.deepEqual(renderer.requests[0].body, {
        expectedAppHostPath: targetA,
        expectedRevision: initial.revision,
        expectedProposalGeneration: initial.proposalGeneration,
        expectedProposalHash: initial.proposalHash,
    });
    assert.equal(renderer.requests[0].path, "/api/confirm");
    renderer.pushSnapshot({
        ...initial, revision: 5, confirmed: true, confirmationDelivered: true, confirmedGeneration: 1,
    });
    renderer.respond(renderer.requests[0], { confirmed: true, delivered: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(renderer.node("compact-add-resource").hidden, true);
    assert.equal(renderer.node("action-footer").hidden, true);
    assert.equal(renderer.node("plan-inspector").hidden, false);
    assert.equal(renderer.node("plan-inspector").querySelector(".connection-chip").tagName, "span");
    assert.equal(renderer.node("plan-inspector").querySelector(".resource-remove"), null);
    assert.ok(renderer.node("plan-inspector").querySelectorAll("input").every((input) => input.disabled));
    renderer.select("api");
    renderer.press("F2", renderer.document.activeElement, { prevented: false });
    assert.equal(renderer.node("connection-dialog").open, false);
    assert.equal(renderer.evaluate("JSON.stringify(snapshot.proposal)"), proposal);
    assert.equal(renderer.requests.length, 1);
});

test("a successful confirmation response makes the inspector read-only without waiting for a snapshot event", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    renderer.select("worker");
    const confirming = renderer.evaluate("confirmSnapshot()");
    renderer.respond(renderer.requests[0], { confirmed: true, delivered: true });
    await confirming;
    assert.equal(renderer.node("action-footer").hidden, true);
    assert.equal(renderer.node("plan-inspector").querySelector(".connection-chip").tagName, "span");
    assert.ok(renderer.node("plan-inspector").querySelectorAll("input").every((input) => input.disabled));
    assert.equal(renderer.node("plan-inspector").querySelector(".resource-remove"), null);
});

for (const status of [200, 403]) {
    test(`a ${status} confirmation response for a previous AppHost does not affect the new target`, async () => {
        const renderer = await createRenderer(graphReview(), { renderPlan: true });
        const confirming = renderer.evaluate("confirmSnapshot()");
        renderer.pushSnapshot({ ...graphReview(), appHostPath: targetB, revision: 5 });
        renderer.respond(renderer.requests[0], status === 200
            ? { confirmed: true, delivered: true }
            : { error: "Previous target was declined." }, status);
        await confirming;
        assert.equal(renderer.evaluate("snapshot.appHostPath"), targetB);
        assert.equal(renderer.evaluate("snapshot.confirmed"), false);
        assert.equal(renderer.node("confirm").disabled, false);
        assert.equal(renderer.node("action-footer").hidden, false);
        assert.doesNotMatch(renderer.node("footer-note").textContent, /Previous target/);
    });
}

test("failed confirmation remains retryable after selecting another node", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    renderer.node("confirm").listeners.get("click")();
    renderer.respond(renderer.requests[0], { error: "Host approval was declined." }, 403);
    await new Promise((resolve) => setImmediate(resolve));
    renderer.select("worker");
    assert.equal(renderer.node("footer-note").textContent, "Host approval was declined.");
    assert.equal(renderer.node("confirm").disabled, false);
    assert.equal(renderer.requests.length, 1);
});

test("an already-confirmed proposal remains explorable and can retry the same chat handoff", async () => {
    const initial = graphReview(["api", "db"], [
        { id: "api-db", from: "api", to: "db", kind: "reference" },
    ], { confirmed: true, confirmedGeneration: 1 });
    const renderer = await createRenderer(initial, { renderPlan: true });
    const before = renderer.evaluate("JSON.stringify(snapshot)");
    renderer.select("db");
    assert.equal(renderer.node("confirm").textContent, "Notify chat");
    assert.equal(renderer.node("confirm").disabled, false);
    assert.equal(renderer.evaluate("JSON.stringify(snapshot)"), before);
    renderer.node("confirm").listeners.get("click")();
    assert.equal(renderer.requests[0].path, "/api/confirm");
    assert.equal(renderer.requests[0].body.expectedProposalHash, initial.proposalHash);
    renderer.pushSnapshot({ ...initial, revision: 5, confirmationDelivered: true });
    renderer.respond(renderer.requests[0], { confirmed: true, delivered: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(renderer.node("confirm").disabled, true);
    assert.equal(renderer.node("action-footer").hidden, true);
});

test("exploring a delivered confirmation does not change it or send another request", async () => {
    const initial = graphReview(["api", "db"], [
        { id: "api-db", from: "api", to: "db", kind: "reference" },
    ], { confirmed: true, confirmationDelivered: true, confirmedGeneration: 1 });
    const renderer = await createRenderer(initial, { renderPlan: true });
    const before = renderer.evaluate("JSON.stringify(snapshot)");
    renderer.select("db");
    assert.equal(renderer.node("action-footer").hidden, true);
    assert.equal(renderer.node("plan-inspector").querySelector(".connection-chip").tagName, "span");
    assert.equal(renderer.evaluate("JSON.stringify(snapshot)"), before);
    assert.equal(renderer.requests.length, 0);
});

test("ambiguous and stale endpoints stay visible without attaching to the wrong resource", async () => {
    const edges = [
        { id: "valid", from: "api", to: "cache", fromId: "api", toId: "cache-a", kind: "reference" },
        { id: "ambiguous", from: "api", to: "cache", kind: "waitFor" },
        { id: "stale", from: "api", to: "cache", fromId: "api", toId: "gone", kind: "reference" },
    ];
    const initial = graphReview(["api", "cache-a", "cache-b"], edges);
    initial.proposal.resources.slice(1).forEach((resource) => { resource.name = "cache"; });
    const renderer = await createRenderer(initial, { renderPlan: true });
    assert.equal(renderer.paths().length, 1);
    assert.equal(renderer.paths()[0].dataset.toId, "cache-a");
    assert.equal(renderer.node("review-warning").hidden, false);
    assert.equal(renderer.node("review-warning").matches(".has-blockers"), false);
    assert.match(renderer.node("review-warning-summary").textContent, /aren't shown on the map/);
    assert.doesNotMatch(renderer.node("review-warning-summary").textContent, /\d/, "the bar stays generic");
    const rows = renderer.node("attention-omissions").querySelectorAll("li");
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => /^unplaced-/.test(row.id)));
    assert.match(rows[0].textContent, /waits for cache.*Ambiguous endpoint/);
    assert.match(rows[1].textContent, /references cache \(not found\).*Endpoint not found or excluded/);
    renderer.select("cache-b");
    assert.equal(renderer.node("plan-inspector").querySelectorAll(".connection-chip").length, 0);
    renderer.select("cache-a");
    assert.equal(renderer.node("plan-inspector").querySelectorAll(".connection-chip").length, 1);
    const edit = rows[0].querySelector("button");
    assert.equal(edit.id, rows[0].id.replace(/^unplaced-/, "review-edit-"));
    assert.equal(edit.getAttribute("aria-label"), "Edit connection: api → waits for cache");
    edit.listeners.get("click")();
    assert.equal(renderer.node("connection-dialog").open, true);
    assert.equal(renderer.node("connection-id").value, "ambiguous");
    assert.equal(renderer.node("connection-from").value, "");
    assert.equal(renderer.node("connection-to").value, "");
    assert.equal(renderer.node("save-connection").disabled, true);
    assert.match(renderer.node("connection-placement-help").textContent, /unique names/);
    assert.equal(renderer.node("delete-connection").hidden, false);
    assert.equal(renderer.requests.length, 0);

    const confirmed = structuredClone(initial);
    confirmed.confirmed = true;
    const readOnly = await createRenderer(confirmed, { renderPlan: true });
    assert.equal(readOnly.node("attention-omissions").querySelectorAll("li").length, 2);
    assert.equal(readOnly.node("attention-omissions").querySelector("button"), null);
});

test("ID-resolved connections use current resource names in the inspector and editor", async () => {
    const renderer = await createRenderer(graphReview(["api", "db"], [
        { id: "resolved", from: "old-api", to: "old-db", fromId: "api", toId: "db", kind: "reference" },
    ]), { renderPlan: true });
    renderer.select("api");
    const chip = renderer.node("plan-inspector").querySelector(".connection-chip");
    assert.equal(chip.getAttribute("aria-label"), "Edit reference connection from api to db");
    assert.match(chip.textContent, /references db/);
    chip.listeners.get("click")();
    assert.equal(renderer.node("connection-from").value, "api");
    assert.equal(renderer.node("connection-to").value, "db");
    assert.equal(renderer.requests.length, 0);
});

test("ambiguous ownership and parent cycles are listed rather than shown as invented nesting", async () => {
    const renderer = await createRenderer(graphReview(["a", "b", "c"], [
        { id: "a-b", from: "a", to: "b", kind: "parent" },
        { id: "a-c", from: "a", to: "c", kind: "parent" },
        { id: "b-c", from: "b", to: "c", kind: "parent" },
        { id: "c-b", from: "c", to: "b", kind: "parent" },
    ]), { renderPlan: true });
    assert.equal(renderer.nodes().length, 3);
    assert.equal(renderer.node("topology-nodes").querySelectorAll(".topology-children").length, 0);
    assert.equal(renderer.paths().length, 0);
    assert.equal(renderer.node("review-warning").matches(".has-blockers"), true);
    assert.equal(renderer.node("attention-omissions").hidden, true);
    const rows = renderer.node("attention-blockers").querySelectorAll("li");
    assert.equal(rows.length, 4);
    assert.ok(rows.every((row) => /^unplaced-/.test(row.id)));
    assert.match(rows[0].textContent, /a has more than one parent\. Remove this connection, or edit it/);
    assert.match(rows[2].textContent, /form a cycle/);
    assert.equal(rows[2].querySelector("button").getAttribute("aria-label"), "Edit connection: b → child of c");
    assert.ok(rows.every((row) => row.querySelectorAll("button")[1]?.textContent === "Remove"),
        "every placement blocker offers a direct Remove");

    rows[0].querySelector("button").listeners.get("click")();
    assert.equal(renderer.node("connection-dialog").open, true);
    assert.equal(renderer.node("connection-from").value, "a", "resolvable endpoints stay filled in");
    assert.equal(renderer.node("connection-to").value, "b");
    assert.equal(renderer.node("save-connection").disabled, false);
    assert.match(renderer.node("connection-placement-help").textContent,
        /a has more than one parent\. Remove this connection, or change the relationship/);
    renderer.node("connection-dialog").close();
    rows[2].querySelector("button").listeners.get("click")();
    assert.match(renderer.node("connection-placement-help").textContent, /part of a parent cycle/);
    renderer.node("connection-dialog").close();

    const remove = rows[1].querySelectorAll("button")[1];
    assert.equal(remove.id, rows[1].id.replace(/^unplaced-/, "review-remove-"));
    assert.equal(remove.getAttribute("aria-label"), "Remove connection: a → child of c");
    remove.listeners.get("click")();
    assert.equal(renderer.node("remove-dialog").open, true);
    assert.match(renderer.node("remove-dialog").textContent, /from a to c\?/);
    const removing = renderer.node("remove-form").listeners.get("submit")({ preventDefault() {} });
    assert.equal(renderer.requests[0].path, "/api/proposal/edge/delete");
    assert.equal(renderer.requests[0].body.id, "a-c");
    renderer.respond(renderer.requests[0], { ok: true });
    await removing;
    assert.equal(renderer.node("remove-dialog").open, false);
});

test("missing and excluded endpoints remain visible and require explicit repair", async () => {
    const initial = graphReview(["api", "queue"], [
        { id: "missing", from: "api", to: "gone", kind: "reference" },
        { id: "excluded", from: "api", to: "excluded", kind: "waitFor" },
    ]);
    initial.proposal.resources.push({ id: "excluded", name: "excluded", type: "Container", include: false });
    const renderer = await createRenderer(initial, { renderPlan: true });
    assert.equal(renderer.nodes().length, 2);
    assert.equal(renderer.paths().length, 0);
    const rows = renderer.node("attention-omissions").querySelectorAll("li");
    assert.equal(rows.length, 2, "both unplaced connections");
    assert.match(rows[0].id, /^unplaced-/);
    assert.match(rows[1].id, /^unplaced-/);
    assert.match(rows[1].textContent, /excluded/);
    const outside = renderer.node("not-proposed-services");
    assert.equal(outside.parentElement, renderer.node("review-warning-panel"));
    assert.match(outside.textContent, /excluded.*Excluded resource/);
    rows[0].querySelector("button").listeners.get("click")();
    assert.equal(renderer.node("connection-dialog").open, true);
    assert.equal(renderer.node("connection-from").value, "");
    assert.equal(renderer.node("connection-to").value, "");
    const submit = () => renderer.node("connection-form").listeners.get("submit")({
        preventDefault() {}, submitter: renderer.node("save-connection"),
    });
    await submit();
    assert.match(renderer.node("connection-validation").textContent, /Choose both/);
    assert.equal(renderer.requests.length, 0);
    renderer.node("connection-from").value = "api";
    renderer.node("connection-from").listeners.get("change")();
    assert.equal(renderer.node("connection-to").value, "");
    renderer.node("connection-to").value = "queue";
    const saving = submit();
    assert.equal(renderer.requests[0].path, "/api/proposal/edge");
    assert.equal(renderer.requests[0].body.id, "missing");
    assert.equal(renderer.requests[0].body.from, "api");
    assert.equal(renderer.requests[0].body.to, "queue");
    renderer.respond(renderer.requests[0], { ok: true });
    await saving;
    assert.equal(renderer.node("connection-dialog").open, false);

    const confirmed = await createRenderer({ ...initial, confirmed: true }, { renderPlan: true });
    const confirmedRows = confirmed.node("attention-omissions").querySelectorAll("li");
    assert.equal(confirmedRows.length, 2);
    assert.ok(confirmedRows.every((row) => row.querySelector("button") === null), "no Edit once confirmed");
    assert.match(confirmed.node("attention-omissions").textContent, /not included in the confirmed proposal/);
});

test("confirmation counts exclude stale endpoint IDs even when their old names still exist", async () => {
    const renderer = await createRenderer(graphReview(["api", "cache"], [
        { id: "stale", from: "api", to: "cache", fromId: "api", toId: "gone", kind: "reference" },
    ]), { renderPlan: true });
    assert.match(renderer.node("status-line").textContent, /0 connections/);
    assert.match(renderer.evaluate("confirmationSummaryText()"), /0 connections/);
    assert.match(renderer.node("attention-omissions").textContent, /omitted on confirmation unless repaired/);
});

test("an unplaced connection can be removed even when too few resources are included to repair it", async () => {
    const renderer = await createRenderer(graphReview(["api"], [
        { id: "missing", from: "api", to: "gone", kind: "reference" },
    ]), { renderPlan: true });
    renderer.node("attention-omissions").querySelector("button").listeners.get("click")();
    assert.equal(renderer.node("connection-dialog").open, true);
    assert.equal(renderer.node("save-connection").disabled, true);
    renderer.node("delete-connection").listeners.get("click")();
    assert.equal(renderer.node("remove-dialog").open, true);
    const removing = renderer.node("remove-form").listeners.get("submit")({ preventDefault() {} });
    assert.equal(renderer.requests[0].path, "/api/proposal/edge/delete");
    assert.equal(renderer.requests[0].body.id, "missing");
    renderer.respond(renderer.requests[0], { ok: true });
    await removing;
    assert.equal(renderer.node("connection-dialog").open, false);
    assert.equal(renderer.node("remove-dialog").open, false);
});

test("empty, disconnected, and excluded resources do not invent nodes or connections", async () => {
    const empty = await createRenderer(graphReview([], [], {
        validation: { issues: ["Include at least one resource."], resourceIssues: {} },
    }), { renderPlan: true });
    assert.equal(empty.nodes().length, 0);
    assert.match(empty.node("topology-state").textContent, /No resources/);
    assert.equal(empty.node("topology-surface").hidden, true);
    assert.equal(empty.node("confirm").disabled, true);
    assert.equal(empty.node("compact-add-resource").hidden, false);

    const initial = graphReview(["api"], [{ id: "unknown", from: "api", to: "missing", kind: "reference" }]);
    initial.proposal.resources.push({ id: "missing", name: "missing", type: "Container", include: false });
    const disconnected = await createRenderer(initial, { renderPlan: true });
    assert.equal(disconnected.nodes().length, 1);
    assert.match(disconnected.nodes()[0].textContent, /Unplaced connection/);
    assert.match(disconnected.node("attention-omissions").textContent, /not found or excluded/);
    assert.equal(disconnected.paths().length, 0);
    assert.equal(disconnected.requests.length, 0);
});

test("the details pane stays closed through navigation and snapshots until activation or F2, and closes from the node or close button", async () => {
    const initial = graphReview();
    const renderer = await createRenderer(initial, { renderPlan: true });
    const inspector = renderer.node("plan-inspector");
    const workspace = renderer.node("relationship-workspace");
    const nodeFor = (id) => renderer.nodes().find((node) => node.dataset.resourceId === id);
    assert.equal(renderer.node("toggle-inspector"), null);
    assert.equal(inspector.hidden, true);
    assert.equal(workspace.matches(".pane-open"), false);
    nodeFor("api").focus();
    renderer.press("Escape", renderer.document.activeElement, { prevented: false });
    renderer.place({ api: { x: 0, y: 0 }, worker: { x: 0, y: 150 }, db: { x: 200, y: 300 }, isolated: { x: 400, y: 0 } });
    renderer.press("ArrowDown");
    assert.equal(renderer.document.activeElement.dataset.resourceId, "worker");
    renderer.pushSnapshot({ ...initial, revision: 5 });
    assert.equal(inspector.hidden, true);
    assert.equal(nodeFor("worker").getAttribute("aria-expanded"), "false");
    assert.equal(nodeFor("worker").matches(".is-selected"), false);

    renderer.press("F2");
    assert.equal(inspector.hidden, false);
    assert.equal(workspace.matches(".pane-open"), true);
    assert.equal(nodeFor("worker").getAttribute("aria-expanded"), "true");
    assert.equal(renderer.document.activeElement.matches(".connection-chip"), true);
    inspector.querySelector(".inspector-close").listeners.get("click")();
    assert.equal(inspector.hidden, true);
    assert.equal(workspace.matches(".pane-open"), false);
    assert.equal(renderer.document.activeElement, nodeFor("worker"));

    renderer.select("api");
    assert.equal(inspector.hidden, false);
    assert.match(inspector.textContent, /api/);
    renderer.pushSnapshot({ ...initial, revision: 6 });
    assert.equal(inspector.hidden, false, "an open pane survives same-target snapshots");
    renderer.select("api");
    assert.equal(inspector.hidden, true, "clicking the selected node closes the pane");
    assert.equal(nodeFor("api").getAttribute("aria-expanded"), "false");
    assert.equal(renderer.document.activeElement, nodeFor("api"));

    renderer.select("api");
    nodeFor("api").focus();
    renderer.press("Escape");
    assert.equal(inspector.hidden, true, "Escape on the map node closes the pane");
    assert.equal(renderer.document.activeElement, nodeFor("api"));

    renderer.select("db");
    renderer.pushSnapshot({ ...initial, appHostPath: targetB, revision: 1 });
    assert.equal(inspector.hidden, true, "a different AppHost starts with the pane closed");
    assert.equal(workspace.matches(".pane-open"), false);
    assert.equal(renderer.requests.length, 0);
});

test("pan buttons scroll the named map viewport without changing selection", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    renderer.select("worker");
    const viewport = renderer.node("topology-scroll");
    viewport.clientWidth = 400;
    const pans = [];
    viewport.scrollBy = (options) => pans.push(options.left);
    renderer.node("pan-map-right").listeners.get("click")();
    renderer.node("pan-map-left").listeners.get("click")();
    assert.deepEqual(pans, [300, -300]);
    assert.equal(renderer.evaluate("selectedResourceId"), "worker");
    assert.equal(renderer.nodes().find((node) => node.dataset.resourceId === "worker").getAttribute("aria-expanded"), "true");
    assert.equal(renderer.node("plan-inspector").hidden, false);
    assert.equal(renderer.requests.length, 0);
});

test("pan controls appear only while the map overflows its viewport", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    const viewport = renderer.node("topology-scroll");
    for (const [scrollWidth, hidden] of [[1000, false], [400, true]]) {
        Object.assign(viewport, { scrollWidth, clientWidth: 400 });
        renderer.evaluate("fitTopologyView()");
        assert.equal(renderer.node("topology-pan").hidden, hidden);
    }
});

test("arrow keys move to the closest resource in that direction, preferring ones in line", async () => {
    const renderer = await createRenderer(graphReview(["center", "north", "south", "east", "west", "corner"], []),
        { renderPlan: true });
    // corner is nearer to center than east or north, but sits off both axes.
    const map = {
        center: { x: 200, y: 200 }, north: { x: 200, y: 0 }, south: { x: 200, y: 400 },
        east: { x: 400, y: 200 }, west: { x: 0, y: 200 }, corner: { x: 350, y: 60 },
    };
    const step = (from, key) => {
        renderer.select(from);
        renderer.place(map);
        renderer.press(key);
        return renderer.document.activeElement.dataset.resourceId;
    };
    assert.equal(step("center", "ArrowRight"), "east");
    assert.equal(step("center", "ArrowUp"), "north");
    assert.equal(step("center", "ArrowDown"), "south");
    assert.equal(step("center", "ArrowLeft"), "west");
    assert.equal(step("east", "ArrowUp"), "corner");
    assert.equal(step("north", "ArrowRight"), "corner");
    assert.equal(renderer.node("plan-inspector").hidden, false, "the open pane follows the moved selection");
    assert.match(renderer.node("plan-inspector").textContent, /corner/);
});

test("the review warning separates authoritative blockers from linked omissions and unplaced connections and expands on demand", async () => {
    const initial = graphReview(["api", "db"], [
        { id: "missing", from: "api", to: "gone", kind: "reference" },
    ], {
        validation: {
            issues: ['Resource "api": Choose a resource type.', "Connection references a missing resource."],
            resourceIssues: { api: ["Choose a resource type."] },
        },
        notProposed: [{ id: "legacy", name: "legacy-admin", treatment: "deferred", reason: "IIS launch is unresolved." }],
        externalDependencies: [{
            id: "external", name: "Remote API", type: "API", treatment: "mapped",
            resourceMappings: [{ id: "external-mapping", name: "remote", type: "External service", include: false }],
        }],
    });
    initial.proposal.resources.push({ id: "excluded", name: "docs", include: false, type: "Container" });
    const renderer = await createRenderer(initial, { renderPlan: true, deferAnimationFrames: true });
    const warning = renderer.node("review-warning");
    const toggle = renderer.node("review-warning-toggle");
    const panel = renderer.node("review-warning-panel");
    assert.equal(renderer.node("review-attention"), null);
    assert.equal(warning.hidden, false);
    assert.equal(warning.matches(".has-blockers"), true);
    const summary = renderer.node("review-warning-summary").textContent;
    assert.match(summary, /need attention before you can confirm/);
    assert.doesNotMatch(summary, /\d/, "the bar stays generic");
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    toggle.listeners.get("click")();
    assert.equal(panel.hidden, false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    toggle.listeners.get("click")();
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    toggle.listeners.get("click")();
    assert.equal(panel.hidden, false);
    assert.equal(renderer.node("attention-link"), null);

    assert.match(renderer.node("attention-blockers").textContent,
        /Needs attention before you confirm.*api.*Choose a resource type.*missing resource/);
    assert.doesNotMatch(renderer.node("attention-blockers").textContent, /\(\d+\)/);
    const omissions = renderer.node("attention-omissions");
    assert.match(omissions.textContent, /Connections not on the map.*reference missing resources and block confirmation/);
    assert.doesNotMatch(omissions.textContent, /don't block confirmation/);
    assert.match(omissions.textContent, /api → references gone \(not found\).*repair or remove this connection before confirming/);
    const outside = renderer.node("not-proposed-services");
    assert.equal(outside.parentElement, panel, "outside-graph items live in the same warning panel");
    assert.match(outside.textContent, /legacy-admin.*IIS launch is unresolved.*Deferred/);
    assert.match(outside.textContent, /docs.*Excluded resource/);
    assert.match(outside.textContent, /Remote API.*Excluded mappings/);
    const [unplacedRow, ...rest] = omissions.querySelectorAll("li");
    assert.match(unplacedRow.id, /^unplaced-/);
    assert.equal(rest.length, 0);
    const edit = unplacedRow.querySelector("button");
    assert.equal(edit.textContent, "Edit");
    assert.equal(edit.id, unplacedRow.id.replace(/^unplaced-/, "review-edit-"));
    edit.listeners.get("click")();
    renderer.flushAnimationFrames();
    assert.equal(renderer.node("connection-dialog").open, true);
    assert.equal(renderer.node("connection-id").value, "missing");
    renderer.node("connection-dialog").close();
    renderer.node("attention-blockers").querySelector("button").listeners.get("click")();
    renderer.flushAnimationFrames();
    assert.equal(renderer.node("plan-inspector").hidden, false);
    assert.match(renderer.node("plan-inspector").textContent, /api/);
    assert.equal(renderer.node("plan-inspector").contains(renderer.document.activeElement), true);
    assert.equal(renderer.document.activeElement.tagName, "input");
    assert.equal(renderer.node("confirm").disabled, true);

    renderer.pushSnapshot({ ...initial, revision: 5, validation: { issues: [], resourceIssues: {} } });
    assert.equal(renderer.node("attention-blockers").hidden, true);
    assert.equal(warning.matches(".has-blockers"), false);
    assert.equal(renderer.node("confirm").disabled, false);
    renderer.pushSnapshot({ ...initial, revision: 6, confirmed: true, confirmationDelivered: true });
    assert.equal(warning.hidden, false, "confirmed omissions remain listed");
    assert.match(renderer.node("attention-omissions").textContent, /Connections not in the confirmed proposal/);
    assert.match(renderer.node("review-warning-summary").textContent, /confirmed proposal/);
    assert.equal(renderer.node("attention-blockers").hidden, true);
    renderer.pushSnapshot(graphReview(["api", "db"], [], { revision: 7 }));
    assert.equal(warning.hidden, true, "the warning hides when nothing needs review");
});

test("omissions subheading distinguishes non-blocking excluded edges from blocking missing edges", async () => {
    const excludedOnly = graphReview(["api", "docs"], [
        { id: "to-excluded", from: "api", to: "docs", kind: "reference" },
    ]);
    excludedOnly.proposal.resources[1].include = false;
    const renderer = await createRenderer(excludedOnly, { renderPlan: true });
    assert.match(
        renderer.node("attention-omissions").textContent,
        /Connections not on the map.*don't block confirmation/,
    );
    assert.match(
        renderer.node("attention-omissions").textContent,
        /Endpoint not found or excluded; omitted on confirmation unless repaired/,
    );

    const mixed = graphReview(["api", "docs"], [
        { id: "to-excluded", from: "api", to: "docs", kind: "reference" },
        { id: "to-missing", from: "api", to: "gone", kind: "reference" },
    ], { revision: 5 });
    mixed.proposal.resources[1].include = false;
    renderer.pushSnapshot(mixed);
    assert.match(
        renderer.node("attention-omissions").textContent,
        /Connections to missing or duplicate-named resources block confirmation above\. Others won't be in the confirmed graph unless repaired\./,
    );
    assert.doesNotMatch(renderer.node("attention-omissions").textContent, /don't block confirmation/);
    const rows = renderer.node("attention-omissions").querySelectorAll("li");
    assert.match(rows[0].textContent, /omitted on confirmation unless repaired/);
    assert.match(rows[1].textContent, /repair or remove this connection before confirming/);
});

test("duplicate connection defaults are disabled, rechecked on changes and submit, and exclude the edited edge", async () => {
    const renderer = await createRenderer(graphReview(["web", "api", "cache"], [
        { id: "existing", from: "web", to: "api", kind: "reference" },
    ]), { renderPlan: true });
    renderer.evaluate('openConnectionDialog("", "web")');
    assert.equal(renderer.node("connection-to").value, "api");
    assert.equal(renderer.node("save-connection").disabled, true);
    assert.match(renderer.node("connection-validation").textContent, /already exists/);
    const submit = () => renderer.node("connection-form").listeners.get("submit")({
        preventDefault() {}, submitter: renderer.node("save-connection"),
    });
    await submit();
    assert.equal(renderer.requests.length, 0);
    renderer.node("connection-kind").value = "waitFor";
    renderer.node("connection-kind").listeners.get("change")();
    assert.equal(renderer.node("save-connection").disabled, false);
    renderer.node("connection-kind").value = "reference";
    renderer.node("connection-to").value = "cache";
    renderer.node("connection-to").listeners.get("change")();
    assert.equal(renderer.node("save-connection").disabled, false);
    renderer.node("connection-to").value = "API";
    await submit();
    assert.equal(renderer.requests.length, 0);
    assert.equal(renderer.node("save-connection").disabled, true);
    renderer.evaluate('openConnectionDialog("existing")');
    assert.equal(renderer.node("save-connection").disabled, false);
    assert.equal(renderer.node("connection-validation").hidden, true);
});

test("duplicate connection validation resolves endpoints by ID instead of colliding on duplicate or stale names", async () => {
    const duplicateNames = graphReview(["api", "cache-a", "cache-b"], [
        { id: "id-bound", from: "api", to: "cache", fromId: "api", toId: "cache-a", kind: "reference" },
    ]);
    duplicateNames.proposal.resources.slice(1).forEach((resource) => { resource.name = "cache"; });
    const withDuplicateNames = await createRenderer(duplicateNames, { renderPlan: true });
    withDuplicateNames.evaluate('openConnectionDialog("", "api")');
    assert.equal(withDuplicateNames.node("connection-to").value, "cache");
    assert.equal(withDuplicateNames.node("save-connection").disabled, true);
    assert.equal(withDuplicateNames.node("connection-validation").hidden, false);
    assert.match(
        withDuplicateNames.node("connection-validation").textContent,
        /More than one resource is named "cache".*unique name/,
    );
    assert.doesNotMatch(withDuplicateNames.node("connection-validation").textContent, /already exists/);

    const withStaleId = await createRenderer(graphReview(["api", "cache"], [
        { id: "stale", from: "api", to: "cache", fromId: "api", toId: "gone", kind: "reference" },
    ]), { renderPlan: true });
    withStaleId.evaluate('openConnectionDialog("", "api")');
    assert.equal(withStaleId.node("connection-to").value, "cache");
    assert.equal(withStaleId.node("save-connection").disabled, false);
    assert.equal(withStaleId.node("connection-validation").hidden, true);

    const withRenamedId = await createRenderer(graphReview(["api", "db"], [
        { id: "renamed", from: "old-api", to: "old-db", fromId: "api", toId: "db", kind: "reference" },
    ]), { renderPlan: true });
    withRenamedId.evaluate('openConnectionDialog("", "api")');
    assert.equal(withRenamedId.node("connection-to").value, "db");
    assert.equal(withRenamedId.node("save-connection").disabled, true);
    assert.match(withRenamedId.node("connection-validation").textContent, /already exists/);
});

test("legacy edges without endpoint IDs resolve unique names and keep ambiguous names unplaced", async () => {
    const initial = graphReview(["api", "db", "cache-a", "cache-b"], [
        { id: "legacy-unique", from: "api", to: "db", fromId: "", toId: "", kind: "reference" },
        { id: "legacy-undefined", from: "db", to: "api", fromId: undefined, toId: undefined, kind: "waitFor" },
        { id: "legacy-ambiguous", from: "api", to: "cache", fromId: "", toId: "", kind: "reference" },
    ]);
    initial.proposal.resources.slice(2).forEach((resource) => { resource.name = "cache"; });
    const renderer = await createRenderer(initial, { renderPlan: true });
    const placedIds = renderer.paths().map((path) => [path.dataset.edgeId, path.dataset.fromId, path.dataset.toId]);
    assert.deepEqual(placedIds, [
        ["legacy-unique", "api", "db"],
        ["legacy-undefined", "db", "api"],
    ]);
    renderer.select("api");
    const chips = renderer.node("plan-inspector").querySelectorAll(".connection-chip");
    assert.equal(chips.length, 2);
    chips[0].listeners.get("click")();
    assert.equal(renderer.node("connection-from").value, "api");
    assert.equal(renderer.node("connection-to").value, "db");
    const omissions = renderer.node("attention-omissions").querySelectorAll("li");
    assert.equal(omissions.length, 1);
    assert.match(omissions[0].textContent, /references cache.*Ambiguous endpoint/);
    renderer.select("cache-a");
    assert.equal(renderer.node("plan-inspector").querySelectorAll(".connection-chip").length, 0);
    renderer.select("cache-b");
    assert.equal(renderer.node("plan-inspector").querySelectorAll(".connection-chip").length, 0);
});

test("connection paths run between disc edges, straight by default and curved when bent", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    const path = (from, to, bend = 0) => renderer.evaluate(
        `topologyConnectionPath(${JSON.stringify(from)}, ${JSON.stringify(to)}, ${bend})`);
    // Discs have a 28px radius; the start clears it by 2px and the arrowhead end by 3px.
    assert.equal(path({ x: 0, y: 0 }, { x: 100, y: 0 }), "M 30 0 L 69 0");
    assert.equal(path({ x: 100, y: 0 }, { x: 0, y: 0 }), "M 70 0 L 31 0");
    assert.equal(path({ x: 0, y: 0 }, { x: 60, y: 80 }), "M 18 24 L 41.4 55.2");
    // A positive bend curves to the left of travel, a negative one to the right.
    assert.match(path({ x: 0, y: 0 }, { x: 100, y: 0 }, 11), /^M \S+ \S+ Q 50 -22, /);
    assert.match(path({ x: 0, y: 0 }, { x: 100, y: 0 }, -11), /^M \S+ \S+ Q 50 22, /);
    const loop = renderer.evaluate("(() => { const node = { x: 100, y: 100 }; return topologyConnectionPath(node, node); })()");
    assert.match(loop, /^M [\d.]+ [\d.]+ C /, "a self-reference loops back to its own disc");
});

test("connection paths clear endpoint name and type subtitle boxes on steep links", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    const path = (from, to, bend = 0) => renderer.evaluate(
        `topologyConnectionPath(${JSON.stringify(from)}, ${JSON.stringify(to)}, ${bend})`);
    const labelBoxes = [
        { left: -24, top: 36, right: 24, bottom: 52 },
        { left: -36, top: 52, right: 36, bottom: 68 },
    ];

    const downward = path({ x: 0, y: 0, labelBoxes }, { x: 0, y: 170 });
    const [, startX, startY, endX, endY] = downward.match(/^M (\S+) (\S+) L (\S+) (\S+)$/).map(Number);
    assert.equal(startX, 0);
    assert.ok(startY >= 74, `downward path must start below subtitle, got y=${startY}`);
    assert.equal(endX, 0);
    assert.equal(endY, 139);

    const diagonal = path({ x: 0, y: 0, labelBoxes }, { x: 140, y: 80 });
    assert.equal(diagonal, path({ x: 0, y: 0 }, { x: 140, y: 80 }), "diagonals clearing labels stay on the disc");

    const upwardIntoSubtitle = path({ x: 30, y: 180 }, { x: 0, y: 0, labelBoxes });
    const [, , , targetX, targetY] = upwardIntoSubtitle.match(/^M (\S+) (\S+) L (\S+) (\S+)$/).map(Number);
    assert.ok(targetY >= 75 || Math.abs(targetX) >= 44, `upward path must clear target subtitle, got (${targetX}, ${targetY})`);

    const curvedDownward = path({ x: 0, y: 0, labelBoxes }, { x: 0, y: 170 }, 16);
    const [, curvedStartX, curvedStartY] = curvedDownward.match(/^M (\S+) (\S+) Q /).map(Number);
    const insideFromSubtitle = Math.abs(curvedStartX) < 36 && curvedStartY >= 36 && curvedStartY <= 68;
    assert.equal(insideFromSubtitle, false, `curved downward start (${curvedStartX}, ${curvedStartY}) must clear subtitle`);
});

test("links between the same two resources curve apart while single links stay straight", async () => {
    const renderer = await createRenderer(graphReview(["a", "b", "c"], [
        { id: "a-b", from: "a", to: "b", kind: "reference" },
        { id: "b-a", from: "b", to: "a", kind: "waitFor" },
        { id: "a-c", from: "a", to: "c", kind: "reference" },
    ]), { renderPlan: true });
    const d = (id) => renderer.paths().find((path) => path.dataset.edgeId === id).getAttribute("d");
    assert.match(d("a-c"), / L /);
    const control = (id) => d(id).match(/ Q (\S+) (\S+),/).slice(1).map(Number);
    const [a, b] = ["a", "b"].map((id) => renderer.evaluate(`JSON.stringify(topology.nodes.get("${id}"))`))
        .map((json) => JSON.parse(json));
    const [forward, backward] = [control("a-b"), control("b-a")];
    // Mirror images around the midpoint, so the two arrows never overlap.
    assert.ok(Math.abs(forward[0] + backward[0] - (a.x + b.x)) < 0.2);
    assert.ok(Math.abs(forward[1] + backward[1] - (a.y + b.y)) < 0.2);
    assert.ok(Math.hypot(forward[0] - backward[0], forward[1] - backward[1]) > 40);

    renderer.select("c");
    assert.equal(renderer.paths().at(-1).dataset.edgeId, "a-c", "the selection's links paint on top");
    assert.equal(renderer.paths().at(-1).matches(".is-highlighted"), true);
});

test("arrow keys with nothing in that direction keep focus and still prevent scrolling", async () => {
    const renderer = await createRenderer(graphReview(["api", "catalog"], [
        { id: "api-catalog", from: "api", to: "catalog", kind: "reference" },
    ]), { renderPlan: true });
    const map = { api: { x: 0, y: 0 }, catalog: { x: 200, y: 0 } };
    renderer.select("api");
    for (const key of ["ArrowLeft", "ArrowUp", "ArrowDown"]) {
        renderer.place(map);
        renderer.press(key, renderer.document.activeElement, { prevented: true });
        assert.equal(renderer.document.activeElement.dataset.resourceId, "api");
    }
    assert.equal(renderer.evaluate("selectedResourceId"), "api");
    renderer.place(map);
    renderer.press("ArrowRight", renderer.document.activeElement, { prevented: true });
    assert.equal(renderer.document.activeElement.dataset.resourceId, "catalog");
    renderer.place(map);
    renderer.press("ArrowRight", renderer.document.activeElement, { prevented: true });
    assert.equal(renderer.document.activeElement.dataset.resourceId, "catalog");
});

test("pan buttons disable at scroll edges and update on scroll, resize, and redraw", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    renderer.node("reset-map-zoom").listeners.get("click")();
    const viewport = renderer.node("topology-scroll");
    const left = renderer.node("pan-map-left");
    const right = renderer.node("pan-map-right");

    const topologyObserver = renderer.resizeObservers.find((observer) => observer.observed.has(viewport));
    assert.ok(topologyObserver, "ResizeObserver must observe topology-scroll");

    Object.assign(viewport, { scrollWidth: 1000, clientWidth: 400, scrollLeft: 0 });
    renderer.evaluate("fitTopologyView()");
    assert.equal(renderer.node("topology-pan").hidden, false);
    assert.equal(left.disabled, true);
    assert.equal(right.disabled, false);

    viewport.scrollLeft = 300;
    viewport.listeners.get("scroll")();
    assert.equal(left.disabled, false);
    assert.equal(right.disabled, false);

    viewport.scrollLeft = 600;
    viewport.listeners.get("scroll")();
    assert.equal(left.disabled, false);
    assert.equal(right.disabled, true);

    // ResizeObserver update hides pan controls when overflow disappears.
    Object.assign(viewport, { scrollWidth: 1000, clientWidth: 1000, scrollLeft: 0 });
    topologyObserver.trigger();
    assert.equal(renderer.node("topology-pan").hidden, true);
    assert.equal(left.disabled, true);
    assert.equal(right.disabled, true);

    // Window resize restores pan controls and boundary state when overflow returns.
    Object.assign(viewport, { scrollWidth: 1000, clientWidth: 400, scrollLeft: 600 });
    renderer.windowListeners.get("resize")();
    assert.equal(renderer.node("topology-pan").hidden, false);
    assert.equal(left.disabled, false);
    assert.equal(right.disabled, true);
});

test("the map fits both dimensions by default and supports manual zoom and refitting", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true });
    const surface = renderer.node("topology-surface");
    const viewport = renderer.node("topology-scroll");
    Object.assign(viewport, { clientWidth: 402, clientHeight: 740, scrollLeft: 200, scrollTop: 50 });
    // A tall layout; the surface zooms around its intrinsic size.
    renderer.evaluate("topology.bounds = { width: 1000, height: 2000 }; fitTopologyView()");
    // The fit uses the map viewport's box (740px tall here), less the surface's 2px border allowance.
    assert.equal(Number(surface.style.zoom), 738 / 2000, "height constrains a tall graph");
    assert.equal(viewport.scrollLeft, 0);
    assert.equal(viewport.scrollTop, 0);
    assert.equal(renderer.node("fit-map").getAttribute("aria-pressed"), "true");

    viewport.clientWidth = 202;
    renderer.windowListeners.get("resize")();
    assert.ok(Math.abs(Number(surface.style.zoom) - 0.2) < 1e-10, "fit follows the available width");
    renderer.node("zoom-map-in").listeners.get("click")();
    assert.ok(Math.abs(Number(surface.style.zoom) - 0.3) < 1e-10);
    assert.equal(renderer.node("fit-map").getAttribute("aria-pressed"), "false");
    viewport.clientWidth = 902;
    renderer.windowListeners.get("resize")();
    assert.ok(Math.abs(Number(surface.style.zoom) - 0.3) < 1e-10, "manual zoom survives resizing");

    renderer.node("reset-map-zoom").listeners.get("click")();
    assert.equal(surface.style.zoom, "1");
    assert.equal(renderer.node("map-zoom").textContent, "100%");
    renderer.node("fit-map").listeners.get("click")();
    assert.ok(Math.abs(Number(surface.style.zoom) - 738 / 2000) < 1e-10);
    for (let index = 0; index < 30; index++) renderer.node("zoom-map-in").listeners.get("click")();
    assert.equal(Number(surface.style.zoom), 2);
    assert.equal(renderer.node("zoom-map-in").disabled, true);
    for (let index = 0; index < 30; index++) renderer.node("zoom-map-out").listeners.get("click")();
    assert.equal(Number(surface.style.zoom), 0.1);
    assert.equal(renderer.node("zoom-map-out").disabled, true);
});

test("narrow screens start the map at a readable 100% instead of fitting it", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true, narrow: true });
    const surface = renderer.node("topology-surface");
    Object.assign(renderer.node("topology-scroll"), { clientWidth: 360, clientHeight: 500 });
    renderer.evaluate("topology.bounds = { width: 1000, height: 300 }; fitTopologyView()");
    assert.equal(surface.style.zoom, "1");
    assert.equal(renderer.node("fit-map").getAttribute("aria-pressed"), "false");
});

test("a map wider than the screen opens on its middle and zooms around the viewport center", async () => {
    const renderer = await createRenderer(graphReview(), { renderPlan: true, narrow: true });
    const surface = renderer.node("topology-surface");
    const viewport = renderer.node("topology-scroll");
    Object.assign(viewport, { clientWidth: 360, clientHeight: 500, scrollLeft: 0, scrollTop: 0 });
    Object.defineProperty(viewport, "scrollWidth", { get: () => 1000 * (Number(surface.style.zoom) || 1) });
    Object.defineProperty(viewport, "scrollHeight", { get: () => 600 * (Number(surface.style.zoom) || 1) });
    renderer.evaluate("topology.bounds = { width: 1000, height: 600 }; fitTopologyView()");
    assert.equal(viewport.scrollLeft, 320);
    assert.equal(viewport.scrollTop, 50);

    // Later redraws leave the reader's position alone.
    viewport.scrollLeft = 100;
    renderer.evaluate("fitTopologyView()");
    assert.equal(viewport.scrollLeft, 100);

    // The point under the viewport's middle (x 280 of 1000) stays there at 110%.
    renderer.node("zoom-map-in").listeners.get("click")();
    assert.ok(Math.abs(Number(surface.style.zoom) - 1.1) < 1e-10);
    assert.ok(Math.abs(viewport.scrollLeft - (0.28 * 1100 - 180)) < 1e-9);
});

test("Escape from an inspector connection action returns focus to the selected map node", async () => {
    const renderer = await createRenderer(graphReview(["api", "db", "alone"], [
        { id: "api-db", from: "api", to: "db", kind: "reference" },
    ]), { renderPlan: true });
    const inspector = renderer.node("plan-inspector");
    const pressInspector = (key, target, expected = true, modifiers = {}) => {
        let prevented = false;
        inspector.listeners.get("keydown")({
            key, target, ...modifiers, preventDefault() { prevented = true; },
        });
        assert.equal(prevented, expected);
    };

    renderer.select("api");
    renderer.press("F2");
    const chip = () => inspector.querySelector("button.connection-chip");
    assert.equal(renderer.document.activeElement, chip());
    pressInspector("Escape", chip(), true);
    assert.equal(inspector.hidden, true);
    assert.equal(renderer.document.activeElement.dataset.resourceId, "api");

    // F2 reopens the closed pane; Escape from a nested span inside a chip also closes it.
    renderer.press("F2");
    assert.equal(inspector.hidden, false);
    assert.equal(renderer.document.activeElement, chip());
    pressInspector("Escape", chip().children[0], true);
    assert.equal(inspector.hidden, true);
    assert.equal(renderer.document.activeElement.dataset.resourceId, "api");

    // Modified or already handled Escape is left alone.
    renderer.press("F2");
    pressInspector("Escape", chip(), false, { shiftKey: true });
    assert.equal(renderer.document.activeElement, chip());
    pressInspector("Escape", chip(), false, { defaultPrevented: true });
    assert.equal(inspector.hidden, false);

    // When a dialog is open, Escape is left to the dialog.
    renderer.node("connection-dialog").showModal();
    pressInspector("Escape", renderer.document.activeElement, false);
    assert.equal(renderer.document.activeElement, chip());
    assert.equal(inspector.hidden, false);
    renderer.node("connection-dialog").close();

    // Escape on an Add connection button reached via F2 also returns to the map node.
    renderer.select("alone");
    renderer.press("F2");
    const add = renderer.document.activeElement;
    assert.equal(add.matches("button.connection-add"), true);
    pressInspector("Escape", add, true);
    assert.equal(renderer.document.activeElement.dataset.resourceId, "alone");

    // Escape from any other inspector control closes the pane too.
    for (const selector of ["input", "select", "textarea", ".inspector-close", ".resource-remove"]) {
        renderer.press("F2");
        assert.equal(inspector.hidden, false);
        const control = inspector.querySelector(selector);
        assert.ok(control, `Expected ${selector} in inspector`);
        control.focus();
        pressInspector("Escape", control, true);
        assert.equal(inspector.hidden, true, selector);
        assert.equal(renderer.document.activeElement.dataset.resourceId, "alone", selector);
    }
});

test("editing a connection that an update removed reports it instead of opening Add connection", async () => {
    const renderer = await createRenderer(graphReview(["api", "db"], [
        { id: "api-db", from: "api", to: "db", kind: "reference" },
    ]));
    const updated = graphReview(["api", "db"], []);
    renderer.pushSnapshot({ ...updated, revision: 5 });
    renderer.evaluate('openConnectionDialog("api-db")');
    assert.equal(renderer.node("connection-dialog").open, false);
    assert.equal(renderer.node("connection-dialog-title").textContent, "");
    assert.match(renderer.node("footer-note").textContent, /connection no longer exists/);
    assert.equal(renderer.requests.length, 0);
});

test("Java and Rust resources group under applications even without HTTP and appear in Add resource", async () => {
    const renderer = await createRenderer(review(targetA, 4, {
        services: [
            {
                id: "svc-java",
                name: "Billing worker",
                type: "Java",
                framework: "Spring Boot",
                exposesHttp: false,
                path: "services/billing",
            },
            {
                id: "svc-rust",
                name: "Indexer",
                type: "Rust",
                framework: "Tokio",
                exposesHttp: false,
                path: "services/indexer",
            },
        ],
        proposal: {
            generatedAt: "2026-01-01T00:00:00.000Z",
            resources: [
                { id: "res-java", name: "billing", type: "Java app", serviceId: "svc-java", include: true },
                { id: "res-rust", name: "indexer", type: "Rust app", serviceId: "svc-rust", include: true },
                { id: "res-java-added", name: "manual-java", type: "Java", include: true },
                { id: "res-rust-added", name: "manual-rust", type: "Rust", include: true },
            ],
            edges: [],
        },
    }));

    for (const id of ["res-java", "res-rust", "res-java-added", "res-rust-added"]) {
        assert.equal(
            renderer.evaluate(`resourceRole(snapshot.proposal.resources.find((r) => r.id === "${id}"))`),
            "applications",
            id,
        );
        assert.equal(
            renderer.evaluate(`resourceKind(snapshot.proposal.resources.find((r) => r.id === "${id}"))`),
            "project",
            id,
        );
    }

    const html = await readFile(
        new URL("../../extensions/aspireify/ui/index.html", import.meta.url),
        "utf8",
    );
    assert.match(html, /<option value="Java" data-group="applications">Java<\/option>/);
    assert.match(html, /<option value="Rust" data-group="applications">Rust<\/option>/);
});

test("Escape dismisses a focused tooltip and falls through to a hovered tooltip when the focused one is dismissed or hidden", async () => {
    const renderer = await createRenderer(graphReview(["api", "db"], []), { renderPlan: true });
    const keyboardTip = renderer.node("topology-help").parentElement;
    const keyboardTrigger = keyboardTip.querySelector(".toolbar-tip-trigger");
    const legendTip = renderer.node("connection-legend").parentElement;
    const pressDocumentEscape = (target) => {
        let prevented = false;
        renderer.documentListeners.get("keydown")({
            key: "Escape",
            target,
            preventDefault() { prevented = true; },
        });
        return prevented;
    };

    // Focused pinned tooltip dismisses on Escape and clears .is-open.
    keyboardTrigger.listeners.get("click")();
    assert.equal(keyboardTip.classList.contains("is-open"), true);
    assert.equal(pressDocumentEscape(keyboardTrigger), true);
    assert.equal(keyboardTip.classList.contains("is-open"), false);
    assert.equal(keyboardTip.classList.contains("is-dismissed"), true);

    // While focus remains on the dismissed trigger, hovering another tooltip still lets Escape dismiss it.
    legendTip.listeners.get("mouseenter")();
    assert.equal(pressDocumentEscape(keyboardTrigger), true);
    assert.equal(legendTip.classList.contains("is-dismissed"), true);

    // If the focused tooltip body is not visible (e.g., clicked closed), Escape still dismisses a visible hovered tooltip.
    keyboardTip.listeners.get("focusout")({ relatedTarget: null });
    legendTip.listeners.get("mouseleave")();
    assert.equal(keyboardTip.classList.contains("is-dismissed"), false);
    assert.equal(legendTip.classList.contains("is-dismissed"), false);
    renderer.node("topology-help").checkVisibility = () => false;
    renderer.node("connection-legend").checkVisibility = () => true;
    legendTip.listeners.get("mouseenter")();
    assert.equal(pressDocumentEscape(keyboardTrigger), true);
    assert.equal(keyboardTip.classList.contains("is-dismissed"), false);
    assert.equal(legendTip.classList.contains("is-dismissed"), true);
});
