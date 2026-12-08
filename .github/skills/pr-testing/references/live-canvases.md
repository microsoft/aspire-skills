# Live canvas testing

Use this reference when a PR changes `extensions/**`, shared canvas assets, or a
canvas-facing plugin contract. Automated provider and renderer tests are valuable,
but do not establish that the Copilot host loaded the PR's code or that its panel
renders and behaves correctly.

## Load the PR's canvas into the native host

The goal is the real Copilot host running the PR's `extensions/<name>` code. Do not
settle for the installed plugin, a browser harness, or a hand-built page, and do not
update or replace the user's installed marketplace plugin.

Two host behaviors shape the procedure:

- **Tool names clash.** The installed `plugin:aspire:<name>` registers the same
  tools (for example `open_aspireify`) as the PR copy. The host refuses to start a
  second extension with a duplicate tool ("External tool name clash"), so the
  installed copy must be disabled. Do not rename tools in the PR copy; that changes
  the behavior under test.
- **Disabling is read at session start.** `extensions.disabledExtensions` in
  `<COPILOT_HOME>\settings.json` is applied when a session starts. `extensions_reload`
  does not re-read it, so restart the session (`/restart-session`, or the Agency
  session settings canvas `restart_session` action) or start a fresh session.

Get explicit approval first: the setting is user-wide and affects every new session
until restored. Then, on Windows:

```powershell
# Session ID: this session's Copilot session ID, or a fresh child session's.
$load = .\scripts\Enable-PrCanvasExtension.ps1 -WorktreePath <worktree> `
    -ExtensionName aspireify -SessionId <copilot-session-id>
```

The script copies the tracked files of `extensions/<name>` at the verified PR head
into `<COPILOT_HOME>\session-state\<session>\extensions\<name>-pr<N>`, resolves the
shared `ui/canvas-theme.css` and `ui/canvas-icons.svg` Git symlinks to
`assets/canvas/` (Windows checkouts without symlink privilege contain placeholder
text instead), checks each file against its PR blob, records SHA-256 hashes, and
adds `plugin:aspire:<name>` to `disabledExtensions`. It refuses a dirty or moved
worktree. Use `-WhatIf` to preview. It returns `statePath` and the session
extension ID `session:<session>:<name>-pr<N>`.

Then:

1. Restart the target session (or start the fresh one). Call `extensions_reload`.
2. Run `.\scripts\Test-PrCanvasExtension.ps1 -StatePath $load.statePath`. It re-checks
   the head, file hashes, and setting, and lists the host checks to perform.
3. `extensions_manage inspect session:<session>:<name>-pr<N>`: status must be
   running, the path must be the staged folder, and the log must show no clash.
   `extensions_manage list` must not show `plugin:aspire:<name>` running.
4. Open the canvas with an explicit `extensionId` set to the session extension ID.
   Use the canvas ID and actions from `list_canvas_capabilities`; do not invent them.

To keep the current conversation, target this session's ID and restart it. To avoid
touching it, create a fresh child session, stage into that session's ID, and run
the canvas scenarios there. If the child must report back, include the state path
and expected extension ID in its kickoff.

If any step fails, record the exact error (for example the inspect log tail) and
report the canvas track as blocked. Do not fall back to the installed copy.

### Restore

As soon as canvas testing ends, even after a failure:

```powershell
.\scripts\Restore-PrCanvasExtension.ps1 -StatePath $load.statePath
```

It removes only the `disabledExtensions` entry it added (other edits survive),
deletes the staged session extension, and reports if the installed copy is still
disabled for another reason. Restart the session so the installed copy runs again.

### Other hosts

In a disposable Copilot CLI session, `copilot --plugin-dir <checkout-root>` can load a
checkout with a supported plugin manifest, but on Windows the plugin mirror is
symlinked and may be placeholders. Listing the plugin does not prove its extensions
launched, and prompt-mode launches may need separate approval. CLI behavior is not
evidence of VS Code host behavior.

## Choose E2E scenarios

Test the canvas the way a user sees it: a real host with the PR's extension loaded,
pointed at a running disposable AppHost. Start the fixture AppHost first (a copied
eval fixture or a small `aspire new` app in a temp directory), record its process,
then open the canvas and exercise the changed path. Verify what the UI shows against
independent CLI output such as `aspire describe --format json` or `aspire ps`.
Match the scenarios to the diff, for example:

- A discovery or state change: open, refresh, and confirm the expected item and
  empty/loading/error transitions.
- A new or changed action: invoke it against a disposable fixture and verify the
  returned status and visible result; cover a meaningful invalid or unavailable
  state if the change affects it.
- A renderer change: inspect the changed control at narrow and wide sizes and in
  light and dark themes; check keyboard access, focus, accessible labels, and
  reduced-motion behavior where relevant.
- A provider or host integration change: verify the observable UI and provider
  result agree. Do not infer backend correctness from a screenshot alone.

Do not run, stop, deploy, publish, or mutate any AppHost or service other than the
disposable fixture without explicit user approval for that exact operation. If live
interaction requires a user's confirmation in the canvas, let the user perform that
boundary action and record what was actually observed. Stop the fixture AppHost
when done.

## Evidence and limits

Capture the PR SHA, the `extensions_manage inspect` output for the session extension
(source, path, status), the `Test-PrCanvasExtension.ps1` result, host/runtime, canvas
type, scenario, visible result, and relevant screenshot or sanitized log. Use the
canvas tools to view the actual panel, not a hand-built substitute.

If loading fails after following the steps above, report the canvas track as blocked
with the exact error, run the focused provider/renderer/model tests, and say the live
UI is untested. A canvas that happens to look correct but came from the installed
release is not evidence for the PR.

For repository conventions, consult [Shared canvas UI](../../../../docs/canvas-ui.md)
and each changed extension's README. Canonical shared theme and icon assets live in
`assets/canvas/`; published plugin extension files are relative Git symlinks to
`extensions/`. `tests/canvas-ui.test.mjs` and `tests/plugin-mirror.test.mjs` cover
important static contracts, not actual host rendering.
