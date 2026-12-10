"use strict";

import {
    classifyAspireResourceKind,
    classifyServiceKind,
    isCompatibleAspireResourceKind,
    isCompatibleAspireResourceType,
    isDotNetType,
} from "./resource-types.js";
import {
    confirmationIsDisabled,
    createFieldOperationCoordinator,
    fieldOperationKey,
    operationFailureChannel,
    selectionFocusTarget,
} from "./interaction-model.js";
import { projectTopology } from "./connections-tree.js";

const apiToken = new URLSearchParams(window.location.search).get("token") || "";
let expandedExternalDetails = new Set();

const EDGE_LABELS = {
    reference: { outgoing: "references", incoming: "referenced by", tone: "reference" },
    waitFor: { outgoing: "waits for", incoming: "unblocks", tone: "wait" },
    parent: { outgoing: "child of", incoming: "parent of", tone: "parent" },
};

const RESOURCE_GROUPS = [
    {
        id: "applications",
        title: "Applications",
        description: "Runnable services managed by the AppHost.",
        addTitle: "Add application",
        addDescription: "Add another runnable service to the AppHost plan.",
        kinds: new Set(["project", "frontend"]),
    },
    {
        id: "data",
        title: "Data & messaging",
        description: "Stateful services, caches, and message brokers.",
        addTitle: "Add data or messaging resource",
        addDescription: "Add a database, cache, or message broker.",
        kinds: new Set(["database", "cache", "broker"]),
    },
    {
        id: "infrastructure",
        title: "Infrastructure",
        description: "Containers and supporting runtime resources.",
        addTitle: "Add infrastructure",
        addDescription: "Add a container or supporting runtime resource.",
        kinds: new Set(["container"]),
    },
    {
        id: "external",
        title: "External dependencies",
        description: "Resources represented in the plan but hosted elsewhere.",
        addTitle: "Add external dependency",
        addDescription: "Add a service represented in the plan but hosted elsewhere.",
        kinds: new Set(["external"]),
    },
];

const elements = {
    body: document.body,
    statusLine: document.getElementById("status-line"),
    apphostControl: document.getElementById("apphost-control"),
    apphostPath: document.getElementById("apphost-path"),
    apphostValue: document.getElementById("apphost-value"),
    skeleton: document.getElementById("skeleton"),
    snapshot: document.getElementById("snapshot"),
    planContent: document.getElementById("plan-content"),
    resourcePlanPanel: document.getElementById("resource-plan-panel"),
    topologyNodes: document.getElementById("topology-nodes"),
    topologyLines: document.getElementById("topology-lines"),
    topologySurface: document.getElementById("topology-surface"),
    topologyState: document.getElementById("topology-state"),
    topologyScroll: document.getElementById("topology-scroll"),
    topologyPan: document.getElementById("topology-pan"),
    fitMap: document.getElementById("fit-map"),
    zoomMapOut: document.getElementById("zoom-map-out"),
    zoomMapIn: document.getElementById("zoom-map-in"),
    resetMapZoom: document.getElementById("reset-map-zoom"),
    mapZoom: document.getElementById("map-zoom"),
    panMapLeft: document.getElementById("pan-map-left"),
    panMapRight: document.getElementById("pan-map-right"),
    relationshipWorkspace: document.getElementById("relationship-workspace"),
    reviewWarning: document.getElementById("review-warning"),
    reviewWarningSummary: document.getElementById("review-warning-summary"),
    reviewWarningToggle: document.getElementById("review-warning-toggle"),
    reviewWarningPanel: document.getElementById("review-warning-panel"),
    compactAddResource: document.getElementById("compact-add-resource"),
    planOverview: document.getElementById("plan-overview"),
    planInspector: document.getElementById("plan-inspector"),
    proposalStateCopy: document.getElementById("proposal-state-copy"),
    proposalGeneratedAt: document.getElementById("proposal-generated-at"),
    proposalGeneration: document.getElementById("proposal-generation"),
    proposalHash: document.getElementById("proposal-hash"),
    actionFooter: document.getElementById("action-footer"),
    undo: document.getElementById("undo"),
    redo: document.getElementById("redo"),
    confirmSummary: document.getElementById("confirm-summary"),
    attentionBlockers: document.getElementById("attention-blockers"),
    attentionOmissions: document.getElementById("attention-omissions"),
    footerNote: document.getElementById("footer-note"),
    historyAnnouncement: document.getElementById("history-announcement"),
    confirm: document.getElementById("confirm"),
    restartReview: document.getElementById("restart-review"),
    restartDialog: document.getElementById("restart-review-dialog"),
    restartForm: document.getElementById("restart-review-form"),
    restartTarget: document.getElementById("restart-review-target"),
    restartError: document.getElementById("restart-review-error"),
    approveRestart: document.getElementById("approve-restart"),
    error: document.getElementById("error"),
    errorMessage: document.getElementById("error-message"),
    retry: document.getElementById("retry"),
    addResourceDialog: document.getElementById("add-resource-dialog"),
    addResourceDialogError: document.getElementById("add-resource-dialog-error"),
    addResourceForm: document.getElementById("add-resource-form"),
    addResourceDialogTitle: document.getElementById("add-resource-dialog-title"),
    addResourceDialogDetail: document.getElementById("add-resource-dialog-detail"),
    addResourceGroup: document.getElementById("add-resource-group"),
    addResourceName: document.getElementById("add-resource-name"),
    addResourceType: document.getElementById("add-resource-type"),
    addResourceDetail: document.getElementById("add-resource-detail"),
    addDefaultsField: document.getElementById("add-defaults-field"),
    addResourceDefaults: document.getElementById("add-resource-defaults"),
    addResourceConnections: document.getElementById("add-resource-connections"),
    addResourceConnectionRow: document.getElementById("add-resource-connection-row"),
    connectionDialog: document.getElementById("connection-dialog"),
    connectionDialogError: document.getElementById("connection-dialog-error"),
    connectionValidation: document.getElementById("connection-validation"),
    connectionPlacementHelp: document.getElementById("connection-placement-help"),
    connectionForm: document.getElementById("connection-form"),
    connectionDialogTitle: document.getElementById("connection-dialog-title"),
    connectionId: document.getElementById("connection-id"),
    connectionFrom: document.getElementById("connection-from"),
    connectionKind: document.getElementById("connection-kind"),
    connectionTo: document.getElementById("connection-to"),
    resetConnection: document.getElementById("reset-connection"),
    deleteConnection: document.getElementById("delete-connection"),
    saveConnection: document.getElementById("save-connection"),
    removeDialog: document.getElementById("remove-dialog"),
    removeForm: document.getElementById("remove-form"),
    removeDialogTitle: document.getElementById("remove-dialog-title"),
    removeDialogDetail: document.getElementById("remove-dialog-detail"),
    removeDialogError: document.getElementById("remove-dialog-error"),
    confirmRemove: document.getElementById("confirm-remove"),
};

let snapshot;
let firstRender = true;
let pendingMutations = 0;
let mutationError = "";
let confirmationError = "";
let handoffError = "";
let connectionRowSequence = 0;
let pendingRemoval;
let restartSnapshot;
let eventsConnected = false;
let activeViewTransition;
let selectedResourceId = "";
let topology;
let topologyDrawState;
let topologyResizeObserver;
let resourcePaneOpen = false;
let reviewWarningExpanded = false;
// Narrow screens start at 100% so names stay readable; wide screens fit the whole map.
let topologyFit = !(window.matchMedia?.("(max-width: 719px)").matches ?? false);
let topologyZoom = 1;
let connectionRequiresExplicitEndpoints = false;
const fieldDrafts = new Map();
const fieldOperations = createFieldOperationCoordinator();
const detailTextareaWidths = new WeakMap();
const detailResizeObserver =
    typeof ResizeObserver === "function"
        ? new ResizeObserver((entries) => {
              for (const entry of entries) {
                  if (detailTextareaWidths.get(entry.target) === entry.contentRect.width) {
                      continue;
                  }
                  detailTextareaWidths.set(entry.target, entry.contentRect.width);
                  syncDetailTextareaHeight(entry.target);
              }
          })
        : null;
document.addEventListener("DOMContentLoaded", () => {
    elements.retry.addEventListener("click", () => void retryProposalOrSnapshot());
    elements.confirm.addEventListener("click", () => void confirmSnapshot());
    elements.restartReview.addEventListener("click", () => {
        restartSnapshot = structuredClone(snapshot);
        elements.restartTarget.textContent = `AppHost: ${snapshot.appHostPath}. Revision: ${snapshot.revision}.`;
        elements.restartError.textContent = "";
        elements.restartDialog.showModal();
    });
    elements.restartForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        await runBusy(elements.approveRestart, async () => {
            const result = await post("/api/approve-restart", {}, restartSnapshot);
            restartSnapshot = structuredClone(snapshot);
            if (!result.delivered) {
                throw new Error(result.error || "New review authorized, but chat could not be notified. Retry the notification.");
            }
            elements.restartDialog.close();
        }, (error) => {
            elements.restartError.textContent = error.message;
        });
    });
    elements.undo.addEventListener("click", () => void applyHistoryChange("undo", elements.undo));
    elements.redo.addEventListener("click", () => void applyHistoryChange("redo", elements.redo));
    elements.compactAddResource.addEventListener("click", () => openAddResourceDialog("all"));
    const toolbarTips = [...document.querySelectorAll(".toolbar-tip")];
    // The icon-only Add resource button shows a hover tip on narrow screens.
    const tipHosts = [...toolbarTips, elements.compactAddResource];
    let hoveredTip = null;
    for (const tip of tipHosts) {
        const reset = () => tip.classList.remove("is-open", "is-dismissed");
        tip.addEventListener("mouseenter", () => {
            hoveredTip = tip;
        });
        tip.addEventListener("mouseleave", () => {
            if (hoveredTip === tip) hoveredTip = null;
            reset();
        });
        tip.addEventListener("focusout", (event) => {
            if (!tip.contains(event.relatedTarget)) reset();
        });
    }
    for (const tip of toolbarTips) {
        tip.querySelector(".toolbar-tip-trigger")?.addEventListener("click", () => {
            const open = !tip.classList.contains("is-open");
            tip.classList.remove("is-open", "is-dismissed");
            tip.classList.toggle("is-open", open);
        });
    }
    document.addEventListener("click", (event) => {
        for (const tip of toolbarTips) {
            if (!tip.contains(event.target)) tip.classList.remove("is-open");
        }
    });
    // Escape hides a focused or hovered tip without moving the pointer or focus.
    document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (event.target.closest?.("dialog")) return;
        const tip = tipHosts.find((host) => host.contains(event.target)) ?? hoveredTip;
        if (!tip || tip.classList.contains("is-dismissed")) return;
        const body = tip.querySelector(".toolbar-tip-body, .plan-add-tip");
        if (body?.checkVisibility?.() === false) return;
        tip.classList.remove("is-open");
        tip.classList.add("is-dismissed");
        event.preventDefault();
    });
    elements.topologyNodes.addEventListener("keydown", handleTopologyKeydown);
    elements.planInspector.addEventListener("keydown", handleInspectorKeydown);
    elements.topologyScroll.addEventListener("scroll", updateTopologyPanState, { passive: true });
    elements.fitMap.addEventListener("click", () => {
        topologyFit = true;
        drawTopologyConnections();
    });
    for (const [button, delta] of [[elements.zoomMapOut, -0.1], [elements.zoomMapIn, 0.1]]) {
        button.addEventListener("click", () => {
            topologyFit = false;
            topologyZoom = Math.max(0.1, Math.min(2, topologyZoom + delta));
            drawTopologyConnections();
        });
    }
    elements.resetMapZoom.addEventListener("click", () => {
        topologyFit = false;
        topologyZoom = 1;
        drawTopologyConnections();
    });
    elements.reviewWarningToggle.addEventListener("click", () => {
        reviewWarningExpanded = !reviewWarningExpanded;
        syncReviewWarningExpanded();
    });
    for (const [button, direction] of [[elements.panMapLeft, -1], [elements.panMapRight, 1]]) {
        button.addEventListener("click", () => {
            elements.topologyScroll.scrollBy({
                left: direction * elements.topologyScroll.clientWidth * 0.75,
                behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
            });
        });
    }
    elements.addResourceForm.addEventListener("submit", addResource);
    elements.addResourceType.addEventListener("change", () => {
        elements.addResourceType.setCustomValidity("");
        if (elements.addResourceDialogError.textContent === "Choose a resource type.") {
            clearDialogError(elements.addResourceDialogError);
        }
        syncDefaultsField(
            elements.addResourceType,
            elements.addDefaultsField,
            elements.addResourceDefaults,
        );
    });
    elements.addResourceName.addEventListener("input", () =>
        validateResourceNameField(
            elements.addResourceName,
            "",
            elements.addResourceDialogError,
        ),
    );
    elements.addResourceConnectionRow.addEventListener("click", () =>
        addResourceConnectionRow(),
    );
    elements.connectionForm.addEventListener("submit", saveConnection);
    elements.connectionFrom.addEventListener("change", () => syncConnectionTargets());
    elements.connectionTo.addEventListener("change", () => validateConnectionChoice());
    elements.connectionKind.addEventListener("change", () => validateConnectionChoice());
    elements.resetConnection.addEventListener("click", () => void resetConnection());
    elements.deleteConnection.addEventListener("click", requestDeleteConnection);
    elements.removeForm.addEventListener("submit", executeRemoval);
    elements.removeDialog.addEventListener("close", () => {
        pendingRemoval = undefined;
    });
    for (const button of document.querySelectorAll("[data-close-dialog]")) {
        button.addEventListener("click", () => button.closest("dialog")?.close());
    }
    window.addEventListener("resize", () => {
        resizeVisibleDetailTextareas();
        requestAnimationFrame(drawTopologyConnections);
    });
    window.addEventListener("keydown", handleHistoryShortcut);
    void loadSnapshot();
    connectEvents();
});

function updateAppHostValue() {
    const fullPath = String(snapshot?.appHostPath ?? "").trim();
    elements.apphostPath.textContent = appHostPathForDisplay(fullPath);
    elements.apphostPath.title = fullPath;
    elements.apphostValue.textContent =
        {
            "csharp-sdk": "C# SDK",
            "csharp-file": "File-based C#",
            typescript: "TypeScript",
        }[snapshot?.apphostStyle] ?? "Unknown";
}

function appHostPathForDisplay(path) {
    const normalized = String(path ?? "").trim().replace(/\\/g, "/");
    if (!normalized) {
        return "Path unavailable";
    }
    if (/^(?:[A-Za-z]:\/|\/)/.test(normalized)) {
        return normalized.split("/").filter(Boolean).slice(-3).join("/");
    }
    return normalized.replace(/^\.\//, "");
}

function setStatusLine(message) {
    elements.statusLine.textContent = message;
    elements.statusLine.title = message;
}

async function loadSnapshot() {
    showLoading();
    try {
        await refreshSnapshot(true);
    } catch (error) {
        showError(error);
    }
}

async function refreshSnapshot(throwOnError = false) {
    try {
        const response = await fetch("/api/snapshot", {
            headers: { "X-Aspireify-Token": apiToken },
        });
        if (!response.ok) {
            throw new Error(`Snapshot request failed (${response.status}).`);
        }
        render(await response.json());
    } catch (error) {
        if (throwOnError) {
            throw error;
        }
    }
}

function connectEvents() {
    let events;
    let fallbackPolling;
    try {
        events = new EventSource(`/events?token=${encodeURIComponent(apiToken)}`);
    } catch {
        void refreshSnapshot();
        fallbackPolling = setInterval(() => void refreshSnapshot(), 2000);
        return;
    }
    events.onmessage = (event) => {
        try {
            const message = JSON.parse(event.data);
            if (message.type === "snapshot") {
                render(message.snapshot);
            }
        } catch {
            return;
        }
    };
    events.onopen = () => {
        eventsConnected = true;
        clearInterval(fallbackPolling);
        fallbackPolling = undefined;
    };
    events.onerror = () => {
        eventsConnected = false;
        void refreshSnapshot();
        fallbackPolling ??= setInterval(() => void refreshSnapshot(), 2000);
    };
}

async function post(path, body, requestSnapshot = snapshot) {
    const previousRevision = requestSnapshot?.revision ?? -1;
    const requestBody = {
        ...body,
        expectedAppHostPath: String(requestSnapshot?.appHostPath ?? ""),
        expectedRevision: requestSnapshot?.revision,
    };
    if (path === "/api/confirm") {
        requestBody.expectedProposalGeneration = requestSnapshot?.proposalGeneration;
        requestBody.expectedProposalHash = requestSnapshot?.proposalHash;
    }
    const response = await fetch(path, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Aspireify-Token": apiToken,
        },
        body: JSON.stringify(requestBody),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        if (response.status === 409) {
            await refreshSnapshot();
        }
        throw new Error(payload.error ?? "The canvas action failed.");
    }
    if (
        !eventsConnected ||
        !(await waitForRevisionAfter(previousRevision, 250))
    ) {
        await refreshSnapshot();
    }
    return payload;
}

async function waitForRevisionAfter(revision, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if ((snapshot?.revision ?? -1) > revision) {
            return true;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 16));
    }
    return (snapshot?.revision ?? -1) > revision;
}

async function runBusy(control, action, onError) {
    const confirmationAction = control === elements.confirm;
    const blocksConfirmation = !confirmationAction;
    if (blocksConfirmation) {
        pendingMutations += 1;
        if (snapshot?.proposal) {
            renderConfirmation();
        }
    }
    elements.body.classList.add("is-busy");
    if (control) {
        control.disabled = true;
    }
    let succeeded = false;
    try {
        await action();
        succeeded = true;
        if (confirmationAction) {
            confirmationError = "";
        } else {
            mutationError = "";
        }
    } catch (error) {
        onError?.(error);
        const failureChannel = operationFailureChannel({
            confirmationAction,
            confirmed: Boolean(snapshot?.confirmed),
        });
        if (failureChannel === "mutation") {
            showInlineError(error);
        } else {
            showConfirmationError(error, failureChannel);
        }
    } finally {
        elements.body.classList.remove("is-busy");
        if (control) {
            if (control === elements.confirm) {
                renderConfirmation();
            } else {
                control.disabled = false;
            }
        }
        if (blocksConfirmation) {
            pendingMutations -= 1;
            if (snapshot?.proposal) {
                renderConfirmation();
            }
        }
    }
    return succeeded;
}

function historyChangeBlocked() {
    return (
        !snapshot?.proposalLoaded ||
        snapshot.proposalStale ||
        snapshot.confirmed ||
        pendingMutations > 0 ||
        fieldDrafts.size > 0
    );
}

async function applyHistoryChange(direction, control) {
    if (historyChangeBlocked() || !snapshot?.history?.[`can${direction === "undo" ? "Undo" : "Redo"}`]) {
        return;
    }
    let label = "";
    const changed = await runBusy(control, async () => {
        const result = await post(`/api/history/${direction}`, {});
        label = result.label ?? "";
    });
    if (changed) {
        elements.historyAnnouncement.textContent = `${
            direction === "undo" ? "Undid" : "Redid"
        } ${label || "proposal change"}.`;
    }
}

function handleHistoryShortcut(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
    }
    const active = document.activeElement;
    if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        active?.isContentEditable
    ) {
        return;
    }
    const key = event.key.toLowerCase();
    const redo = key === "y" || (key === "z" && event.shiftKey);
    if (key !== "z" && key !== "y") {
        return;
    }
    event.preventDefault();
    void applyHistoryChange(redo ? "redo" : "undo", redo ? elements.redo : elements.undo);
}

async function confirmSnapshot() {
    if (pendingMutations > 0) {
        return;
    }
    const requestSnapshot = snapshot;
    const originalLabel = elements.confirm.textContent;
    await runBusy(elements.confirm, async () => {
        elements.confirm.textContent = snapshot.confirmed ? "Notifying…" : "Confirming…";
        try {
            const result = await post("/api/confirm", {}, requestSnapshot);
            if (snapshot.appHostPath !== requestSnapshot.appHostPath) return;
            if (result.confirmed) {
                snapshot = {
                    ...snapshot,
                    confirmed: true,
                    confirmationDelivered: Boolean(result.delivered),
                };
                handoffError = result.delivered
                    ? ""
                    : result.error || "Chat could not be notified yet.";
                elements.actionFooter.hidden = snapshot.confirmationDelivered;
                elements.body.classList.add("is-confirmed");
                renderProposalIdentity();
                renderResourcePlan();
                renderNotProposedItems();
                renderStatus();
                renderConfirmation();
            }
        } catch (error) {
            if (snapshot.appHostPath !== requestSnapshot.appHostPath) return;
            elements.confirm.textContent = originalLabel;
            throw error;
        }
    });
}

async function retryProposalOrSnapshot() {
    if (snapshot?.proposalError && snapshot.discoveryLoaded) {
        elements.retry.disabled = true;
        try {
            await post("/api/proposal/request", {});
        } catch (error) {
            showProposalError(error?.message ?? error);
        } finally {
            elements.retry.disabled = false;
        }
        return;
    }
    await loadSnapshot();
}

function snapshotRevisionIsStale(nextSnapshot) {
    return (
        !firstRender &&
        nextSnapshot?.appHostPath === snapshot?.appHostPath &&
        Number.isInteger(nextSnapshot?.revision) &&
        Number.isInteger(snapshot?.revision) &&
        nextSnapshot.revision <= snapshot.revision
    );
}

function render(nextSnapshot) {
    if (snapshotRevisionIsStale(nextSnapshot)) {
        return;
    }
    const domainChanged =
        Boolean(snapshot) && nextSnapshot?.appHostPath !== snapshot?.appHostPath;
    const focusToken = domainChanged ? null : captureFocusToken();
    const draw = () => {
        if (snapshotRevisionIsStale(nextSnapshot)) {
            return;
        }
        expandedExternalDetails = new Set(
            domainChanged ? [] : [...document.querySelectorAll(".external-dependency-details[open]")]
                .map((details) => details.id),
        );
        unobserveDetailTextareas();
        mutationError = "";
        confirmationError = "";
        if (nextSnapshot?.confirmationDelivered) {
            handoffError = "";
        }
        if (domainChanged) {
            handoffError = "";
            fieldDrafts.clear();
            fieldOperations.clear();
            selectedResourceId = "";
            resourcePaneOpen = false;
            reviewWarningExpanded = false;
            topologyFit = true;
            topologyZoom = 1;
            pendingRemoval = undefined;
            connectionRowSequence = 0;
            for (const dialog of [
                elements.addResourceDialog,
                elements.connectionDialog,
                elements.removeDialog,
                elements.restartDialog,
            ]) {
                if (dialog.open) {
                    dialog.close();
                }
            }
        }
        snapshot = nextSnapshot;
        reconcileFieldDrafts();
        if (snapshot.proposalError) {
            showProposalError(snapshot.proposalError);
            firstRender = false;
            return;
        }
        if (!snapshot.proposalLoaded || snapshot.proposalStale) {
            showProposalPending();
            firstRender = false;
            return;
        }

        elements.body.classList.remove("is-loading", "is-busy");
        elements.body.classList.add("has-data");
        elements.skeleton.hidden = true;
        elements.error.hidden = true;
        elements.snapshot.hidden = false;
        elements.actionFooter.hidden =
            snapshot.confirmed && snapshot.confirmationDelivered;
        elements.apphostControl.hidden = !snapshot.apphostStyle;
        elements.body.classList.toggle("is-confirmed", snapshot.confirmed);
        updateAppHostValue();
        elements.planContent.hidden = false;
        renderProposalIdentity();
        renderResourcePlan();
        renderNotProposedItems();
        renderStatus();
        renderConfirmation();
        restoreFocusToken(focusToken);
        firstRender = false;
    };

    const prefersReducedMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
    ).matches;
    if (
        !firstRender &&
        !prefersReducedMotion &&
        typeof document.startViewTransition === "function" &&
        !activeViewTransition
    ) {
        activeViewTransition = document.startViewTransition(draw);
        void activeViewTransition.finished
            .catch(() => {})
            .finally(() => {
                activeViewTransition = undefined;
            });
    } else {
        draw();
    }
}

function renderResourcePlan() {
    const proposal = snapshot.proposal;
    const resources = proposal.resources.filter((resource) => resource.include);
    const edges = proposal.edges;
    const resourceIssues = proposalValidation().resourceIssues;
    elements.resourcePlanPanel.hidden = false;
    const hadTopologyFocus = elements.topologyNodes.contains(document.activeElement);
    const previousSelection = selectedResourceId;
    unobserveDetailTextareas();
    elements.planInspector.replaceChildren();
    elements.compactAddResource.hidden = snapshot.confirmed;
    const orderedResources = resourcesInOverviewOrder(resources);
    if (!orderedResources.some((resource) => resource.id === selectedResourceId)) {
        selectedResourceId = orderedResources[0]?.id ?? "";
    }
    if (!selectedResourceId) resourcePaneOpen = false;
    syncResourcePane();
    renderTopology(resources, edges, resourceIssues);
    if (resourcePaneOpen) {
        renderInspector(
            orderedResources.find((resource) => resource.id === selectedResourceId),
            topology.connections,
            resourceIssues,
        );
    }
    if (hadTopologyFocus && previousSelection !== selectedResourceId) {
        requestAnimationFrame(() => {
            if (selectedResourceId) {
                document.getElementById(overviewNodeId(selectedResourceId))?.focus();
            } else if (!snapshot.confirmed) {
                elements.compactAddResource.focus();
            }
        });
    }
}

function renderTopology(resources, edges, resourceIssues) {
    topology = projectTopology(resources, edges);
    elements.topologyNodes.replaceChildren();
    elements.topologySurface.hidden = resources.length === 0;
    elements.topologyNodes.style.gridTemplateColumns =
        topology.columnWidths.map((width) => `${width}px`).join(" ");
    elements.topologyState.hidden = resources.length > 0 && edges.length > 0;
    elements.topologyState.textContent = resources.length === 0
        ? "No resources are included. Add a resource to make this proposal confirmable."
        : "No connections in this proposal.";
    const peers = new Set();
    const activeId = activeResourceId();
    const counts = new Map(resources.map((resource) => [resource.id, { outgoing: 0, incoming: 0 }]));
    for (const connection of topology.connections) {
        counts.get(connection.fromId).outgoing++;
        counts.get(connection.toId).incoming++;
        if (connection.fromId === activeId) peers.add(connection.toId);
        if (connection.toId === activeId) peers.add(connection.fromId);
    }
    const buttons = new Map();
    const groups = new Map();
    const stack = [...topology.roots].reverse();
    while (stack.length) {
        const node = topology.nodes.get(stack.pop());
        const resource = node.resource;
        const focusable = resource.id === selectedResourceId;
        const selected = resource.id === activeId;
        const count = counts.get(resource.id);
        const drafts = [...fieldDrafts.values()].filter((draft) => draft.resourceId === resource.id);
        const invalidDraft = drafts.some((draft) => draft.status === "invalid" || draft.status === "error");
        const issues = resourceIssues[resource.id] ?? [];
        const item = createElement("li", {
            className: `topology-branch${node.children.length ? " has-children" : ""}`,
        });
        if (node.parentId === null) {
            item.style.gridColumn = String(node.column + 1);
            item.style.gridRow = `${node.row + 1} / span ${node.rowSpan}`;
        }
        const button = createElement("button", {
            className: `topology-node resource-${resourceKind(resource)}${selected ? " is-selected" : ""}${
                !selected && peers.has(resource.id) ? " is-connected" : ""
            }${issues.length || invalidDraft ? " has-issues" : ""}`,
            attrs: {
                id: overviewNodeId(resource.id),
                type: "button",
                "data-resource-id": resource.id,
                tabindex: focusable ? "0" : "-1",
                "aria-expanded": String(selected),
                "aria-controls": "plan-inspector",
                "aria-describedby": "topology-help",
                ...(!snapshot.confirmed && (topology.connections.length || resources.length > 1)
                    ? { "aria-keyshortcuts": "F2" } : {}),
            },
        });
        const marker = createElement("span", {
            className: "overview-kind-marker",
            attrs: { "aria-hidden": "true" },
        });
        const copy = createElement("span", { className: "topology-node-copy" });
        copy.append(createResourceTitleLine(resource));
        if (node.uncertain) {
            copy.append(createElement("span", { className: "muted", text: "Unplaced connection" }));
        } else if (node.disconnected) {
            copy.append(createElement("span", { className: "muted", text: "No connections" }));
        } else {
            copy.append(createElement("span", {
                className: "sr-only",
                text: `${count.outgoing} outgoing, ${count.incoming} incoming`,
            }));
        }
        if (drafts.length || issues.length || resource.edited) {
            copy.append(createElement("span", {
                className: invalidDraft || issues.length ? "overview-invalid" : "overview-edited",
                text: invalidDraft || issues.length ? "Needs attention" : drafts.length ? "Unsaved" : "Edited",
            }));
        }
        button.append(marker, copy);
        button.addEventListener("click", () => {
            if (resourcePaneOpen && selectedResourceId === resource.id) {
                closeResourcePane();
            } else {
                selectResource(resource.id, "activate");
            }
        });
        buttons.set(resource.id, button);
        item.append(button);
        (node.parentId === null ? elements.topologyNodes : groups.get(node.parentId)).append(item);
        if (node.children.length) {
            const group = createElement("ul", {
                className: "topology-children",
                attrs: { "aria-label": `Children of ${resource.name}` },
            });
            item.append(group);
            groups.set(resource.id, group);
            for (let index = node.children.length - 1; index >= 0; index--) {
                stack.push(node.children[index]);
            }
        }
    }
    renderTopologyConnections(buttons);
}

function activeResourceId() {
    return resourcePaneOpen ? selectedResourceId : "";
}

function syncResourcePane() {
    elements.planInspector.hidden = !resourcePaneOpen;
    elements.relationshipWorkspace.classList.toggle("pane-open", resourcePaneOpen);
    requestAnimationFrame(drawTopologyConnections);
}

function closeResourcePane() {
    if (!resourcePaneOpen) return;
    resourcePaneOpen = false;
    renderResourcePlan();
    requestAnimationFrame(() => {
        const node = selectedResourceId
            ? document.getElementById(overviewNodeId(selectedResourceId))
            : null;
        node?.focus({ preventScroll: true });
        node?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
}

function topologyRootColumn(resourceId) {
    let current = topology?.nodes.get(resourceId);
    while (current?.parentId != null) {
        current = topology.nodes.get(current.parentId);
    }
    return current?.column ?? 0;
}

function renderTopologyConnections(buttons) {
    topologyResizeObserver?.disconnect();
    for (const path of elements.topologyLines.querySelectorAll(".topology-edge")) {
        path.remove();
    }
    const ports = new Map();
    const entries = [];
    const lastColumn = Math.max(0, topology.columnWidths.length - 1);
    let hasTrailingGutter = false;
    for (const connection of topology.connections) {
        if (connection.edge.kind === "parent") continue;
        const fromColumn = topologyRootColumn(connection.fromId);
        const toColumn = topologyRootColumn(connection.toId);
        if (fromColumn === toColumn && fromColumn === lastColumn) {
            hasTrailingGutter = true;
        }
        const entry = { connection, fromColumn, toColumn, fromOffset: 0, toOffset: 0 };
        entries.push(entry);
        for (const [id, side] of [[connection.fromId, "fromOffset"], [connection.toId, "toOffset"]]) {
            if (!ports.has(id)) ports.set(id, []);
            ports.get(id).push({ entry, side });
        }
    }
    elements.topologyNodes.classList.toggle("has-trailing-gutter", hasTrailingGutter);
    for (const attachments of ports.values()) {
        attachments.forEach(({ entry, side }, index) => {
            entry[side] = (index - (attachments.length - 1) / 2) * 8;
        });
    }
    const paths = [];
    // Paint the selected resource's connections last so they sit above the rest.
    const activeId = activeResourceId();
    const isHighlighted = ({ connection }) =>
        Boolean(activeId) && (connection.fromId === activeId || connection.toId === activeId);
    entries.sort((left, right) => Number(isHighlighted(left)) - Number(isHighlighted(right)));
    for (const entry of entries) {
        const { connection, fromColumn, toColumn, fromOffset, toOffset } = entry;
        const highlighted = isHighlighted(entry);
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("class", `topology-edge topology-edge-${
            connection.edge.kind === "waitFor" ? "wait" : "reference"
        } ${highlighted ? "is-highlighted" : "is-muted"}`);
        path.setAttribute("marker-end", "url(#topology-arrow)");
        path.setAttribute("data-edge-id", connection.edge.id);
        path.setAttribute("data-from-id", connection.fromId);
        path.setAttribute("data-to-id", connection.toId);
        elements.topologyLines.append(path);
        paths.push({
            path,
            from: buttons.get(connection.fromId),
            to: buttons.get(connection.toId),
            fromColumn,
            toColumn,
            index: connection.index,
            fromOffset,
            toOffset,
        });
    }
    topologyDrawState = {
        paths,
        buttons,
        surface: elements.topologySurface,
        lines: elements.topologyLines,
    };
    if (typeof ResizeObserver === "function") {
        topologyResizeObserver ??= new ResizeObserver(() => requestAnimationFrame(drawTopologyConnections));
        topologyResizeObserver.observe(elements.topologyScroll);
        topologyResizeObserver.observe(elements.topologySurface);
        for (const button of buttons.values()) topologyResizeObserver.observe(button);
    }
    requestAnimationFrame(drawTopologyConnections);
}

function updateTopologyPanState() {
    const viewport = elements.topologyScroll;
    const maxScroll = Math.max(0, (viewport.scrollWidth ?? 0) - (viewport.clientWidth ?? 0));
    const scrollLeft = viewport.scrollLeft ?? 0;
    const overflows = maxScroll > 1;
    elements.topologyPan.hidden = !overflows;
    elements.panMapLeft.disabled = !overflows || scrollLeft <= 1;
    elements.panMapRight.disabled = !overflows || scrollLeft >= maxScroll - 1;
}

/*
 * Fit or zoom the map. The layout keeps its natural row spacing so edges stay
 * short; the viewport centers the result on its canvas.
 */
function applyTopologyZoom(surface) {
    const viewport = elements.topologyScroll;
    const scale = Number(surface.style.zoom) || 1;
    const rect = surface.getBoundingClientRect();
    const width = rect.width / scale;
    const height = rect.height / scale;
    if (!width || !height) return false;
    if (topologyFit) {
        const availableWidth = viewport.clientWidth || width + 2;
        const availableHeight = viewport.clientHeight || height + 2;
        topologyZoom = Math.min(
            1,
            Math.max(1, availableWidth - 2) / width,
            Math.max(1, availableHeight - 2) / height,
        );
    }
    surface.style.zoom = String(topologyZoom);
    return true;
}

function drawTopologyConnections() {
    if (!topologyDrawState?.surface.isConnected) return;
    const { surface, lines, paths, buttons } = topologyDrawState;
    if (!applyTopologyZoom(surface)) return;
    const scale = topologyZoom;
    const measure = (element) => {
        const rect = element.getBoundingClientRect();
        return Object.fromEntries(
            ["left", "right", "top", "bottom", "width", "height"].map((key) => [key, rect[key] / scale]),
        );
    };
    const bounds = measure(surface);
    if (!bounds.width || !bounds.height) return;
    lines.setAttribute("viewBox", `0 0 ${bounds.width} ${bounds.height}`);

    const columnRights = new Map();
    for (const [resourceId, button] of buttons) {
        const rect = measure(button);
        if (!rect.width || !rect.height) continue;
        const column = topologyRootColumn(resourceId);
        columnRights.set(column, Math.max(columnRights.get(column) ?? -Infinity, rect.right));
    }

    const measured = [];
    const sameColumnGroups = new Map();
    const clampShift = (size, value) => Math.max(5 - size / 2, Math.min(size / 2 - 5, value));
    for (const entry of paths) {
        const start = measure(entry.from);
        const end = measure(entry.to);
        if (!start.width || !start.height || !end.width || !end.height) continue;
        const item = { entry, start, end, routing: null };
        measured.push(item);
        const sameResource = entry.from === entry.to;
        const gutterRight = entry.fromColumn === entry.toColumn
            ? columnRights.get(entry.fromColumn) ?? null
            : null;
        if (sameResource) {
            item.routing = gutterRight != null ? { gutterRight } : null;
        } else if (!(start.right <= end.left || end.right <= start.left)) {
            const startY = (start.top + start.bottom) / 2 + clampShift(start.height, entry.fromOffset);
            const endY = (end.top + end.bottom) / 2 + clampShift(end.height, entry.toOffset);
            const key = entry.fromColumn === entry.toColumn
                ? `col:${entry.fromColumn}`
                : `x:${Math.round(Math.max(start.right, end.right))}`;
            if (!sameColumnGroups.has(key)) sameColumnGroups.set(key, []);
            sameColumnGroups.get(key).push({
                item,
                gutterRight,
                yMin: Math.min(startY, endY),
                yMax: Math.max(startY, endY),
                span: Math.abs(endY - startY),
                upward: endY < startY ? 1 : 0,
            });
        }
    }

    for (const group of sameColumnGroups.values()) {
        group.sort((left, right) =>
            left.span - right.span ||
            left.upward - right.upward ||
            left.yMin - right.yMin ||
            left.item.entry.index - right.item.entry.index,
        );
        const lanes = [];
        for (const candidate of group) {
            let lane = lanes.findIndex((intervals) =>
                intervals.every(([a, b]) => candidate.yMax + 4 < a || candidate.yMin - 4 > b),
            );
            if (lane === -1) {
                lane = lanes.length;
                lanes.push([]);
            }
            lanes[lane].push([candidate.yMin, candidate.yMax]);
            candidate.lane = lane;
        }
        const laneCount = lanes.length;
        for (const candidate of group) {
            candidate.item.routing = {
                gutterRight: candidate.gutterRight,
                lane: candidate.lane,
                laneCount,
            };
        }
    }

    for (const { entry, start, end, routing } of measured) {
        entry.path.setAttribute(
            "d",
            topologyConnectionPath(
                start,
                end,
                bounds,
                entry.fromOffset,
                entry.from === entry.to,
                entry.toOffset,
                routing,
            ),
        );
    }
    elements.mapZoom.textContent = `${Math.round(topologyZoom * 100)}%`;
    elements.fitMap.setAttribute("aria-pressed", String(topologyFit));
    elements.zoomMapOut.disabled = topologyZoom <= 0.1;
    elements.zoomMapIn.disabled = topologyZoom >= 2;
    if (topologyFit) {
        elements.topologyScroll.scrollLeft = 0;
        elements.topologyScroll.scrollTop = 0;
    }
    updateTopologyPanState();
}

function topologyConnectionPath(
    from,
    to,
    bounds,
    offset,
    sameResource = false,
    endOffset = offset,
    routing = null,
) {
    const x = (value) => value - bounds.left;
    const y = (value) => value - bounds.top;
    const shift = (size, value) => Math.max(5 - size / 2, Math.min(size / 2 - 5, value));
    if (sameResource) {
        const right = x(from.right);
        const loopRight = (routing?.gutterRight != null
            ? Math.max(right, x(routing.gutterRight))
            : right) + 52;
        const middle = y((from.top + from.bottom) / 2);
        return `M ${right} ${middle - 5} C ${loopRight} ${y(from.top) - 18}, ${
            loopRight
        } ${y(from.bottom) + 18}, ${right} ${middle + 5}`;
    }
    if (from.right <= to.left || to.right <= from.left) {
        const rightward = from.right <= to.left;
        const startX = x(rightward ? from.right : from.left);
        const endX = x(rightward ? to.left : to.right);
        const startY = y((from.top + from.bottom) / 2 + shift(from.height, offset));
        const endY = y((to.top + to.bottom) / 2 + shift(to.height, endOffset));
        const bend = Math.max(8, Math.abs(endX - startX) / 2) * (rightward ? 1 : -1);
        return `M ${startX} ${startY} C ${startX + bend} ${startY}, ${
            endX - bend
        } ${endY}, ${endX} ${endY}`;
    }
    // Route same-column edges (cycles or same-branch links) through the right gutter
    // so intermediate cards do not hide them.
    const startX = x(from.right);
    const endX = x(to.right);
    const startY = y((from.top + from.bottom) / 2 + shift(from.height, offset));
    const endY = y((to.top + to.bottom) / 2 + shift(to.height, endOffset));
    const baseRight = routing?.gutterRight != null
        ? Math.max(startX, endX, x(routing.gutterRight))
        : Math.max(startX, endX);
    let clearance;
    if (routing?.lane != null) {
        const laneCount = Math.max(1, routing.laneCount ?? routing.lane + 1);
        const step = laneCount > 1 ? Math.min(14, 52 / (laneCount - 1)) : 0;
        clearance = 28 + routing.lane * step;
    } else {
        const span = Math.abs(endY - startY);
        const spanLift = Math.min(20, span * 0.1);
        const directionLift = endY < startY ? 14 : 0;
        const offsetLift = Math.max(-6, Math.min(18, offset * 1.25));
        clearance = Math.max(24, Math.min(80, 28 + spanLift + directionLift + offsetLift));
    }
    const gutter = baseRight + clearance;
    return `M ${startX} ${startY} C ${gutter} ${startY}, ${gutter} ${endY}, ${endX} ${endY}`;
}

function unplacedEndpointLabel(edge, side, nodes) {
    const id = edge[`${side}Id`];
    if (id) {
        return nodes.get(id)?.resource.name ?? `${edge[side] || "(unnamed)"} (not found)`;
    }
    const found = [...nodes.values()].some(({ resource }) => resource.name === edge[side]);
    return found ? edge[side] : `${edge[side] || "(unnamed)"} (not found)`;
}

function handleTopologyKeydown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const resourceId = event.target.closest(".topology-node")?.dataset.resourceId;
    const node = topology?.nodes.get(resourceId);
    if (!node) return;
    const buttons = [...elements.topologyNodes.querySelectorAll(".topology-node")];
    const index = buttons.findIndex((button) => button.dataset.resourceId === resourceId);
    let targetId;
    if (event.key === "Escape" && resourcePaneOpen) {
        event.preventDefault();
        closeResourcePane();
        return;
    }
    switch (event.key) {
        case "ArrowDown": targetId = buttons[Math.min(index + 1, buttons.length - 1)].dataset.resourceId; break;
        case "ArrowUp": targetId = buttons[Math.max(index - 1, 0)].dataset.resourceId; break;
        case "Home": targetId = buttons[0].dataset.resourceId; break;
        case "End": targetId = buttons[buttons.length - 1].dataset.resourceId; break;
        case "ArrowRight":
            event.preventDefault();
            targetId = node.children[0];
            break;
        case "ArrowLeft":
            event.preventDefault();
            targetId = node.parentId;
            break;
        case "F2": {
            if (snapshot.confirmed) return;
            if (!resourcePaneOpen || selectedResourceId !== resourceId) {
                selectedResourceId = resourceId;
                resourcePaneOpen = true;
                renderResourcePlan();
            }
            const action = elements.planInspector.querySelector(".connection-chip") ??
                elements.planInspector.querySelector(".connection-add");
            if (!action || action.disabled || action.hidden) return;
            event.preventDefault();
            action.focus();
            return;
        }
        default:
            if (event.key.length !== 1) return;
            targetId = [...buttons.slice(index + 1), ...buttons.slice(0, index + 1)]
                .find((button) => topology.nodes.get(button.dataset.resourceId).resource.name
                    .toLowerCase().startsWith(event.key.toLowerCase()))?.dataset.resourceId;
            break;
    }
    if (!targetId) return;
    event.preventDefault();
    selectResource(targetId, "navigate");
}

function handleInspectorKeydown(event) {
    if (
        event.defaultPrevented ||
        event.key !== "Escape" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
    ) {
        return;
    }
    if ([...document.querySelectorAll("dialog")].some((dialog) => dialog.open)) {
        return;
    }
    if (!resourcePaneOpen) return;
    event.preventDefault();
    closeResourcePane();
}

const NOT_PROPOSED_TREATMENT_LABELS = {
    "not-modeled": "Not modeled",
    deferred: "Deferred",
    "not-assessed": "Not assessed",
    excluded: "Excluded mappings",
    "excluded-resource": "Excluded resource",
    removed: "Removed mappings",
    "excluded-removed": "Excluded or removed mappings",
};

function mappingStatus(mappings) {
    const removed = mappings.some((mapping) => mapping.removed);
    const excluded = mappings.some((mapping) => !mapping.removed);
    return removed && excluded ? "excluded-removed" : removed ? "removed" : "excluded";
}

function notProposedItems() {
    const services = Array.isArray(snapshot.notProposed) ? snapshot.notProposed : [];
    const externalDependencies = (snapshot.externalDependencies ?? [])
        .map((dependency) => ({
            ...dependency,
            resourceMappings: dependency.resourceMappings.filter((mapping) => !mapping.include),
        }))
        .filter((dependency) => dependency.treatment !== "mapped" || dependency.resourceMappings.length);
    return [
        ...services.map((entry) => ({ entry, external: false })),
        ...externalDependencies.map((entry) => ({ entry, external: true })),
        ...snapshot.proposal.resources
            .filter((resource) => !resource.include && !resource.serviceId && !resource.externalDependencyId)
            .map((resource) => ({
                entry: { ...resource, treatment: "excluded-resource" },
                resource: true,
                external: false,
            })),
    ].map((item, index) => ({
        ...item,
        treatment: item.external && item.entry.treatment === "mapped"
            ? mappingStatus(item.entry.resourceMappings)
            : NOT_PROPOSED_TREATMENT_LABELS[item.entry.treatment] ? item.entry.treatment : "not-assessed",
        targetId: `not-proposed-${item.external ? "external" : item.resource ? "resource" : "service"}-${domIdToken(item.entry.id ?? String(index))}`,
    }));
}

function renderNotProposedItems() {
    const items = notProposedItems();
    let section = document.getElementById("not-proposed-services");
    if (!section) {
        section = createElement("section", {
            className: "not-proposed review-warning-group",
            attrs: { id: "not-proposed-services", "aria-labelledby": "not-proposed-title" },
        });
        section.append(
            createElement("h3", { text: "Not in the proposed graph", attrs: { id: "not-proposed-title" } }),
            createElement("p", { className: "muted" }),
            createElement("ul", { className: "not-proposed-list" }),
        );
        elements.reviewWarningPanel.append(section);
    }
    section.hidden = items.length === 0;
    section.querySelector(":scope > p").textContent = items.some(
        ({ entry }) => entry.treatment === "not-assessed",
    )
        ? "Agent-supplied discovery, exclusion or deferral reasons, and excluded or removed resource mappings. Not assessed means the agent supplied no treatment."
        : "Agent-supplied discovery, exclusion or deferral reasons, and excluded or removed resource mappings. These reasons do not establish that a decision occurred in chat.";
    const list = section.querySelector(".not-proposed-list");
    list.replaceChildren(
        ...items.map(({ entry, external, targetId, treatment }) => {
            const item = createElement("li", {
                className: "not-proposed-item",
                attrs: { id: targetId, tabindex: "-1", "data-treatment": treatment },
            });
            const identity = createElement("div", { className: "not-proposed-identity" });
            identity.append(createElement("strong", { text: entry.name }));
            if (external) {
                identity.append(createElement("span", {
                    className: "external-dependency-kind muted",
                    text: `External: ${entry.type}`,
                }));
            }
            if (entry.path) {
                identity.append(createElement("code", { text: entry.path }));
            }
            if (entry.reason) {
                identity.append(
                    createElement("span", { className: "not-proposed-reason", text: `Agent-supplied reason: ${entry.reason}` }),
                );
            }
            if (entry.unresolved) {
                identity.append(
                    createElement("span", {
                        className: "not-proposed-unresolved",
                        text: `Agent-supplied unresolved issue: ${entry.unresolved}`,
                    }),
                );
            }
            if (external) {
                if (entry.resourceMappings.length) {
                    identity.append(createElement("span", {
                        className: "not-proposed-reason",
                        text: `Resource mappings: ${entry.resourceMappings.map((mapping) =>
                            `${mapping.name} (${mapping.type}; ${mapping.removed ? "removed" : "excluded"})`,
                        ).join(", ")}`,
                    }));
                }
                const details = renderExternalDependencyDetails(entry);
                if (details) {
                    identity.append(details);
                }
            }
            item.append(
                identity,
                createElement("span", {
                    className: "not-proposed-status",
                    text: NOT_PROPOSED_TREATMENT_LABELS[treatment],
                }),
            );
            return item;
        }),
    );
}

function resourcesInOverviewOrder(resources) {
    return RESOURCE_GROUPS.flatMap((definition) =>
        resources.filter((resource) => resourceRole(resource) === definition.id),
    );
}

function resourceRole(resource) {
    const service = serviceForResource(resource);
    if (service) {
        const serviceKind = classifyServiceKind(`${service.type} ${service.framework}`);
        if (["dotnet", "node", "python"].includes(serviceKind) || service.exposesHttp) {
            return "applications";
        }
        if (serviceKind === "cache") {
            return "data";
        }
    }
    const kind = resourceKind(resource);
    if (["database", "cache", "broker"].includes(kind)) {
        return "data";
    }
    if (["project", "frontend"].includes(kind)) {
        return "applications";
    }
    if (kind === "container") {
        return "infrastructure";
    }
    return "external";
}

function overviewNodeId(resourceId) {
    return `overview-node-${domIdToken(resourceId)}`;
}

function selectResource(resourceId, activation = "activate", focusInspector = false) {
    selectedResourceId = resourceId;
    if (activation === "activate") resourcePaneOpen = true;
    renderResourcePlan();
    requestAnimationFrame(() => {
        const reveal = { block: "nearest", inline: "nearest" };
        if (focusInspector) {
            elements.planInspector.scrollIntoView(reveal);
            elements.planInspector.querySelector("input")?.focus({ preventScroll: true });
            return;
        }
        const narrow = window.matchMedia("(max-width: 719px)").matches;
        const focusTarget = selectionFocusTarget({ narrow, activation });
        if (focusTarget === "inspector") {
            elements.planInspector.scrollIntoView(reveal);
            elements.planInspector.querySelector(".inspector-close")?.focus({
                preventScroll: true,
            });
            return;
        }
        const node = document.getElementById(overviewNodeId(resourceId));
        node?.focus({ preventScroll: true });
        node?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
}

function renderInspector(resource, edges, resourceIssues) {
    if (!resource) {
        elements.planInspector.append(
            createElement("div", {
                className: "empty-proposal",
                text: "Select a resource to review its details.",
            }),
        );
        return;
    }
    const service = serviceForResource(resource);
    const inspector = createElement("article", {
        className: `resource-inspector resource-${resourceKind(resource)}`,
    });
    const close = createElement("button", {
        className: "btn btn-quiet btn-sm inspector-close",
        attrs: {
            type: "button",
            "aria-label": "Close details",
            title: "Close details (Esc)",
        },
    });
    close.append(createIcon("close"));
    close.addEventListener("click", closeResourcePane);
    const header = createElement("div", { className: "inspector-header" });
    const identity = createElement("div", { className: "inspector-identity" });
    const title = createElement("h2");
    title.append(createResourceTitleLine(resource));
    identity.append(title);
    const mapping = renderSourceMapping(resource, service);
    if (mapping) {
        identity.append(mapping);
    }
    header.append(identity);
    if (!snapshot.confirmed) header.append(createResourceActions(resource));
    header.append(close);
    inspector.append(header);
    const issues = resourceIssues[resource.id] ?? [];
    if (issues.length) {
        inspector.append(renderResourceValidation(issues));
    }
    inspector.append(renderResourceFacts(resource, service));
    const relationships = relationshipsFor(resource, edges);
    const connectionSection = createElement("div", { className: "resource-connections" });
    connectionSection.append(createConnectionHeading(resource, true));
    if (!relationships.length) {
        connectionSection.append(
            createElement("span", {
                className: "resource-independent muted",
                text: "No direct connections",
            }),
        );
    } else {
        const chips = createElement("div", { className: "connection-chips" });
        for (const relationship of relationships) {
            chips.append(createConnectionChip(relationship));
        }
        connectionSection.append(chips);
    }
    inspector.append(connectionSection);
    elements.planInspector.append(inspector);
}

function captureFocusToken() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.id) {
        return null;
    }
    return {
        id: active.id,
        start:
            active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
                ? active.selectionStart
                : null,
        end:
            active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
                ? active.selectionEnd
                : null,
    };
}

function restoreFocusToken(token) {
    if (!token) {
        return;
    }
    requestAnimationFrame(() => {
        const target = document.getElementById(token.id);
        if (!(target instanceof HTMLElement)) {
            return;
        }
        target.focus({ preventScroll: true });
        if (
            (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
            token.start != null &&
            token.end != null
        ) {
            target.setSelectionRange(token.start, token.end);
        }
    });
}

function createResourceActions(resource) {
    const actions = createElement("div", { className: "compact-resource-actions" });
    actions.append(...createResourceActionButtons(resource));
    return actions;
}

function createResourceActionButtons(resource) {
    const buttons = [];
    const hasDrafts = [...fieldDrafts.values()].some(
        (draft) => draft.resourceId === resource.id,
    );
    if (resource.generated && (resource.edited || hasDrafts)) {
        const reset = createElement("button", {
            className: "btn btn-quiet btn-sm",
            text: "Reset fields",
            title: `Reset ${resource.name} fields to generated values`,
            attrs: { type: "button" },
        });
        reset.addEventListener("click", () => void resetEntireResource(resource, reset));
        buttons.push(reset);
    }
    buttons.push(createRemoveResourceButton(resource));
    return buttons;
}

async function resetEntireResource(resource, control) {
    const draftKeys = [...fieldDrafts.values()]
        .filter((draft) => draft.resourceId === resource.id)
        .map((draft) => fieldOperationKey(draft.resourceId, draft.field));
    const operationKeys = [
        ...new Set([...fieldOperations.keysForResource(resource.id), ...draftKeys]),
    ];
    for (const key of operationKeys) {
        fieldOperations.invalidate(key);
    }
    await Promise.all(operationKeys.map((key) => fieldOperations.settle(key)));
    const reset = await runBusy(control, async () => {
        await post("/api/proposal/resource/reset", { id: resource.id });
    });
    if (reset) {
        for (const [key, draft] of fieldDrafts) {
            if (draft.resourceId === resource.id) {
                fieldDrafts.delete(key);
            }
        }
        renderResourcePlan();
        renderConfirmation();
    }
}

function createRemoveResourceButton(resource) {
    const remove = createElement("button", {
        className: "btn btn-quiet btn-danger btn-sm resource-remove",
        text: "Remove",
        title: `Remove ${resource.name} from the proposal`,
        attrs: { type: "button", "aria-label": `Remove resource ${resource.name}` },
    });
    remove.hidden = snapshot.confirmed;
    remove.addEventListener("click", () => {
        openRemoveDialog({
            title: "Remove resource",
            detail: `Remove ${resource.name} from this AppHost proposal? Its connections will also be removed.`,
            action: (control) => deleteResourceById(resource.id, control),
        });
    });
    return remove;
}

function renderSourceMapping(resource, service) {
    const externalDependency = externalDependencyForResource(resource);
    if (!service && !externalDependency) {
        return null;
    }
    const mapping = createElement("p", { className: "resource-mapping muted" });
    mapping.append(
        createElement("span", {
            className: "resource-mapping-value",
            text: service ? service.name : `External: ${externalDependency.name}`,
        }),
        createElement("span", { className: "mapping-arrow", text: "→" }),
        createElement("span", { className: "resource-mapping-value", text: resource.name }),
    );
    return mapping;
}

function createResourceTitleLine(resource) {
    const line = createElement("span", {
        className: "resource-title-line",
        attrs: { "aria-label": `${resource.name}, ${resource.type}` },
    });
    line.append(
        createElement("span", { className: "resource-title-name", text: resource.name }),
        createElement("span", {
            className: "resource-type-badge",
            text: resource.type,
            title: `Aspire resource type: ${resource.type}`,
        }),
    );
    return line;
}

function renderResourceValidation(issues) {
    const validation = createElement("div", { className: "resource-validation" });
    const marker = createIcon("error", 14);
    marker.classList.add("resource-validation-icon");
    validation.append(
        marker,
        createElement("span", { text: issues.join(" ") }),
    );
    return validation;
}

function renderResourceFacts(resource, service) {
    const facts = createElement("dl", { className: "resource-facts" });
    appendEditableTextFact(facts, "Resource name", resource, "name", resource.name, {
        validate: (value) => resourceNameFieldIssues(value, resource.id),
    });
    appendEditableTypeFact(facts, resource);
    if (service?.framework) {
        appendFact(facts, "Framework", service.framework);
    }
    if (service) {
        appendFact(facts, "Exposes HTTP", service.exposesHttp ? "Yes" : "No");
    }
    const externalDependency = externalDependencyForResource(resource);
    if (externalDependency) {
        appendFact(facts, "Dependency type", externalDependency.type);
        appendExternalDependencyFacts(facts, externalDependency);
    }
    const path = servicePathForDisplay(service?.path);
    if (path) {
        appendPathFact(facts, resource, path);
    }
    appendEditableDetailFact(facts, resource);

    const dotnet = isDotNetType(resource.type);
    if (dotnet) {
        appendEditableDefaultsFact(facts, resource);
    }
    return facts;
}

function appendExternalDependencyFacts(list, dependency) {
    for (const [label, value, code] of [
        ["Purpose", dependency.purpose],
        ["Configuration keys", dependency.configurationKeys?.join(", "), true],
        ["Source", dependency.source, true],
        ["Lifecycle owner", dependency.lifecycleOwner],
        ["Endpoint selection", dependency.endpointSelection],
    ]) {
        if (value) {
            appendFact(list, label, value, code);
        }
    }
}

function renderExternalDependencyDetails(dependency, location = "outside") {
    const facts = createElement("dl", { className: "external-dependency-facts" });
    appendExternalDependencyFacts(facts, dependency);
    if (!facts.childElementCount) {
        return null;
    }
    const id = `external-details-${domIdToken(dependency.id)}-${domIdToken(location)}`;
    const details = createElement("details", {
        className: "external-dependency-details",
        attrs: { id },
    });
    details.open = expandedExternalDetails.has(id);
    details.append(createElement("summary", {
        text: "Dependency details",
        attrs: { id: `${id}-summary` },
    }), facts);
    return details;
}

function appendEditableTextFact(list, label, resource, field, value, options = {}) {
    const controlId = resourceControlId(resource, field);
    const draft = fieldDraft(resource, field);
    const input = createElement("input", {
        className: "inline-resource-input",
        attrs: {
            id: controlId,
            name: controlId,
            value,
            type: "text",
            "aria-label": `${label} for ${resource.name}`,
            spellcheck: "false",
        },
    });
    input.value = String(draft?.value ?? value);
    input.setCustomValidity(draft?.status === "invalid" ? draft.message : "");
    input.setAttribute("aria-invalid", String(draft?.status === "invalid"));
    input.disabled = snapshot.confirmed;
    input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            input.blur();
        }
    });
    const editor = createFieldEditor(resource, field, input);
    input.addEventListener("input", () => {
        const nextValue = input.value.trim();
        const issues =
            options.validate?.(nextValue) ??
            (nextValue || options.allowEmpty ? [] : [`Enter ${label.toLowerCase()}.`]);
        input.setCustomValidity(issues.join(" "));
        input.setAttribute("aria-invalid", String(issues.length > 0));
        setFieldDraft(resource, field, nextValue, issues.length ? "invalid" : "dirty", issues.join(" "));
        updateFieldEditor(resource, field, editor);
        renderConfirmation();
    });
    input.addEventListener("change", () => {
        const nextValue = input.value.trim();
        const issues =
            options.validate?.(nextValue) ??
            (nextValue || options.allowEmpty ? [] : [`Enter ${label.toLowerCase()}.`]);
        if (issues.length) {
            input.focus();
            return;
        }
        void saveFieldDraft(resource, field, nextValue, input, editor);
    });
    appendControlFact(list, label, editor.element, "", controlId);
}

function appendEditableDetailFact(list, resource) {
    const detailId = resourceControlId(resource, "detail");
    const draft = fieldDraft(resource, "detail");
    const textarea = createElement("textarea", {
        className: "inline-resource-input proposal-detail-input",
        attrs: {
            id: detailId,
            name: detailId,
            rows: "2",
            "aria-label": `Proposal detail for ${resource.name}`,
            spellcheck: "true",
        },
    });
    textarea.value = String(draft?.value ?? resource.detail ?? "");
    textarea.disabled = snapshot.confirmed;
    const editor = createFieldEditor(resource, "detail", textarea);
    textarea.addEventListener("input", () => {
        syncDetailTextareaHeight(textarea);
        setFieldDraft(resource, "detail", textarea.value, "dirty");
        updateFieldEditor(resource, "detail", editor);
        renderConfirmation();
    });
    textarea.addEventListener("change", () => {
        void saveFieldDraft(
            resource,
            "detail",
            textarea.value.trim(),
            textarea,
            editor,
        );
    });

    appendControlFact(list, "Proposal detail", editor.element, "is-detail", detailId);
    requestAnimationFrame(() => {
        if (textarea.isConnected) {
            syncDetailTextareaHeight(textarea);
            detailResizeObserver?.observe(textarea);
        }
    });
}

function syncDetailTextareaHeight(textarea) {
    textarea.style.height = "auto";
    const borderHeight = textarea.offsetHeight - textarea.clientHeight;
    textarea.style.height = `${Math.max(44, textarea.scrollHeight + borderHeight)}px`;
}

function resizeVisibleDetailTextareas(root = document) {
    requestAnimationFrame(() => {
        for (const textarea of root.querySelectorAll(".proposal-detail-input")) {
            if (textarea.offsetParent) {
                syncDetailTextareaHeight(textarea);
            }
        }
    });
}

function unobserveDetailTextareas() {
    if (!detailResizeObserver) {
        return;
    }
    for (const textarea of document.querySelectorAll(".proposal-detail-input")) {
        detailResizeObserver.unobserve(textarea);
    }
}

function appendEditableTypeFact(list, resource) {
    const controlId = resourceControlId(resource, "type");
    const draft = fieldDraft(resource, "type");
    const select = createElement("select", {
        className: "inline-resource-input",
        attrs: {
            id: controlId,
            name: controlId,
            "aria-label": `Aspire type for ${resource.name}`,
        },
    });
    const service = serviceForResource(resource);
    const values = [
        resource.type,
        resource.generated?.type,
        draft?.value,
        ...[...elements.addResourceType.options].map((option) => option.value),
    ].filter(
        (value, index, all) =>
            value &&
            all.indexOf(value) === index &&
            (value === resource.type ||
                (service
                    ? isCompatibleAspireResourceType(
                          service.type,
                          value,
                          service.framework,
                          resource.generated?.type,
                      )
                    : isCompatibleAspireResourceKind(resource.type, value))),
    );
    for (const value of values) {
        select.append(createElement("option", { text: value, attrs: { value } }));
    }
    select.value = String(draft?.value ?? resource.type);
    select.disabled = snapshot.confirmed;
    const editor = createFieldEditor(resource, "type", select);
    select.addEventListener("change", () => {
        setFieldDraft(resource, "type", select.value, "dirty");
        updateFieldEditor(resource, "type", editor);
        renderConfirmation();
        void saveFieldDraft(resource, "type", select.value, select, editor);
    });
    const wrapper = createElement("span", { className: "inline-select-wrap" });
    wrapper.append(
        select,
        createElement("span", {
            className: "inline-select-chevron",
            attrs: { "aria-hidden": "true" },
        }),
    );
    editor.control.replaceChildren(wrapper);
    appendControlFact(list, "Aspire type", editor.element, "", controlId);
}

function appendEditableDefaultsFact(list, resource) {
    const controlId = resourceControlId(resource, "service-defaults");
    const draft = fieldDraft(resource, "serviceDefaults");
    const control = createElement("label", { className: "inline-defaults-control" });
    const checkbox = createElement("input", {
        attrs: {
            id: controlId,
            name: controlId,
            type: "checkbox",
            "aria-label": `Service Defaults for ${resource.name}`,
        },
    });
    checkbox.checked = Boolean(draft?.value ?? resource.serviceDefaults);
    checkbox.disabled = snapshot.confirmed;
    control.append(
        checkbox,
        createElement("span", { text: checkbox.checked ? "Enabled" : "Disabled" }),
    );
    const editor = createFieldEditor(resource, "serviceDefaults", control);
    checkbox.addEventListener("change", () => {
        control.querySelector("span").textContent = checkbox.checked ? "Enabled" : "Disabled";
        setFieldDraft(resource, "serviceDefaults", checkbox.checked, "dirty");
        updateFieldEditor(resource, "serviceDefaults", editor);
        renderConfirmation();
        void saveFieldDraft(
            resource,
            "serviceDefaults",
            checkbox.checked,
            checkbox,
            editor,
        );
    });
    appendControlFact(list, "Service Defaults", editor.element, "", controlId);
}

function fieldDraftKey(resourceId, field) {
    return JSON.stringify([String(resourceId), String(field)]);
}

function fieldDraft(resource, field) {
    return fieldDrafts.get(fieldDraftKey(resource.id, field));
}

function valuesEqual(left, right) {
    return typeof left === "boolean" || typeof right === "boolean"
        ? Boolean(left) === Boolean(right)
        : String(left ?? "") === String(right ?? "");
}

function setFieldDraft(resource, field, value, status, message = "") {
    const key = fieldDraftKey(resource.id, field);
    if (valuesEqual(resource[field], value) && status !== "saving" && status !== "error") {
        fieldDrafts.delete(key);
        return undefined;
    }
    const draft = {
        resourceId: resource.id,
        resourceName: resource.name,
        field,
        value,
        status,
        message,
    };
    fieldDrafts.set(key, draft);
    return draft;
}

function clearFieldDraft(resource, field, expectedDraft) {
    const key = fieldDraftKey(resource.id, field);
    if (expectedDraft && fieldDrafts.get(key) !== expectedDraft) {
        return false;
    }
    return fieldDrafts.delete(key);
}

function reconcileFieldDrafts() {
    for (const [key, draft] of fieldDrafts) {
        const resource = snapshot?.proposal?.resources?.find(
            (candidate) => candidate.id === draft.resourceId,
        );
        if (!resource || (draft.status === "saving" && valuesEqual(resource[draft.field], draft.value))) {
            fieldDrafts.delete(key);
        }
    }
}

function fieldHasGeneratedOverride(resource, field) {
    return Boolean(resource.generated) &&
        !valuesEqual(resource[field], resource.generated[field]);
}

function createFieldEditor(resource, field, control) {
    const element = createElement("div", {
        className: "resource-field-editor",
        attrs: { "data-field": field },
    });
    const controlContainer = createElement("div", { className: "resource-field-control" });
    const meta = createElement("div", { className: "resource-field-meta" });
    const status = createElement("span", {
        className: "resource-field-status muted",
        attrs: { "aria-live": "polite" },
    });
    const reset = createElement("button", {
        className: "resource-field-reset",
        text: "Reset",
        attrs: {
            type: "button",
            "aria-label": `Reset ${field} for ${resource.name} to the generated value`,
        },
    });
    reset.addEventListener("click", () => {
        void resetResourceField(resource, field, control, { element, control: controlContainer, meta, status, reset });
    });
    controlContainer.append(control);
    meta.append(status, reset);
    element.append(controlContainer, meta);
    const editor = { element, control: controlContainer, meta, status, reset };
    updateFieldEditor(resource, field, editor);
    return editor;
}

function updateFieldEditor(resource, field, editor) {
    const draft = fieldDraft(resource, field);
    const labels = {
        dirty: "Unsaved",
        saving: "Saving…",
        invalid: draft?.message ? `Invalid · ${draft.message}` : "Invalid",
        error: draft?.message ? `Not saved · ${draft.message}` : "Not saved",
    };
    editor.status.textContent = draft ? labels[draft.status] ?? "" : "";
    editor.status.className = `resource-field-status${draft?.status ? ` is-${draft.status}` : " muted"}`;
    editor.reset.hidden =
        snapshot.confirmed ||
        (!draft && !fieldHasGeneratedOverride(resource, field));
    editor.meta.hidden = !editor.status.textContent && editor.reset.hidden;
}

async function saveFieldDraft(resource, field, value, control, editor) {
    const operationKey = fieldOperationKey(resource.id, field);
    if (valuesEqual(resource[field], value)) {
        clearFieldDraft(resource, field);
        updateFieldEditor(resource, field, editor);
        renderConfirmation();
        return true;
    }
    const savingDraft = setFieldDraft(resource, field, value, "saving");
    updateFieldEditor(resource, field, editor);
    renderConfirmation();
    let failure;
    const operationVersion = fieldOperations.begin(operationKey);
    const saveOperation = runBusy(
        control,
        async () => {
            await post("/api/proposal/resource", {
                id: resource.id,
                [field]: value,
            });
        },
        (error) => {
            failure = error;
        },
    );
    fieldOperations.track(operationKey, saveOperation);
    const saved = await saveOperation;
    if (!fieldOperations.isCurrent(operationKey, operationVersion)) {
        return saved;
    }
    if (saved) {
        clearFieldDraft(resource, field, savingDraft);
    } else if (fieldDraft(resource, field) === savingDraft) {
        setFieldDraft(
            resource,
            field,
            value,
            "error",
            failure?.message ?? String(failure ?? "The change could not be saved."),
        );
    }
    updateFieldEditor(resource, field, editor);
    renderConfirmation();
    return saved;
}

async function resetResourceField(resource, field, control, editor) {
    if (!resource.generated) {
        return;
    }
    const operationKey = fieldOperationKey(resource.id, field);
    const resetVersion = fieldOperations.invalidate(operationKey);
    const generatedValue = resource.generated[field];
    clearFieldDraft(resource, field);
    if (control instanceof HTMLInputElement && control.type === "checkbox") {
        control.checked = Boolean(generatedValue);
        control.closest("label")?.querySelector("span")?.replaceChildren(
            control.checked ? "Enabled" : "Disabled",
        );
    } else {
        control.value = String(generatedValue ?? "");
    }
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
        control.setCustomValidity("");
        control.setAttribute("aria-invalid", "false");
    }
    updateFieldEditor(resource, field, editor);
    renderConfirmation();
    await fieldOperations.settle(operationKey);
    if (!fieldOperations.isCurrent(operationKey, resetVersion)) {
        return;
    }
    const currentResource = snapshot.proposal.resources.find(
        (candidate) => candidate.id === resource.id,
    );
    if (!currentResource || valuesEqual(currentResource[field], generatedValue)) {
        renderResourcePlan();
        renderConfirmation();
        return;
    }
    const resetOperation = runBusy(editor.reset, async () => {
        await post("/api/proposal/resource", {
            id: resource.id,
            [field]: generatedValue,
        });
    });
    fieldOperations.track(operationKey, resetOperation);
    const reset = await resetOperation;
    if (!reset) {
        renderResourcePlan();
        renderConfirmation();
        return;
    }
    if (fieldOperations.isCurrent(operationKey, resetVersion)) {
        clearFieldDraft(resource, field);
        renderResourcePlan();
        renderConfirmation();
    }
}

function appendControlFact(list, label, control, className = "", controlId = "") {
    const row = createElement("div", {
        className: `resource-fact is-editable${className ? ` ${className}` : ""}`,
    });
    const term = createElement("dt");
    term.append(
        createElement(controlId ? "label" : "span", {
            text: label,
            attrs: controlId ? { for: controlId } : {},
        }),
    );
    const valueElement = createElement("dd");
    valueElement.append(control);
    row.append(term, valueElement);
    list.append(row);
}

function resourceControlId(resource, field) {
    return `resource-${domIdToken(resource.id)}-${field}`;
}

function domIdToken(value) {
    return Array.from(String(value), (character) =>
        character.codePointAt(0).toString(16).padStart(6, "0"),
    ).join("");
}

function appendFact(list, label, value, code = false) {
    const row = createElement("div", {
        className: `resource-fact${code ? " is-code" : ""}`,
    });
    const valueElement = createElement("dd", { title: value || "" });
    valueElement.append(
        createElement(code ? "code" : "span", {
            className: "resource-fact-value",
            text: value,
        }),
    );
    row.append(createElement("dt", { text: label }), valueElement);
    list.append(row);
}

function appendPathFact(list, resource, path) {
    const row = createElement("div", { className: "resource-fact is-code resource-fact-path" });
    const valueElement = createElement("dd", { title: path });
    valueElement.append(
        createElement("code", { className: "resource-fact-value", text: path }),
        createCopyPathButton(resource, path),
    );
    row.append(createElement("dt", { text: "Path" }), valueElement);
    list.append(row);
}

function createCopyPathButton(resource, path) {
    const defaultLabel = "Copy path";
    const button = createElement("button", {
        className: "btn btn-quiet btn-sm copy-path-button",
        text: defaultLabel,
        title: `Copy the file path for ${resource.name} so you can open it in your editor`,
        attrs: { type: "button" },
    });
    let resetTimer;
    button.addEventListener("click", async () => {
        window.clearTimeout(resetTimer);
        try {
            await navigator.clipboard.writeText(path);
            button.textContent = "Copied";
            button.classList.remove("is-copy-failed");
            button.classList.add("is-copy-confirmed");
        } catch {
            button.textContent = "Copy failed";
            button.classList.remove("is-copy-confirmed");
            button.classList.add("is-copy-failed");
        }
        resetTimer = window.setTimeout(() => {
            button.textContent = defaultLabel;
            button.classList.remove("is-copy-confirmed", "is-copy-failed");
        }, 1600);
    });
    return button;
}

function createConnectionHeading(resource, labeled = false) {
    const heading = createElement("div", { className: "connection-heading" });
    const add = createElement("button", {
        className: labeled
            ? "btn btn-outline btn-sm connection-add connection-add-labeled"
            : "btn btn-outline btn-icon add-icon-button connection-add",
        text: labeled ? "Add connection" : "",
        title: `Add connection for ${resource.name}`,
        attrs: {
            type: "button",
            "aria-label": `Add connection for ${resource.name}`,
        },
    });
    add.hidden = snapshot.confirmed;
    if (!labeled) {
        add.append(createIcon("add"));
    }
    add.disabled =
        snapshot.proposal.resources.filter((candidate) => candidate.include).length < 2;
    add.addEventListener("click", () => openConnectionDialog("", resource.name));
    heading.append(
        createElement("strong", { className: "connection-label", text: "Connections" }),
        add,
    );
    return heading;
}

function servicePathForDisplay(path) {
    const displayPath = String(path ?? "").trim();
    const normalizedSegments = displayPath
        .replace(/\\/g, "/")
        .split("/")
        .filter(Boolean);
    if (
        !/^[\\/]/.test(displayPath) &&
        normalizedSegments.length > 0 &&
        normalizedSegments.every((segment) => segment === ".")
    ) {
        return "";
    }
    return displayPath;
}

function relationshipsFor(resource, connections) {
    return connections.flatMap(({ edge, fromId, toId }) => {
        const from = topology.nodes.get(fromId).resource.name;
        const to = topology.nodes.get(toId).resource.name;
        if (fromId === resource.id) {
            return [{ edge, from, to, direction: "outgoing", peer: to }];
        }
        if (toId === resource.id) {
            return [{ edge, from, to, direction: "incoming", peer: from }];
        }
        return [];
    });
}

function relationshipText(relationship) {
    const labels = EDGE_LABELS[relationship.edge.kind] ?? {
        outgoing: relationship.edge.kind,
        incoming: relationship.edge.kind,
    };
    return `${labels[relationship.direction]} ${relationship.peer}`;
}

function relationshipClassName(relationship) {
    const tone = EDGE_LABELS[relationship.edge.kind]?.tone ?? "reference";
    return `connection-chip connection-${tone}`;
}

function connectionKindName(kind) {
    return (
        {
            reference: "reference",
            waitFor: "wait-for",
            parent: "parent",
        }[kind] ?? kind
    );
}

function createConnectionChip(relationship) {
    const editable = !snapshot.confirmed;
    const accessibleLabel = `${editable ? "Edit " : ""}${connectionKindName(
        relationship.edge.kind,
    )} connection from ${relationship.from} to ${relationship.to}`;
    const chip = createElement(editable ? "button" : "span", {
        className: relationshipClassName(relationship),
        title: accessibleLabel,
        attrs: {
            ...(editable ? { type: "button" } : {}),
            "aria-label": accessibleLabel,
        },
    });
    chip.append(createElement("span", { text: relationshipText(relationship) }));
    if (editable) {
        chip.append(createElement("span", {
            className: "connection-chip-affordance",
            text: "Edit",
            attrs: { "aria-hidden": "true" },
        }));
        chip.addEventListener("click", () => openConnectionDialog(relationship.edge.id));
    }
    return chip;
}

function renderProposalIdentity() {
    const generatedAt = new Date(snapshot.proposal.generatedAt);
    const generatedLabel = Number.isNaN(generatedAt.getTime())
        ? "Generation time not supplied"
        : `Generated ${generatedAt.toLocaleString([], {
              dateStyle: "medium",
              timeStyle: "short",
          })}`;
    elements.proposalStateCopy.textContent = snapshot.confirmed
        ? snapshot.confirmationDelivered
            ? "Proposal confirmed · Implementation continues in chat"
            : "Proposal confirmed · Notify chat to continue"
        : "Proposal ready for review";
    elements.proposalGeneratedAt.textContent = generatedLabel;
    elements.proposalGeneration.textContent = String(
        snapshot.confirmedGeneration ?? snapshot.proposalGeneration,
    );
    elements.proposalHash.textContent = shortHash(snapshot.proposalHash);
    elements.proposalHash.title = snapshot.proposalHash || "";
    elements.restartReview.hidden = !snapshot.confirmed;
    elements.restartReview.disabled = Boolean(snapshot.restartApproved) && !snapshot.restartNotificationPending;
    elements.restartReview.textContent = snapshot.restartNotificationPending
        ? "Retry new review notification"
        : snapshot.restartApproved
        ? "New review authorized"
        : "Start new review";
}

function shortHash(hash) {
    return hash ? hash.slice(0, 12) : "not available";
}

function renderStatus() {
    const resources = snapshot.proposal.resources ?? [];
    const includedResources = resources.filter((resource) => resource.include);
    const activeEdges = includedConnections(includedResources).length;
    if (snapshot.proposalError) {
        setStatusLine(snapshot.proposalError);
    } else if (snapshot.confirmed) {
        setStatusLine(
            snapshot.confirmationDelivered
                ? "Proposal confirmed"
                : "Proposal confirmed · Chat handoff pending",
        );
    } else {
        setStatusLine(`${
            includedResources.length
        } resource${includedResources.length === 1 ? "" : "s"} · ${activeEdges} connection${
            activeEdges === 1 ? "" : "s"
        }`);
    }
}

function renderConfirmation() {
    const issues = confirmationIssues();
    const resourceIssueCount = Object.keys(proposalValidation().resourceIssues).length;
    const unresolvedDrafts = [...fieldDrafts.values()];
    const nonResourceIssues = issues.filter((issue) => !issue.startsWith('Resource "'));
    elements.confirm.disabled = confirmationIsDisabled({
        proposalLoaded: snapshot.proposalLoaded,
        proposalStale: snapshot.proposalStale,
        issueCount: issues.length,
        confirmed: snapshot.confirmed,
        confirmationDelivered: snapshot.confirmationDelivered,
        pendingMutations,
        mutationError,
    });
    const handoffPending = snapshot.confirmed && !snapshot.confirmationDelivered;
    elements.confirm.textContent = handoffPending
        ? "Notify chat"
        : snapshot.confirmed
          ? "Confirmed"
          : "Confirm";
    const hasBlockingMessage = Boolean(mutationError || issues.length);
    const hasFooterMessage = hasBlockingMessage || Boolean(confirmationError) || handoffPending;
    elements.confirmSummary.hidden = hasFooterMessage || snapshot.confirmed;
    elements.confirmSummary.textContent = hasFooterMessage
        ? ""
        : confirmationSummaryText();
    elements.footerNote.hidden = !hasFooterMessage;
    elements.footerNote.textContent = handoffPending
        ? handoffError || "Confirmation is saved. Notify chat to continue."
        : mutationError
        ? mutationError
        : confirmationError
          ? confirmationError
        : unresolvedDrafts.length
            ? `${unresolvedDrafts.length} edit${unresolvedDrafts.length === 1 ? "" : "s"} must be saved or reset before confirmation.`
          : resourceIssueCount
            ? `${resourceIssueCount} resource${resourceIssueCount === 1 ? "" : "s"} need attention before confirmation.${
                  nonResourceIssues.length ? ` ${nonResourceIssues.join(" ")}` : ""
              }`
            : (issues[0] ?? "");
    renderHistoryControls();
    renderReviewWarning();
    if (elements.connectionDialog.open) validateConnectionChoice();
}

function renderReviewWarning() {
    const validation = proposalValidation();
    const nodes = topology?.nodes ?? new Map();
    const unplaced = topology?.unplaced ?? [];
    const placementBlockers = snapshot.confirmed ? [] : unplaced.filter(({ reason }) =>
        reason === "multiple-parents" || reason === "parent-cycle");
    const placementReviews = unplaced.filter((entry) => !placementBlockers.includes(entry));
    const parentMessage = /^(Has more than one parent|Parent connections form a cycle)/;
    const blockers = [];
    const omissions = [];
    const describeEdge = (edge) => `${unplacedEndpointLabel(edge, "from", nodes)} → ${relationshipText({
        edge,
        direction: "outgoing",
        peer: unplacedEndpointLabel(edge, "to", nodes),
    })}`;
    if (!snapshot.confirmed) {
        for (const resource of snapshot.proposal.resources.filter((resource) => resource.include)) {
            const messages = (validation.resourceIssues[resource.id] ?? []).filter((message) =>
                !placementBlockers.length || !parentMessage.test(message));
            if (messages.length) {
                blockers.push({
                    title: resource.name || resource.id,
                    detail: messages.join(" "),
                    resourceId: resource.id,
                });
            }
        }
        for (const issue of validation.issues.filter((issue) => !issue.startsWith('Resource "'))) {
            if (placementBlockers.length && parentMessage.test(issue)) continue;
            blockers.push({ title: issue });
        }
        for (const draft of fieldDrafts.values()) {
            blockers.push({
                title: draft.resourceName,
                detail: `Save or reset the ${draft.field} edit.`,
                resourceId: draft.resourceId,
            });
        }
        if (mutationError) blockers.push({ title: mutationError });
        for (const { edge, reason } of placementBlockers) {
            blockers.push({
                title: describeEdge(edge),
                detail: `${reason === "parent-cycle"
                    ? "These parent connections form a cycle, so nesting is not possible."
                    : `${unplacedEndpointLabel(edge, "from", nodes)} has more than one parent.`
                } Remove this connection, or edit it to “references” or “waits for”.`,
                edgeId: edge.id,
                removable: true,
            });
        }
    }
    for (const { edge, reason } of placementReviews) {
        omissions.push({
            title: describeEdge(edge),
            detail: {
                ambiguous: "Ambiguous endpoint; resource names must be unique.",
                missing: snapshot.confirmed
                    ? "Endpoint not found or excluded; not included in the confirmed proposal."
                    : "Endpoint not found or excluded; omitted on confirmation unless repaired.",
                "multiple-parents": "Resource has multiple parents; nesting is ambiguous.",
                "parent-cycle": "Parent relationships form a cycle; nesting is not possible.",
            }[reason],
            edgeId: edge.id,
        });
    }
    const outsideGraph = notProposedItems().length;
    const count = blockers.length + omissions.length + outsideGraph;
    elements.reviewWarning.hidden = count === 0;
    elements.reviewWarning.classList.toggle("has-blockers", blockers.length > 0);
    elements.reviewWarningSummary.textContent = blockers.length
        ? "Some items need attention before you can confirm."
        : snapshot.confirmed
          ? "Some items aren't included in the confirmed proposal."
          : "Some items aren't shown on the map.";
    for (const [container, items, heading, note] of [
        [elements.attentionBlockers, blockers, "Needs attention before you confirm", ""],
        [
            elements.attentionOmissions,
            omissions,
            snapshot.confirmed ? "Connections not in the confirmed proposal" : "Connections not on the map",
            snapshot.confirmed ? "" : "These don't block confirmation, but they won't be in the confirmed graph as they stand.",
        ],
    ]) {
        container.replaceChildren();
        container.hidden = items.length === 0;
        if (!items.length) continue;
        container.append(createElement("h3", { text: heading }));
        if (note) container.append(createElement("p", { className: "muted", text: note }));
        const list = createElement("ul", { className: "review-warning-list" });
        for (const item of items) {
            const row = createElement("li", {
                className: "review-warning-item",
                attrs: item.edgeId
                    ? { id: `unplaced-${domIdToken(item.edgeId)}`, tabindex: "-1" }
                    : {},
            });
            const copy = createElement("span", { className: "review-warning-copy" });
            copy.append(createElement("span", { className: "review-warning-title", text: item.title }));
            if (item.detail) {
                copy.append(createElement("span", { className: "muted", text: item.detail }));
            }
            row.append(copy);
            if (item.edgeId && !snapshot.confirmed) {
                const edit = createElement("button", {
                    className: "btn btn-outline btn-sm",
                    text: "Edit",
                    attrs: {
                        id: `review-edit-${domIdToken(item.edgeId)}`,
                        type: "button",
                        "aria-label": `Edit connection: ${item.title}`,
                    },
                });
                edit.addEventListener("click", () => openConnectionDialog(item.edgeId));
                row.append(edit);
                if (item.removable) {
                    const remove = createElement("button", {
                        className: "btn btn-outline btn-sm",
                        text: "Remove",
                        attrs: {
                            id: `review-remove-${domIdToken(item.edgeId)}`,
                            type: "button",
                            "aria-label": `Remove connection: ${item.title}`,
                        },
                    });
                    remove.addEventListener("click", () => confirmRemoveConnection(item.edgeId));
                    row.append(remove);
                }
            } else if (item.resourceId) {
                const show = createElement("button", {
                    className: "btn btn-outline btn-sm",
                    text: "Show",
                    attrs: { type: "button", "aria-label": `Show ${item.title}` },
                });
                show.addEventListener("click", () => selectResource(item.resourceId, "activate", true));
                row.append(show);
            }
            list.append(row);
        }
        container.append(list);
    }
    syncReviewWarningExpanded();
}

function syncReviewWarningExpanded() {
    elements.reviewWarningPanel.hidden = !reviewWarningExpanded;
    elements.reviewWarningToggle.setAttribute("aria-expanded", String(reviewWarningExpanded));
}

function confirmationSummaryText() {
    const resources = snapshot.proposal.resources.filter((resource) => resource.include);
    const connections = includedConnections(resources);
    return `Confirm ${resources.length} resource${
        resources.length === 1 ? "" : "s"
    } and ${connections.length} connection${
        connections.length === 1 ? "" : "s"
    } for ${appHostPathForDisplay(snapshot.appHostPath)}. Wiring continues in chat; nothing starts here.`;
}

function includedConnections(resources) {
    const ids = new Set(resources.map((resource) => resource.id));
    const names = new Set(resources.map((resource) => resource.name));
    return snapshot.proposal.edges.filter(
        (edge) =>
            (edge.fromId ? ids.has(edge.fromId) : names.has(edge.from)) &&
            (edge.toId ? ids.has(edge.toId) : names.has(edge.to)),
    );
}

function renderHistoryControls() {
    const blocked = historyChangeBlocked();
    const history = snapshot?.history ?? {};
    elements.undo.disabled = blocked || !history.canUndo;
    elements.redo.disabled = blocked || !history.canRedo;
    elements.undo.title = history.canUndo
        ? `Undo ${history.undoLabel || "proposal change"}`
        : "Nothing to undo";
    elements.redo.title = history.canRedo
        ? `Redo ${history.redoLabel || "proposal change"}`
        : "Nothing to redo";
}

function confirmationIssues() {
    if (!snapshot.proposalLoaded || snapshot.proposalStale) {
        return [];
    }
    const draftIssues = [...fieldDrafts.values()].map((draft) =>
        draft.status === "invalid"
            ? `${draft.resourceName} has an invalid ${draft.field} edit.`
            : `${draft.resourceName} has an unsaved ${draft.field} edit.`,
    );
    return [...new Set([...proposalValidation().issues, ...draftIssues])];
}

function proposalValidation() {
    if (
        snapshot.validation &&
        Array.isArray(snapshot.validation.issues) &&
        snapshot.validation.resourceIssues
    ) {
        return snapshot.validation;
    }

    return {
        issues: ["Proposal validation is unavailable. Refresh the snapshot before confirmation."],
        resourceIssues: {},
    };
}

function resourceNameIssues(value) {
    const name = String(value ?? "").trim();
    const issues = [];
    if (!name) {
        return ["Enter a resource name."];
    }
    if (name.length > 64) {
        issues.push(`Use at most 64 characters; this name has ${name.length}.`);
    }
    if (!/^[A-Za-z]/.test(name)) {
        issues.push("Start with a letter.");
    }
    if (/[^A-Za-z0-9-]/.test(name)) {
        issues.push("Use only letters, digits, and hyphens.");
    }
    if (name.endsWith("-")) {
        issues.push("Do not end with a hyphen.");
    }
    if (name.includes("--")) {
        issues.push("Do not use consecutive hyphens.");
    }
    return issues;
}

function resourceNameFieldIssues(value, resourceId) {
    const name = String(value ?? "").trim();
    const issues = resourceNameIssues(name);
    const duplicate = snapshot?.proposal?.resources?.find(
        (resource) =>
            resource.id !== resourceId &&
            String(fieldDraft(resource, "name")?.value ?? resource.name)
                .trim()
                .toLowerCase() === name.toLowerCase(),
    );
    if (name && duplicate) {
        issues.push(`The name "${name}" is already used by another resource.`);
    }
    return issues;
}

function validateResourceNameField(input, resourceId, errorElement, report = false) {
    const issues = resourceNameFieldIssues(input.value, resourceId);
    const message = issues.join(" ");
    input.setCustomValidity(message);
    input.setAttribute("aria-invalid", String(issues.length > 0));
    errorElement.textContent = message;
    errorElement.hidden = issues.length === 0;
    if (report && issues.length > 0) {
        input.focus();
    }
    return issues.length === 0;
}

async function deleteResourceById(id, control, onDeleted) {
    return await runBusy(control, async () => {
        await post("/api/proposal/resource/delete", { id });
        onDeleted?.();
    });
}

function openRemoveDialog({ title, detail, action }) {
    clearDialogError(elements.removeDialogError);
    elements.removeDialogTitle.textContent = title;
    elements.removeDialogDetail.textContent = detail;
    pendingRemoval = action;
    elements.removeDialog.showModal();
    elements.removeDialog.querySelector(".dialog-actions [data-close-dialog]")?.focus();
}

async function executeRemoval(event) {
    event.preventDefault();
    if (!pendingRemoval) {
        return;
    }
    const removed = await pendingRemoval(elements.confirmRemove);
    if (removed) {
        pendingRemoval = undefined;
        elements.removeDialog.close();
    }
}

function openAddResourceDialog(groupId) {
    if (snapshot.confirmed) {
        return;
    }
    const definition =
        groupId === "all"
            ? {
                  id: "all",
                  addTitle: "Add resource",
                  addDescription: "Add another resource to this AppHost proposal.",
              }
            : RESOURCE_GROUPS.find((candidate) => candidate.id === groupId);
    if (!definition) {
        return;
    }
    elements.addResourceForm.reset();
    clearDialogError(elements.addResourceDialogError);
    elements.addResourceName.setCustomValidity("");
    elements.addResourceType.setCustomValidity("");
    elements.addResourceName.setAttribute("aria-invalid", "false");
    elements.addResourceGroup.value = groupId;
    elements.addResourceDialogTitle.textContent = definition.addTitle;
    elements.addResourceDialogDetail.textContent = definition.addDescription;
    filterResourceTypeOptions(elements.addResourceType, groupId);
    const firstOption = [...elements.addResourceType.options].find((option) => !option.disabled);
    elements.addResourceType.value =
        suggestedResourceType(elements.addResourceGroup.value) ?? firstOption?.value ?? "";
    elements.addResourceDefaults.checked =
        elements.addResourceType.value === ".NET project";
    syncDefaultsField(
        elements.addResourceType,
        elements.addDefaultsField,
        elements.addResourceDefaults,
        false,
    );
    resetAddResourceConnections();
    elements.addResourceDialog.showModal();
    elements.addResourceName.focus();
}

async function addResource(event) {
    event.preventDefault();
    if (!elements.addResourceType.value) {
        elements.addResourceType.setCustomValidity("Choose a resource type.");
        elements.addResourceDialogError.textContent = "Choose a resource type.";
        elements.addResourceDialogError.hidden = false;
        elements.addResourceType.focus();
        return;
    }
    if (
        !validateResourceNameField(
            elements.addResourceName,
            "",
            elements.addResourceDialogError,
            true,
        )
    ) {
        return;
    }
    await runBusy(event.submitter, async () => {
        await post("/api/proposal/resource/add", {
            name: elements.addResourceName.value,
            type: elements.addResourceType.value,
            detail: elements.addResourceDetail.value,
            serviceDefaults: elements.addResourceDefaults.checked,
            connections: [...elements.addResourceConnections.querySelectorAll(".add-connection-row")].map(
                (row) => ({
                    direction: row.querySelector("[data-add-connection-direction]").value,
                    kind: row.querySelector("[data-add-connection-kind]").value,
                    target: row.querySelector("[data-add-connection-target]").value,
                }),
            ),
        });
        elements.addResourceDialog.close();
    });
}

function resetAddResourceConnections() {
    elements.addResourceConnections.replaceChildren();
    const resources = snapshot.proposal.resources.filter((resource) => resource.include);
    elements.addResourceConnectionRow.disabled = resources.length === 0;
    elements.addResourceConnections.append(
        createElement("span", {
            className: "dialog-connection-empty muted",
            text:
                resources.length === 0
                    ? "Add another resource before creating a connection."
                    : "No connections yet.",
        }),
    );
}

function addResourceConnectionRow() {
    const resources = snapshot.proposal.resources.filter((resource) => resource.include);
    if (resources.length === 0) {
        return;
    }
    elements.addResourceConnections.querySelector(".dialog-connection-empty")?.remove();
    const rowId = `add-resource-connection-${++connectionRowSequence}`;
    const row = createElement("div", { className: "add-connection-row" });
    const direction = createElement("select", {
        attrs: {
            id: `${rowId}-direction`,
            name: `${rowId}-direction`,
            "aria-label": "Connection direction",
            "data-add-connection-direction": "",
        },
    });
    direction.append(
        createElement("option", {
            text: "From new resource",
            attrs: { value: "outgoing" },
        }),
        createElement("option", {
            text: "To new resource",
            attrs: { value: "incoming" },
        }),
    );
    const kind = createElement("select", {
        attrs: {
            id: `${rowId}-kind`,
            name: `${rowId}-kind`,
            "aria-label": "Connection relationship",
            "data-add-connection-kind": "",
        },
    });
    kind.append(
        createElement("option", { text: "references", attrs: { value: "reference" } }),
        createElement("option", { text: "waits for", attrs: { value: "waitFor" } }),
        createElement("option", { text: "child of", attrs: { value: "parent" } }),
    );
    const target = createElement("select", {
        attrs: {
            id: `${rowId}-target`,
            name: `${rowId}-target`,
            "aria-label": "Connected resource",
            "data-add-connection-target": "",
        },
    });
    fillResourceSelect(target, resources);
    const remove = createElement("button", {
        className: "btn btn-quiet btn-icon add-connection-remove",
        title: "Remove connection",
        attrs: { type: "button", "aria-label": "Remove connection" },
    });
    remove.append(createIcon("close"));
    remove.addEventListener("click", () => {
        row.remove();
        if (!elements.addResourceConnections.children.length) {
            resetAddResourceConnections();
        }
    });
    row.append(direction, kind, target, remove);
    elements.addResourceConnections.append(row);
}

function openConnectionDialog(edgeId = "", initialFrom = "") {
    if (snapshot.confirmed) {
        return;
    }
    const edge = snapshot.proposal.edges.find((candidate) => candidate.id === edgeId);
    const resources = snapshot.proposal.resources.filter((resource) => resource.include);
    if (!edge && resources.length < 2) {
        showInlineError(new Error("Include at least two resources before adding a connection."));
        return;
    }
    const unplacedEntry = edge && topology?.unplaced.find((entry) => entry.edge.id === edge.id);
    const parentConflict = unplacedEntry?.reason === "multiple-parents" ||
        unplacedEntry?.reason === "parent-cycle";
    // Unresolvable endpoints must be chosen again; parent conflicts resolve fine.
    connectionRequiresExplicitEndpoints = Boolean(unplacedEntry && !parentConflict);
    const placed = edge && topology?.connections.find((entry) => entry.edge.id === edge.id);
    const from = placed ? topology.nodes.get(placed.fromId).resource.name
        : parentConflict ? unplacedEndpointLabel(edge, "from", topology.nodes)
        : edge?.from;
    const to = placed ? topology.nodes.get(placed.toId).resource.name
        : parentConflict ? unplacedEndpointLabel(edge, "to", topology.nodes)
        : edge?.to;
    const choices = connectionResources();
    clearDialogError(elements.connectionDialogError);
    fillResourceSelect(elements.connectionFrom, choices, connectionRequiresExplicitEndpoints);
    elements.connectionId.value = edge?.id ?? "";
    elements.connectionDialogTitle.textContent = edge ? "Edit connection" : "Add connection";
    elements.connectionFrom.value = connectionRequiresExplicitEndpoints
        ? ""
        : from ??
          (resources.some((resource) => resource.name === initialFrom)
              ? initialFrom
              : resources[0].name);
    syncConnectionTargets(connectionRequiresExplicitEndpoints ? "" : to ?? resources[1]?.name ?? "");
    elements.connectionKind.value = edge?.kind ?? "reference";
    elements.resetConnection.hidden = !edge?.generated || !edge.edited;
    elements.deleteConnection.hidden = !edge;
    elements.connectionPlacementHelp.hidden = !unplacedEntry;
    elements.connectionPlacementHelp.textContent = !unplacedEntry ? ""
        : unplacedEntry.reason === "parent-cycle"
          ? "This connection is part of a parent cycle. Remove it, or change the relationship to “references” or “waits for”."
          : unplacedEntry.reason === "multiple-parents"
            ? `${from} has more than one parent. Remove this connection, or change the relationship to “references” or “waits for”.`
            : "Choose both endpoints explicitly, or remove this connection. Include two resources with unique names before saving.";
    elements.connectionDialog.showModal();
    validateConnectionChoice();
    elements.connectionFrom.focus();
}

async function resetConnection() {
    const id = elements.connectionId.value;
    if (!id) {
        return;
    }
    const reset = await runBusy(elements.resetConnection, async () => {
        await post("/api/proposal/edge/reset", { id });
    });
    if (reset) {
        elements.connectionDialog.close();
    }
}

async function saveConnection(event) {
    event.preventDefault();
    if (!validateConnectionChoice()) return;
    const id = elements.connectionId.value;
    const path = id ? "/api/proposal/edge" : "/api/proposal/edge/add";
    await runBusy(event.submitter, async () => {
        await post(path, {
            id,
            from: elements.connectionFrom.value,
            kind: elements.connectionKind.value,
            to: elements.connectionTo.value,
        });
        elements.connectionDialog.close();
    });
}

function connectionResources() {
    const resources = snapshot.proposal.resources.filter((resource) => resource.include);
    if (!connectionRequiresExplicitEndpoints) return resources;
    const counts = new Map();
    for (const resource of resources) {
        counts.set(resource.name, (counts.get(resource.name) ?? 0) + 1);
    }
    return resources.filter((resource) => counts.get(resource.name) === 1);
}

function syncConnectionTargets(preferredTarget = elements.connectionTo.value) {
    const targets = connectionResources().filter(
        (resource) => resource.name !== elements.connectionFrom.value,
    );
    fillResourceSelect(elements.connectionTo, targets, connectionRequiresExplicitEndpoints);
    elements.connectionTo.value = targets.some((resource) => resource.name === preferredTarget)
        ? preferredTarget
        : connectionRequiresExplicitEndpoints ? "" : (targets[0]?.name ?? "");
    elements.connectionTo.setCustomValidity("");
    validateConnectionChoice();
}

function validateConnectionChoice() {
    const from = elements.connectionFrom.value.trim().toLowerCase();
    const to = elements.connectionTo.value.trim().toLowerCase();
    const duplicate = snapshot.proposal.edges.some((edge) =>
        edge.id !== elements.connectionId.value &&
        edge.from.toLowerCase() === from && edge.to.toLowerCase() === to &&
        edge.kind === elements.connectionKind.value,
    );
    const error = !from || !to ? "Choose both connection endpoints before saving."
        : from === to ? "Choose a different target resource."
        : duplicate ? "This connection already exists. Choose a different target or connection kind."
        : "";
    elements.connectionValidation.textContent = error;
    elements.connectionValidation.hidden = !error;
    elements.saveConnection.disabled = Boolean(error) || pendingMutations > 0 || snapshot.confirmed;
    return !error;
}

function requestDeleteConnection() {
    confirmRemoveConnection(elements.connectionId.value);
}

function confirmRemoveConnection(edgeId) {
    const edge = snapshot.proposal.edges.find((candidate) => candidate.id === edgeId);
    if (!edge) {
        return;
    }
    const nodes = topology?.nodes ?? new Map();
    openRemoveDialog({
        title: "Remove connection",
        detail: `Remove the connection from ${unplacedEndpointLabel(edge, "from", nodes)} to ${
            unplacedEndpointLabel(edge, "to", nodes)}?`,
        action: async (control) => {
            const removed = await runBusy(control, async () => {
                await post("/api/proposal/edge/delete", { id: edge.id });
            });
            if (removed) {
                elements.connectionDialog.close();
                // The control that opened this flow may be gone after the re-render.
                requestAnimationFrame(() => {
                    const active = document.activeElement;
                    if (active && active !== document.body && active.isConnected !== false) return;
                    (elements.reviewWarning.hidden
                        ? elements.topologyScroll
                        : elements.reviewWarningToggle).focus();
                });
            }
            return removed;
        },
    });
}

function fillResourceSelect(select, resources, requireChoice = false) {
    select.replaceChildren();
    if (requireChoice) {
        select.append(createElement("option", {
            text: "Choose a resource",
            attrs: { value: "", disabled: "" },
        }));
    }
    for (const resource of resources) {
        select.append(
            createElement("option", { text: resource.name, attrs: { value: resource.name } }),
        );
    }
}

function serviceForResource(resource) {
    return snapshot.services.find((service) => service.id === resource.serviceId);
}

function externalDependencyForResource(resource) {
    return (snapshot.externalDependencies ?? []).find(
        (dependency) => dependency.id === resource.externalDependencyId,
    );
}

function resourceKind(resource) {
    return classifyAspireResourceKind(resource.type);
}

function resourceGroupDefinition(resource) {
    const kind = resourceKind(resource);
    const group = RESOURCE_GROUPS.find((candidate) => candidate.kinds.has(kind));
    if (!group) {
        return {
            id: "external",
            resourceDescription: "External dependency",
        };
    }
    return {
        ...group,
        resourceDescription:
            {
                applications: "Application resource",
                data: "Data or messaging resource",
                infrastructure: "Infrastructure resource",
                external: "External dependency",
            }[group.id] ?? "Resource",
    };
}

function filterResourceTypeOptions(select, groupId) {
    for (const option of select.options) {
        const matches =
            !option.value ||
            groupId === "all" ||
            option.dataset.group === groupId ||
            option.dataset.detected === "true";
        option.hidden = !matches;
        option.disabled = !option.value || !matches;
    }
    for (const optgroup of select.querySelectorAll("optgroup")) {
        optgroup.hidden = [...optgroup.querySelectorAll("option")].every(
            (option) => option.hidden,
        );
    }
}

function suggestedResourceType(groupId) {
    const candidates = snapshot.proposal.resources.filter((resource) => {
        if (!resource.include) {
            return false;
        }
        if (groupId === "all") {
            return true;
        }
        return resourceGroupDefinition(resource).id === groupId;
    });
    const available = new Set(
        [...elements.addResourceType.options]
            .filter((option) => option.value && !option.disabled)
            .map((option) => option.value),
    );
    const counts = new Map();
    for (const resource of candidates) {
        if (available.has(resource.type)) {
            counts.set(resource.type, (counts.get(resource.type) ?? 0) + 1);
        }
    }
    const ranked = [...counts].sort(
        ([leftType, leftCount], [rightType, rightCount]) =>
            rightCount - leftCount || leftType.localeCompare(rightType),
    );
    if (ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1])) {
        return ranked[0][0];
    }
    if (
        groupId === "applications" &&
        snapshot.apphostStyle !== "typescript" &&
        available.has(".NET project")
    ) {
        return ".NET project";
    }
    return "";
}

function syncDefaultsField(select, field, checkbox, defaultWhenShown = true) {
    const wasHidden = field.hidden;
    const isDotNet = isDotNetType(select.value);
    field.hidden = !isDotNet;
    if (isDotNet && wasHidden && defaultWhenShown) {
        checkbox.checked = true;
    }
}

function showLoading() {
    showProposalPending();
}

function showProposalPending() {
    elements.body.classList.add("is-loading");
    elements.body.classList.remove("is-busy", "has-data", "is-confirmed");
    elements.skeleton.hidden = false;
    elements.snapshot.hidden = true;
    elements.actionFooter.hidden = true;
    elements.error.hidden = true;
    elements.apphostControl.hidden = !snapshot?.apphostStyle;
    setStatusLine("Receiving AppHost proposal snapshot…");
}

function showError(error) {
    elements.body.classList.remove("is-loading", "is-busy", "has-data");
    elements.skeleton.hidden = true;
    elements.snapshot.hidden = true;
    elements.actionFooter.hidden = true;
    elements.error.hidden = false;
    elements.apphostControl.hidden = true;
    setStatusLine("Proposal unavailable");
    elements.retry.textContent = "Try again";
    elements.errorMessage.textContent = error?.message ?? String(error);
}

function showProposalError(error) {
    showError(new Error(String(error ?? "Proposal generation failed.")));
    setStatusLine("Proposal generation failed");
    elements.retry.textContent = "Retry proposal";
}

function showInlineError(error) {
    const dialogError = [
        [elements.removeDialog, elements.removeDialogError],
        [elements.addResourceDialog, elements.addResourceDialogError],
        [elements.connectionDialog, elements.connectionDialogError],
    ].find(([dialog]) => dialog.open)?.[1];
    if (dialogError) {
        dialogError.textContent = error?.message ?? String(error);
        dialogError.hidden = false;
        dialogError.focus();
        return;
    }
    mutationError = error?.message ?? String(error);
    elements.footerNote.hidden = false;
    elements.footerNote.textContent = mutationError;
}

function showConfirmationError(error, failureChannel) {
    const message = error?.message ?? String(error);
    if (failureChannel === "handoff") {
        handoffError = message;
    } else {
        confirmationError = message;
    }
    renderConfirmation();
}

function clearDialogError(element) {
    element.textContent = "";
    element.hidden = true;
}

function createIcon(name, size = 16) {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("class", "canvas-icon");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(namespace, "use");
    use.setAttribute("href", `/canvas-icons.svg#${name}`);
    svg.append(use);
    return svg;
}

function createElement(tag, options = {}) {
    const element = document.createElement(tag);
    if (options.className) element.className = options.className;
    if (typeof options.text !== "undefined") element.textContent = options.text;
    if (options.title) element.title = options.title;
    for (const [name, value] of Object.entries(options.attrs ?? {})) {
        element.setAttribute(name, value);
    }
    return element;
}
