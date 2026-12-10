import assert from "node:assert/strict";
import test from "node:test";
import { projectTopology, TOPOLOGY_NODE } from "../../extensions/aspireify/ui/connections-tree.js";
import { freezeSnapshot, stableProposalHash } from "../../extensions/aspireify/proposal-model.mjs";

const resource = (id) => ({ id: `id:${id}`, name: id, type: "Container", include: true });
const edge = (from, to, kind = "reference") => ({ id: `${from}:${kind}:${to}`, from, to, kind });

// Every node footprint (disc plus label) fits inside the map and none overlap.
function assertLayout(graph) {
    const { width, height, radius } = TOPOLOGY_NODE;
    const nodes = [...graph.nodes.values()];
    for (const node of nodes) {
        assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
        assert.ok(node.x - width / 2 >= 0 && node.x + width / 2 <= graph.bounds.width);
        assert.ok(node.y - radius >= 0 && node.y - radius + height <= graph.bounds.height);
    }
    for (let left = 0; left < nodes.length; left++) {
        for (let right = left + 1; right < nodes.length; right++) {
            const dx = Math.abs(nodes[left].x - nodes[right].x);
            const dy = Math.abs(nodes[left].y - nodes[right].y);
            assert.ok(dx >= width || dy >= height, `${nodes[left].resource.name} overlaps ${nodes[right].resource.name}`);
        }
    }
}

// Top to bottom, then left to right within a row.
function assertReadingOrder(graph, ids) {
    for (let index = 1; index < ids.length; index++) {
        const before = graph.nodes.get(ids[index - 1]);
        const after = graph.nodes.get(ids[index]);
        assert.ok(after.y >= before.y || (after.x > before.x && before.y - after.y < TOPOLOGY_NODE.height / 2));
    }
}

const distance = (graph, from, to) => {
    const [a, b] = [from, to].map((id) => graph.nodes.get(`id:${id}`));
    return Math.hypot(a.x - b.x, a.y - b.y);
};
test("topology projection preserves the snapshot and orders roots as the map reads", () => {
    const proposal = freezeSnapshot({
        generatedAt: "2026-01-01T00:00:00.000Z",
        resources: ["db", "api", "worker", "isolated"].map(resource),
        edges: [edge("api", "db"), edge("worker", "db", "waitFor")],
    });
    const before = stableProposalHash({ proposalGeneration: 2, proposal });
    const graph = projectTopology(proposal.resources, proposal.edges);
    assert.deepEqual([...graph.roots].sort(), ["id:api", "id:db", "id:isolated", "id:worker"]);
    assertReadingOrder(graph, graph.roots);
    assertLayout(graph);
    assert.equal(graph.nodes.size, proposal.resources.length);
    assert.deepEqual(graph.connections.map((connection) => connection.edge), proposal.edges);
    assert.equal(graph.nodes.get("id:isolated").disconnected, true);
    assert.equal(graph.nodes.get("id:db").disconnected, false);
    assert.equal(stableProposalHash({ proposalGeneration: 2, proposal }), before);
    assert.deepEqual(projectTopology(proposal.resources, proposal.edges), graph);
});

test("endpoint IDs disambiguate duplicate resource names and never fall back from missing IDs", () => {
    const resources = [
        resource("api"),
        { ...resource("cache"), id: "cache-a" },
        { ...resource("cache"), id: "cache-b" },
    ];
    const connection = { ...edge("api", "cache"), fromId: "id:api", toId: "cache-a" };
    const graph = projectTopology(resources, [connection]);
    assert.equal(graph.connections[0].toId, "cache-a");
    assert.equal(graph.nodes.get("cache-a").disconnected, false);
    assert.equal(graph.nodes.get("cache-b").disconnected, true);
    const missing = projectTopology(resources, [{ ...connection, toId: "missing" }]);
    assert.equal(missing.connections.length, 0);
    assert.deepEqual(missing.unplaced.map(({ index, reason }) => [index, reason]), [[0, "missing"]]);
    assert.deepEqual(graph.unplaced, []);
    const blank = { ...edge("api", "cache"), fromId: "", toId: "" };
    assert.deepEqual(projectTopology(resources, [blank]).unplaced, [{ edge: blank, index: 0, reason: "ambiguous" }]);
    const unique = projectTopology([resource("a"), resource("b")], [{ ...edge("a", "b"), fromId: "", toId: "" }]);
    assert.deepEqual(unique.unplaced, []);
    assert.equal(unique.connections.length, 1);
});

test("name-only ambiguous endpoints are marked instead of attached to an arbitrary resource", () => {
    const resources = [
        resource("api"),
        { ...resource("cache"), id: "cache-a" },
        { ...resource("cache"), id: "cache-b" },
    ];
    for (const connection of [edge("api", "cache"), edge("cache", "api")]) {
        const graph = projectTopology(resources, [connection]);
        assert.equal(graph.connections.length, 0);
        assert.deepEqual(graph.unplaced, [{ edge: connection, index: 0, reason: "ambiguous" }]);
        const caches = [...graph.nodes.values()].filter((node) => node.resource.name === "cache");
        assert.ok(caches.every((node) => node.uncertain && !node.disconnected));
        const api = graph.nodes.get("id:api");
        assert.equal(api.uncertain, true);
        assert.equal(api.disconnected, false);
    }
});

test("topology nests ownership once and preserves shared dependencies and distinct directed connections", () => {
    const resources = ["web", "worker", "api", "postgres", "catalog", "queue"].map(resource);
    const edges = [
        edge("web", "api"),
        edge("api", "catalog"),
        edge("worker", "catalog"),
        edge("worker", "queue", "waitFor"),
        edge("catalog", "postgres", "parent"),
    ];
    const graph = projectTopology(resources, edges);
    assert.equal(graph.nodes.size, resources.length);
    assert.equal(graph.connections.length, edges.length);
    assert.deepEqual(graph.nodes.get("id:postgres").children, ["id:catalog"]);
    assert.equal(graph.nodes.get("id:catalog").parentId, "id:postgres");
    assert.equal(graph.roots.includes("id:catalog"), false);
    assert.equal(graph.connections.filter(({ toId }) => toId === "id:catalog").length, 2);
    assert.deepEqual(graph.unplaced, []);
});

test("topology retains cycles, disconnected resources, and parallel relation kinds", () => {
    const resources = ["a", "b", "c", "isolated"].map(resource);
    const edges = [
        edge("a", "b"),
        edge("b", "a"),
        edge("a", "b", "waitFor"),
        edge("b", "c"),
    ];
    const graph = projectTopology(resources, edges);
    assert.equal(graph.connections.length, 4);
    assertLayout(graph);
    assert.equal(graph.nodes.get("id:isolated").disconnected, true);
    assert.equal(graph.nodes.get("id:a").disconnected, false);
});

test("topology keeps ambiguous and stale IDs unplaced and never misattributes them", () => {
    const resources = [
        resource("api"),
        { ...resource("cache"), id: "cache-a" },
        { ...resource("cache"), id: "cache-b" },
    ];
    const edges = [
        { ...edge("api", "cache"), fromId: "id:api", toId: "cache-a" },
        edge("api", "cache", "waitFor"),
        { ...edge("cache", "api"), fromId: "gone", toId: "id:api" },
    ];
    const graph = projectTopology(resources, edges);
    assert.deepEqual(graph.connections.map(({ fromId, toId }) => [fromId, toId]), [["id:api", "cache-a"]]);
    assert.deepEqual(graph.unplaced.map(({ index, reason }) => [index, reason]), [
        [1, "ambiguous"], [2, "missing"],
    ]);
    assert.equal(graph.nodes.get("cache-b").uncertain, true);
    assert.equal(graph.nodes.get("id:api").disconnected, false);
});

test("topology reports multiple parents and ownership cycles instead of inventing containment", () => {
    const resources = ["a", "b", "c", "d"].map(resource);
    const edges = [
        edge("a", "b", "parent"),
        edge("a", "c", "parent"),
        edge("b", "c", "parent"),
        edge("c", "b", "parent"),
        edge("d", "b", "parent"),
    ];
    const graph = projectTopology(resources, edges);
    assert.deepEqual(graph.unplaced.map(({ index, reason }) => [index, reason]), [
        [0, "multiple-parents"], [1, "multiple-parents"],
        [2, "parent-cycle"], [3, "parent-cycle"],
    ]);
    assert.equal(graph.nodes.get("id:a").parentId, null);
    assert.equal(graph.nodes.get("id:b").parentId, null);
    assert.equal(graph.nodes.get("id:c").parentId, null);
    assert.equal(graph.nodes.get("id:d").parentId, "id:b");
    // Rejected parent edges are unplaced only, so no edge is listed twice.
    assert.deepEqual(graph.connections.map(({ index }) => index), [4]);
    const unplacedEdges = new Set(graph.unplaced.map(({ edge }) => edge));
    assert.equal(graph.connections.some(({ edge }) => unplacedEdges.has(edge)), false);
});

test("connected resources sit closer together than unconnected ones", () => {
    const resources = ["a", "b", "c", "d", "e", "f"].map(resource);
    const graph = projectTopology(resources, [
        edge("a", "b"), edge("b", "c"), edge("d", "e"), edge("e", "f", "waitFor"),
    ]);
    const connected = [["a", "b"], ["b", "c"], ["d", "e"], ["e", "f"]];
    const apart = [["a", "d"], ["a", "e"], ["a", "f"], ["b", "d"], ["b", "e"], ["b", "f"], ["c", "d"], ["c", "e"], ["c", "f"]];
    const mean = (pairs) => pairs.reduce((sum, [from, to]) => sum + distance(graph, from, to), 0) / pairs.length;
    assert.ok(mean(connected) < mean(apart));
    assertLayout(graph);
});

test("deep dependency chains lay out without overlap, in reading order, and the same way every time", () => {
    const resources = ["frontend", "gateway", "api", "billing", "orders", "pg", "ordersdb", "worker"].map(resource);
    const edges = [
        edge("frontend", "gateway"),
        edge("gateway", "api"),
        edge("api", "billing"),
        edge("billing", "api"),
        edge("api", "orders"),
        edge("orders", "ordersdb"),
        edge("ordersdb", "pg", "parent"),
        edge("worker", "ordersdb"),
    ];
    const graph = projectTopology(resources, edges);
    assert.equal(graph.nodes.get("id:ordersdb").parentId, "id:pg");
    assert.deepEqual(graph.nodes.get("id:pg").children, ["id:ordersdb"]);
    assert.equal(graph.roots.includes("id:ordersdb"), false);
    assert.equal(graph.roots.length, resources.length - 1);
    assertReadingOrder(graph, graph.roots);
    assertLayout(graph);
    // A fresh copy of the same graph lands in the same place.
    const again = projectTopology(resources.map((entry) => ({ ...entry })), edges.map((entry) => ({ ...entry })));
    assert.deepEqual([...again.nodes.values()].map(({ x, y }) => [x, y]), [...graph.nodes.values()].map(({ x, y }) => [x, y]));
    assert.deepEqual(again.bounds, graph.bounds);
});

test("the map stays balanced rather than stretching into one row or column", () => {
    const resources = Array.from({ length: 40 }, (_, index) => resource(`r${index}`));
    // A few hubs with spokes, plus a chain, like an app with shared data stores.
    const edges = resources.slice(4).map((entry, index) => edge(entry.name, `r${index % 4}`));
    edges.push(edge("r0", "r1"), edge("r1", "r2"), edge("r2", "r3"));
    const graph = projectTopology(resources, edges);
    assertLayout(graph);
    const aspect = graph.bounds.width / graph.bounds.height;
    assert.ok(aspect > 0.5 && aspect < 2.5, `aspect ${aspect}`);
});

test("topology projection remains iterative on large cyclic graphs", () => {
    const resources = Array.from({ length: 15_000 }, (_, index) => resource(String(index)));
    const edges = resources.map((entry, index) => edge(entry.name, resources[(index + 1) % resources.length].name));
    const graph = projectTopology(resources, edges);
    assert.equal(graph.nodes.size, resources.length);
    assert.equal(graph.connections.length, edges.length);
    assert.ok(graph.bounds.width > 0 && Number.isFinite(graph.bounds.width));
    assert.ok(graph.bounds.height > 0 && Number.isFinite(graph.bounds.height));
    const aspect = graph.bounds.width / graph.bounds.height;
    assert.ok(aspect > 0.5 && aspect < 2.5, `aspect ${aspect}`);
    for (const node of graph.nodes.values()) {
        assert.ok(node.x > 0 && node.x < graph.bounds.width && node.y > 0 && node.y < graph.bounds.height);
    }
});

test("topology does not nest a child while another parent claim is unresolved", () => {
    const resources = [resource("child"), resource("parent"), resource("dup"), { ...resource("dup"), id: "id:dup-2" }];
    const edges = [edge("child", "parent", "parent"), edge("child", "dup", "parent")];
    const graph = projectTopology(resources, edges);
    assert.equal(graph.nodes.get("id:child").parentId, null);
    assert.deepEqual(graph.unplaced.map(({ index, reason }) => [index, reason]), [
        [0, "multiple-parents"], [1, "ambiguous"],
    ]);
});

test("topology does not nest any child that an ambiguous parent claim could name", () => {
    const resources = [resource("child"), { ...resource("child"), id: "id:child-2" }, resource("p1"), resource("p2")];
    const edges = [
        { ...edge("child", "p1", "parent"), fromId: "id:child", toId: "id:p1" },
        edge("child", "p2", "parent"),
    ];
    const graph = projectTopology(resources, edges);
    assert.equal(graph.nodes.get("id:child").parentId, null);
    assert.deepEqual(graph.unplaced.map(({ index, reason }) => [index, reason]), [
        [0, "multiple-parents"], [1, "ambiguous"],
    ]);
});
