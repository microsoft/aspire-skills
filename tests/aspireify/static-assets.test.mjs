import assert from "node:assert/strict";
import { lstat, readFile, readlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createCanvasTestDom } from "../fixtures/canvas-test-dom.mjs";

test("topology markup keeps the map and inspector together with accessible descriptions", async () => {
    const html = await readFile(new URL("../../extensions/aspireify/ui/index.html", import.meta.url), "utf8");
    const { document } = createCanvasTestDom(html);
    const node = (id) => document.getElementById(id);
    assert.equal(node("topology-nodes").tagName, "ul");
    assert.equal(node("topology-nodes").getAttribute("aria-describedby"), "connection-legend topology-help");
    assert.equal(node("topology-lines").getAttribute("aria-hidden"), "true");
    assert.equal(node("topology-lines").getAttribute("focusable"), "false");
    const [toolbar] = document.querySelectorAll(".plan-toolbar");
    assert.equal(toolbar.getAttribute("role"), "toolbar");
    assert.equal(toolbar.getAttribute("aria-label"), "Map tools");
    assert.equal(toolbar.parentElement, node("resource-plan-panel"));
    assert.ok(toolbar.querySelector("h1"));
    assert.match(html, /<h1>Proposed AppHost<\/h1>/);
    assert.deepEqual(document.querySelectorAll("details"), []);
    assert.equal(node("compact-add-resource").parentElement, toolbar);
    assert.ok(node("compact-add-resource").querySelector("span"));
    assert.match(html, /id="compact-add-resource"[\s\S]*?<span>Add resource<\/span>/);
    // Help is a hover or focus tooltip: a trigger button described by a role=tooltip body.
    for (const [id, tipClass, root] of [
        ["editing-guidance-tip", "editing-guidance", toolbar],
        ["connection-legend", "topology-legend", toolbar],
        ["topology-help", "topology-keys", toolbar],
        ["proposal-identity", "proposal-diagnostics", node("proposal-state")],
    ]) {
        const tip = node(id).parentElement;
        assert.ok(tip.matches(`.toolbar-tip`), id);
        assert.ok(tip.matches(`.${tipClass}`), id);
        assert.ok(root.contains(tip), id);
        assert.equal(node(id).getAttribute("role"), "tooltip", id);
        const [trigger] = tip.querySelectorAll(".toolbar-tip-trigger");
        assert.equal(trigger.tagName, "button", id);
        assert.equal(trigger.getAttribute("aria-describedby"), id);
    }
    for (const id of ["fit-map", "zoom-map-out", "map-zoom", "zoom-map-in", "reset-map-zoom"]) {
        assert.equal(node(id).closest(".topology-zoom").parentElement, toolbar, id);
    }
    assert.equal(node("topology-pan").parentElement, toolbar);
    assert.deepEqual(document.querySelectorAll(".topology-toolbar"), []);
    assert.deepEqual(document.querySelectorAll(".resource-plan-heading"), []);
    assert.equal(node("topology-title").closest(".plan-overview"), node("plan-overview"));
    assert.equal(node("topology-title").getAttribute("class"), "sr-only");
    assert.equal(node("relationship-guide"), null);
    assert.equal(node("relationship-list-disclosure"), null);
    assert.equal(node("connections-tree-panel"), null);
    assert.equal(node("resources-view"), null);
    assert.equal(node("connections-unplaced"), null);
    assert.equal(node("pan-map-left").getAttribute("aria-label"), "Pan left");
    assert.equal(node("pan-map-right").getAttribute("aria-label"), "Pan right");
    assert.equal(node("topology-nodes").parentElement, node("topology-surface"));
    assert.equal(node("topology-lines").parentElement, node("topology-surface"));
    assert.equal(node("plan-overview").parentElement, node("relationship-workspace"));
    assert.equal(node("plan-inspector").parentElement, node("relationship-workspace"));
    assert.equal(node("relationship-workspace").parentElement, node("resource-plan-panel"));
    assert.equal(node("topology-scroll").getAttribute("role"), "region");
    assert.equal(node("topology-scroll").getAttribute("tabindex"), "0");
    assert.equal(node("toggle-inspector"), null);
    assert.equal(node("plan-inspector").getAttribute("aria-label"), "Resource details");
    assert.equal(node("plan-inspector").hidden, true);
    assert.equal(node("connections-overview"), null);
    assert.equal(node("attention-link"), null);
    assert.equal(node("review-attention"), null);
    assert.equal(node("review-warning").hidden, true);
    assert.equal(node("review-warning").getAttribute("aria-label"), "Review items");
    assert.equal(node("review-warning").parentElement, node("resource-plan-panel"));
    // The whole warning bar is the disclosure button, so its summary is the button's name.
    assert.equal(node("review-warning-toggle").tagName, "button");
    assert.equal(node("review-warning-summary").parentElement, node("review-warning-toggle"));
    assert.equal(node("review-warning-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(node("review-warning-toggle").getAttribute("aria-controls"), "review-warning-panel");
    assert.equal(node("review-warning-panel").hidden, true);
    assert.equal(node("attention-blockers").parentElement, node("review-warning-panel"));
    assert.equal(node("attention-omissions").parentElement, node("review-warning-panel"));
});

test("tooltip display rules exclude .is-dismissed so keyboard focus does not override Escape", async () => {
    const css = await readFile(new URL("../../extensions/aspireify/ui/styles.css", import.meta.url), "utf8");
    const blocks = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)];
    const showSelectors = [];
    for (const [, rawSelectors, body] of blocks) {
        if (!/\bdisplay\s*:\s*(?:block|flex)\b/.test(body)) continue;
        for (const selector of rawSelectors.split(",").map((part) => part.trim())) {
            if (/^(\.toolbar-tip|\.plan-add)\b/.test(selector) && />\s*\.(toolbar-tip-body|proposal-identity|plan-add-tip)\b/.test(selector)) {
                showSelectors.push(selector);
            }
        }
    }
    assert.ok(showSelectors.length >= 8, `Expected toolbar and add-resource tooltip show rules, got ${showSelectors.length}`);
    for (const selector of showSelectors) {
        assert.match(
            selector,
            /:not\(\.is-dismissed\)/,
            `Tooltip show selector must exclude .is-dismissed: ${selector}`,
        );
    }
});

test("the provider serves and publishes every local module imported by the canvas entry point", async () => {
    const [appSource, extensionSource] = await Promise.all([
        readFile(new URL("../../extensions/aspireify/ui/app.js", import.meta.url), "utf8"),
        readFile(new URL("../../extensions/aspireify/extension.mjs", import.meta.url), "utf8"),
    ]);
    const importedAssets = [...appSource.matchAll(/from\s+["']\.\/([^"']+)["']/g)].map(
        (match) => match[1],
    );

    assert.ok(importedAssets.length > 0);
    for (const asset of importedAssets) {
        assert.match(
            extensionSource,
            new RegExp(`["']/${escapeRegExp(asset)}["']`),
            `${asset} must be present in the provider's static asset allowlist`,
        );
        const publishedPath = fileURLToPath(new URL(
            `../../.github/plugins/aspire-skills/extensions/aspireify/ui/${asset}`,
            import.meta.url,
        ));
        const target = (await lstat(publishedPath)).isSymbolicLink()
            ? await readlink(publishedPath)
            : await readFile(publishedPath, "utf8");
        assert.equal(
            resolve(dirname(publishedPath), target),
            fileURLToPath(new URL(`../../extensions/aspireify/ui/${asset}`, import.meta.url)),
            `${asset} must be published as a mirror of the source module`,
        );
    }
});

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
