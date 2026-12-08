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

// Collapse cycles before assigning dependency columns; no resource is copied.
function topologyColumns(roots, connections, rootForResource) {
    const outgoing = new Map(roots.map((id) => [id, new Set()]));
    const incoming = new Map(roots.map((id) => [id, new Set()]));
    for (const { edge, fromId, toId } of connections) {
        if (edge.kind === "parent") continue;
        const from = rootForResource.get(fromId);
        const to = rootForResource.get(toId);
        if (from === to) continue;
        outgoing.get(from).add(to);
        incoming.get(to).add(from);
    }

    const visited = new Set();
    const finish = [];
    for (const root of roots) {
        if (visited.has(root)) continue;
        visited.add(root);
        const stack = [{ id: root, peers: [...outgoing.get(root)], index: 0 }];
        while (stack.length) {
            const frame = stack[stack.length - 1];
            if (frame.index === frame.peers.length) {
                finish.push(frame.id);
                stack.pop();
                continue;
            }
            const peer = frame.peers[frame.index++];
            if (!visited.has(peer)) {
                visited.add(peer);
                stack.push({ id: peer, peers: [...outgoing.get(peer)], index: 0 });
            }
        }
    }

    const componentOf = new Map();
    const components = [];
    for (const root of finish.reverse()) {
        if (componentOf.has(root)) continue;
        const component = components.length;
        components.push({ outgoing: new Set(), incoming: 0, depth: 0 });
        const stack = [root];
        componentOf.set(root, component);
        while (stack.length) {
            const id = stack.pop();
            for (const peer of incoming.get(id)) {
                if (!componentOf.has(peer)) {
                    componentOf.set(peer, component);
                    stack.push(peer);
                }
            }
        }
    }
    for (const root of roots) {
        const from = componentOf.get(root);
        for (const peer of outgoing.get(root)) {
            const to = componentOf.get(peer);
            if (from !== to && !components[from].outgoing.has(to)) {
                components[from].outgoing.add(to);
                components[to].incoming++;
            }
        }
    }
    const queue = components.flatMap((component, index) =>
        component.incoming === 0 ? [index] : [],
    );
    for (let index = 0; index < queue.length; index++) {
        const component = components[queue[index]];
        for (const target of component.outgoing) {
            components[target].depth = Math.max(components[target].depth, component.depth + 1);
            if (--components[target].incoming === 0) queue.push(target);
        }
    }
    return new Map(roots.map((id) => [id, Math.min(components[componentOf.get(id)].depth, 2)]));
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

    const rootForResource = new Map();
    for (const resource of resources) {
        let current = resource.id;
        const path = [];
        while (!rootForResource.has(current) && parentOf.has(current)) {
            path.push(current);
            current = parentOf.get(current);
        }
        const root = rootForResource.get(current) ?? current;
        rootForResource.set(current, root);
        for (const id of path) rootForResource.set(id, root);
    }
    const columns = topologyColumns(roots, connections, rootForResource);
    const neighbors = new Map(roots.map((id) => [id, { targets: new Set(), peers: new Set() }]));
    for (const { edge, fromId, toId } of connections) {
        if (edge.kind === "parent") continue;
        const from = rootForResource.get(fromId);
        const to = rootForResource.get(toId);
        if (from === to) continue;
        neighbors.get(from).targets.add(to);
        neighbors.get(from).peers.add(to);
        neighbors.get(to).peers.add(from);
    }
    // Pull pure sources next to their nearest target so their lines don't cross a column.
    for (const root of roots) {
        const { targets, peers } = neighbors.get(root);
        if (!targets.size || peers.size !== targets.size) continue;
        const nearest = Math.min(...[...targets].map((target) => columns.get(target)));
        columns.set(root, Math.max(columns.get(root), nearest - 1));
    }

    const columnWidths = [];
    const byColumn = [];
    const size = new Map();
    for (const root of roots) {
        const column = columns.get(root);
        (byColumn[column] ??= []).push(root);
        let count = 0;
        let width = 232;
        const stack = [{ id: root, depth: 0 }];
        while (stack.length) {
            const { id, depth } = stack.pop();
            count++;
            width = Math.max(width, 232 + depth * 20);
            for (const child of nodes.get(id).children) stack.push({ id: child, depth: depth + 1 });
        }
        size.set(root, count);
        columnWidths[column] = Math.max(columnWidths[column] ?? 0, width);
    }

    // Order each column by the average position of its neighbors to reduce crossings.
    const center = new Map();
    const place = (column) => {
        let row = 0;
        for (const id of byColumn[column] ?? []) {
            nodes.get(id).row = row;
            center.set(id, row + (size.get(id) - 1) / 2);
            row += size.get(id);
        }
    };
    const reorder = (column, from) => {
        const ids = byColumn[column];
        if (!ids?.length) return;
        const key = new Map(ids.map((id) => {
            const adjacent = [...neighbors.get(id).peers].filter((peer) => columns.get(peer) === from);
            return [id, adjacent.length
                ? adjacent.reduce((sum, peer) => sum + center.get(peer), 0) / adjacent.length
                : center.get(id)];
        }));
        ids.sort((left, right) => key.get(left) - key.get(right));
        place(column);
    };
    for (let column = 0; column < byColumn.length; column++) place(column);
    for (let pass = 0; pass < 2; pass++) {
        for (let column = 1; column < byColumn.length; column++) reorder(column, column - 1);
        for (let column = byColumn.length - 2; column >= 0; column--) reorder(column, column + 1);
    }
    for (const root of roots) {
        nodes.get(root).column = columns.get(root);
        nodes.get(root).rowSpan = size.get(root);
    }
    const columnCount = Math.max(1, byColumn.length);
    // Keep DOM and keyboard order the same as the visual reading order.
    const ordered = byColumn.flat();
    return {
        nodes,
        roots: ordered,
        connections,
        unplaced,
        columnWidths: Array.from({ length: columnCount }, (_, index) => columnWidths[index] ?? 232),
    };
}
