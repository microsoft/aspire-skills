function resolveConnections(resources, edges) {
    const byId = new Map(resources.map((resource) => [resource.id, resource]));
    const byName = new Map();
    for (const resource of resources) {
        byName.set(resource.name, byName.has(resource.name) ? null : resource);
    }
    const ambiguous = new Set();
    const unresolvedPeers = new Set();
    const unresolvedParentClaims = new Set();
    const endpoint = (edge, side) => {
        // Empty IDs mean "unset", matching the server's name fallback.
        if (edge[`${side}Id`]) return byId.get(edge[`${side}Id`]);
        if (byName.get(edge[side]) === null) ambiguous.add(edge[side]);
        return byName.get(edge[side]);
    };
    const connections = [];
    const unplaced = [];
    edges.forEach((edge, index) => {
        const from = endpoint(edge, "from");
        const to = endpoint(edge, "to");
        if (!from || !to) {
            if (from) unresolvedPeers.add(from.id);
            if (to) unresolvedPeers.add(to.id);
            if (edge.kind === "parent") {
                // An ambiguous child name could be any same-named resource.
                const children = from ? [from] : from === null
                    ? resources.filter((resource) => resource.name === edge.from) : [];
                for (const child of children) unresolvedParentClaims.add(child.id);
            }
            unplaced.push({ edge, index, reason: from === null || to === null ? "ambiguous" : "missing" });
        } else {
            connections.push({ edge, index, fromId: from.id, toId: to.id });
        }
    });
    return { connections, unplaced, ambiguous, unresolvedPeers, unresolvedParentClaims };
}

// The map footprint of one resource: a disc with its name and type centered below.
export const TOPOLOGY_NODE = Object.freeze({ radius: 28, width: 136, height: 100, padding: 36 });

const NODE_GAP = 16;
const FORCE_LIMIT = 250;
const TICKS = 300;
const CHARGE = -600;
const layoutCache = new Map();

// A seeded generator keeps the simulation, and so the map, the same on every render.
function createJiggle() {
    let seed = 1;
    return () => ((seed = (1664525 * seed + 1013904223) % 4294967296) / 4294967296 - 0.5) * 1e-6;
}

function gridLayout(count) {
    const columns = Math.ceil(Math.sqrt(count));
    const x = new Float64Array(count);
    const y = new Float64Array(count);
    for (let index = 0; index < count; index++) {
        x[index] = (index % columns) * (TOPOLOGY_NODE.width + NODE_GAP);
        y[index] = Math.floor(index / columns) * (TOPOLOGY_NODE.height + NODE_GAP);
    }
    return { x, y };
}

// Labels are wider than discs, so finish by pushing apart any overlapping footprints.
function separateFootprints(x, y) {
    const width = TOPOLOGY_NODE.width + NODE_GAP;
    const height = TOPOLOGY_NODE.height + NODE_GAP;
    for (let pass = 0; pass < 100; pass++) {
        let moved = false;
        for (let left = 0; left < x.length; left++) {
            for (let right = left + 1; right < x.length; right++) {
                const dx = x[right] - x[left];
                const dy = y[right] - y[left];
                const overlapX = width - Math.abs(dx);
                const overlapY = height - Math.abs(dy);
                if (overlapX <= 0 || overlapY <= 0) continue;
                moved = true;
                if (overlapX / width < overlapY / height) {
                    const shift = ((overlapX + 0.5) / 2) * (dx < 0 ? -1 : 1);
                    x[left] -= shift;
                    x[right] += shift;
                } else {
                    const shift = ((overlapY + 0.5) / 2) * (dy < 0 ? -1 : 1);
                    y[left] -= shift;
                    y[right] += shift;
                }
            }
        }
        if (!moved) return true;
    }
    return false;
}

// A force simulation in the spirit of the Aspire dashboard's resource graph:
// connected resources pull together, every resource pushes the others away,
// and a gentle pull toward the middle keeps the map centered and compact.
function forceLayout(count, links) {
    const neighbors = Array.from({ length: count }, () => new Set());
    for (const [source, target] of links) {
        neighbors[source].add(target);
        neighbors[target].add(source);
    }
    const degree = neighbors.map((peers) => peers.size);
    const maxDegree = degree.reduce((max, value) => Math.max(max, value), 0);
    const x = new Float64Array(count);
    const y = new Float64Array(count);
    const vx = new Float64Array(count);
    const vy = new Float64Array(count);
    // Seed hubs at the middle on a sunflower spiral so the busiest resources end up central.
    Array.from({ length: count }, (_, index) => index)
        .sort((left, right) => degree[right] - degree[left] || left - right)
        .forEach((node, rank) => {
            const radius = 10 * Math.sqrt(0.5 + rank);
            const angle = rank * Math.PI * (3 - Math.sqrt(5));
            x[node] = radius * Math.cos(angle);
            y[node] = radius * Math.sin(angle);
        });
    const jiggle = createJiggle();
    const distance = Math.min(170 + maxDegree * 8, 230);
    const springs = links.map(([source, target]) => ({
        source,
        target,
        bias: degree[source] / (degree[source] + degree[target]),
        strength: 1 / Math.min(degree[source], degree[target]),
    }));
    const radii = degree.map((value) => 74 + Math.min(value, 6) * 4);
    const collisions = count > 60 ? 3 : 10;
    const decay = 1 - Math.pow(0.001, 1 / TICKS);
    let alpha = 1;
    for (let tick = 0; tick < TICKS; tick++) {
        alpha -= alpha * decay;
        for (const spring of springs) {
            const { source, target } = spring;
            let dx = x[target] + vx[target] - x[source] - vx[source] || jiggle();
            let dy = y[target] + vy[target] - y[source] - vy[source] || jiggle();
            const length = Math.sqrt(dx * dx + dy * dy);
            const pull = ((length - distance) / length) * alpha * spring.strength;
            dx *= pull;
            dy *= pull;
            vx[target] -= dx * spring.bias;
            vy[target] -= dy * spring.bias;
            vx[source] += dx * (1 - spring.bias);
            vy[source] += dy * (1 - spring.bias);
        }
        for (let left = 0; left < count; left++) {
            for (let right = left + 1; right < count; right++) {
                const dx = x[right] - x[left] || jiggle();
                const dy = y[right] - y[left] || jiggle();
                let length = dx * dx + dy * dy;
                if (length < 1) length = Math.sqrt(length);
                const push = (CHARGE * alpha) / length;
                vx[left] += dx * push;
                vy[left] += dy * push;
                vx[right] -= dx * push;
                vy[right] -= dy * push;
            }
        }
        for (let node = 0; node < count; node++) {
            vx[node] -= x[node] * 0.2 * alpha;
            vy[node] -= y[node] * 0.35 * alpha;
        }
        for (let iteration = 0; iteration < collisions; iteration++) {
            for (let left = 0; left < count; left++) {
                for (let right = left + 1; right < count; right++) {
                    const reach = radii[left] + radii[right];
                    let dx = x[left] + vx[left] - x[right] - vx[right];
                    let dy = y[left] + vy[left] - y[right] - vy[right];
                    let length = dx * dx + dy * dy;
                    if (length >= reach * reach) continue;
                    if (dx === 0) {
                        dx = jiggle();
                        length += dx * dx;
                    }
                    if (dy === 0) {
                        dy = jiggle();
                        length += dy * dy;
                    }
                    length = Math.sqrt(length);
                    const push = (reach - length) / length;
                    const share = (radii[right] ** 2) / (radii[left] ** 2 + radii[right] ** 2);
                    vx[left] += dx * push * share;
                    vy[left] += dy * push * share;
                    vx[right] -= dx * push * (1 - share);
                    vy[right] -= dy * push * (1 - share);
                }
            }
        }
        for (let node = 0; node < count; node++) {
            x[node] += vx[node] *= 0.6;
            y[node] += vy[node] *= 0.6;
        }
    }
    return separateFootprints(x, y) ? { x, y } : gridLayout(count);
}

// Returns each resource's disc center and the map size, cached by graph shape only.
function layoutTopology(count, links) {
    const key = `${count}|${links.map((link) => link.join("-")).join(",")}`;
    let layout = layoutCache.get(key);
    if (!layout) {
        const { x, y } = count > FORCE_LIMIT ? gridLayout(count) : forceLayout(count, links);
        const { width, height, radius, padding } = TOPOLOGY_NODE;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let index = 0; index < count; index++) {
            minX = Math.min(minX, x[index]);
            minY = Math.min(minY, y[index]);
            maxX = Math.max(maxX, x[index]);
            maxY = Math.max(maxY, y[index]);
        }
        const round = (value) => Math.round(value * 10) / 10;
        layout = {
            positions: Array.from({ length: count }, (_, index) => ({
                x: round(x[index] - minX + padding + width / 2),
                y: round(y[index] - minY + padding + radius),
            })),
            bounds: count
                ? { width: round(maxX - minX + width + padding * 2), height: round(maxY - minY + height + padding * 2) }
                : { width: 0, height: 0 },
        };
        layoutCache.set(key, layout);
        if (layoutCache.size > 8) layoutCache.delete(layoutCache.keys().next().value);
    }
    return layout;
}

// Rows top to bottom, then left to right, so DOM, Home/End and screen reader order match the map.
function readingOrder(ids, nodes) {
    const rows = [];
    for (const id of [...ids].sort((left, right) => nodes.get(left).y - nodes.get(right).y)) {
        const row = rows.at(-1);
        if (row && nodes.get(id).y - row.y < TOPOLOGY_NODE.height / 2) row.ids.push(id);
        else rows.push({ y: nodes.get(id).y, ids: [id] });
    }
    return rows.flatMap((row) => row.ids.sort((left, right) => nodes.get(left).x - nodes.get(right).x));
}

export function projectTopology(resources, edges) {
    const { connections, unplaced, ambiguous, unresolvedPeers, unresolvedParentClaims } =
        resolveConnections(resources, edges);
    const connected = new Set();
    const parentConnections = new Map();
    for (const connection of connections) {
        connected.add(connection.fromId);
        connected.add(connection.toId);
        if (connection.edge.kind === "parent") {
            if (!parentConnections.has(connection.fromId)) {
                parentConnections.set(connection.fromId, []);
            }
            parentConnections.get(connection.fromId).push(connection);
        }
    }

    const parentOf = new Map();
    const invalidParents = new Map();
    for (const [child, candidates] of parentConnections) {
        const parents = new Set(candidates.map((connection) => connection.toId));
        // An unresolved parent claim could name a different parent, so don't nest.
        if (parents.size > 1 || unresolvedParentClaims.has(child)) {
            invalidParents.set(child, "multiple-parents");
        } else {
            parentOf.set(child, candidates[0].toId);
        }
    }
    const visited = new Set();
    for (const child of parentOf.keys()) {
        if (visited.has(child)) continue;
        const path = [];
        const pathIndex = new Map();
        let current = child;
        while (parentOf.has(current) && !visited.has(current)) {
            if (pathIndex.has(current)) {
                for (const cyclic of path.slice(pathIndex.get(current))) {
                    invalidParents.set(cyclic, "parent-cycle");
                }
                break;
            }
            pathIndex.set(current, path.length);
            path.push(current);
            current = parentOf.get(current);
        }
        for (const id of path) visited.add(id);
    }
    const rejected = new Set();
    for (const [child, reason] of invalidParents) {
        parentOf.delete(child);
        for (const connection of parentConnections.get(child)) {
            rejected.add(connection);
            unplaced.push({ edge: connection.edge, index: connection.index, reason });
            unresolvedPeers.add(connection.fromId);
            unresolvedPeers.add(connection.toId);
        }
    }
    // A connection is either placed or unplaced, never both.
    if (rejected.size) {
        connections.splice(0, connections.length, ...connections.filter((entry) => !rejected.has(entry)));
    }
    unplaced.sort((left, right) => left.index - right.index);

    const nodes = new Map(resources.map((resource) => [resource.id, {
        resource,
        parentId: parentOf.get(resource.id) ?? null,
        children: [],
        uncertain: ambiguous.has(resource.name) || unresolvedPeers.has(resource.id),
        disconnected: !connected.has(resource.id) &&
            !ambiguous.has(resource.name) && !unresolvedPeers.has(resource.id),
    }]));
    const roots = [];
    for (const resource of resources) {
        const node = nodes.get(resource.id);
        if (node.parentId === null) roots.push(resource.id);
        else nodes.get(node.parentId).children.push(resource.id);
    }

    const index = new Map(resources.map((resource, position) => [resource.id, position]));
    const pairs = new Set();
    const links = [];
    for (const { fromId, toId } of connections) {
        if (fromId === toId) continue;
        const [source, target] = [index.get(fromId), index.get(toId)].sort((left, right) => left - right);
        if (pairs.has(`${source}-${target}`)) continue;
        pairs.add(`${source}-${target}`);
        links.push([source, target]);
    }
    const { positions, bounds } = layoutTopology(resources.length, links);
    resources.forEach((resource, position) => Object.assign(nodes.get(resource.id), positions[position]));
    for (const node of nodes.values()) {
        if (node.children.length > 1) node.children = readingOrder(node.children, nodes);
    }
    return {
        nodes,
        roots: readingOrder(roots, nodes),
        connections,
        unplaced,
        bounds,
    };
}