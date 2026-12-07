# Live canvas testing

Use this reference when a PR changes `extensions/**`, shared canvas assets, or a
canvas-facing plugin contract. Automated provider and renderer tests are valuable,
but do not establish that the Copilot host loaded the PR's code or that its panel
renders and behaves correctly.

## Establish source provenance first

1. Use a disposable test session and a local checkout pinned to the PR head SHA.
   Do not update or replace the user's installed marketplace plugin to test an
   unmerged change.
2. Identify the host-supported way to load the working-tree plugin or extension.
   This repository's extension source is under `extensions/`, and its app plugin
   manifest points at the published `extensions/` tree. A marketplace-installed
   plugin may still be a released version, not the worktree.
3. Verify the loaded provider's source path or an equally strong revision marker
   against the checkout. Record the path, PR SHA, host, and extension identity.
   Merely opening a canvas with the same name is not proof that the PR source ran.
4. Reload or restart only through a supported development-host mechanism. The
   `extensions_reload` capability reloads project `.github/extensions/` and user
   extension files; it does not by itself prove that a marketplace plugin's
   `extensions/` source was refreshed. Inspect the host's available extension
   metadata/logs when possible. If source provenance is ambiguous, stop the live
   claim and report it as unavailable.

In a disposable Copilot CLI session, `copilot --plugin-dir <checkout-root>` is one
possible source-loading mechanism when that checkout has a supported plugin
manifest. Listing the plugin does not establish that its extensions launched:
prompt-mode launches may require separate approval even with `--trust-folder`.
Record a denial as blocked, not as a successful live test, and do not bypass the
user's permissions. CLI behavior is not evidence of VS Code host behavior.

Do not invent a canvas ID or action. Use the canvas ID and action schema registered
by the target host. Open the canvas only after confirming it is backed by the PR
source, then exercise the changed path through its visible UI and supported actions.

## Choose safe, targeted scenarios

Use synthetic or disposable local fixtures. Match the scenarios to the diff, for
example:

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

Do not run, stop, deploy, publish, or mutate an actual AppHost or external service
unless the user explicitly approved that exact operation. Prefer fixtures and
read-only paths. If live interaction requires a user's confirmation in the canvas,
let the user perform that boundary action and record what was actually observed.

## Evidence and limits

Capture the PR SHA, source path/provenance, host/runtime, canvas type, scenario,
visible result, and relevant screenshot or sanitized log. Use available canvases to
view the actual panel, not a hand-built substitute. State whether the view used the
working-tree provider or a published plugin.

If the host cannot load this checkout, do not claim a live test. Run the focused
provider/renderer/model tests instead, and report live canvas validation as skipped
with the reason. A canvas that happens to look correct but came from the installed
release is not evidence for the PR.

For repository conventions, consult [Shared canvas UI](../../../../docs/canvas-ui.md)
and each changed extension's README. Canonical shared theme and icon assets live in
`assets/canvas/`; published plugin extension files are relative Git symlinks to
`extensions/`. `tests/canvas-ui.test.mjs` and `tests/plugin-mirror.test.mjs` cover
important static contracts, not actual host rendering.
