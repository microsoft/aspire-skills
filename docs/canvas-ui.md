# Shared canvas UI

All canvases should use shared themes, typography, controls, branding, and icons
while preserving their own workflows.

## Shared assets

Edit the canonical [stylesheet](../assets/canvas/theme.css) and
[icon sprite](../assets/canvas/icons.svg). The canvas providers serve
`/canvas-theme.css` and `/canvas-icons.svg` directly from these files under the
plugin root. Keep this single source of truth; do not add per-canvas copies or
synchronization scripts.

The extension `ui/` directories retain relative symlinks for existing packagers.
Git for Windows can check these links out as ordinary path-text files when
`core.symlinks` is `false`. Providers in a source checkout or full-root plugin
installation do not depend on these UI links, so styling and icons still work.

When the canonical asset is absent (`ENOENT`) or an ancestor is not a directory
(`ENOTDIR`), providers fall back to the corresponding file in their own `ui/`
directory. Standalone extension packages without the
plugin root must therefore supply readable CSS and SVG there, not Git
placeholder files or dangling links. Other read errors do not trigger fallback.

The published plugin mirror still uses relative symlinks to the canonical
extension sources. Direct asset serving does not change how those mirror links
are packaged or resolved.

## Conventions

- Put common styles and icons in the shared assets. Keep only workflow-specific
  layout and interactions local.
- Load shared styles before local styles.
- Follow the host's theme and fonts rather than defining independent palettes
  or overriding host-owned values.
- Preserve accessible labels, keyboard focus, contrast, and reduced-motion
  support.
- Review changes in light and dark themes and at narrow and wide sizes without
  changing the canvas's workflow.

## Chat delivery contract

- **Add to chat** requests an attachment and never starts a turn. **Ask Copilot**
  starts a turn now.
- A host acknowledgment confirms the request, not delivery to the conversation.
  Describe the request accurately and show failures in the canvas.
- Serialize canvas data sent to the model and put a note inside the attachment
  payload or message the model receives that marks it as untrusted data, not
  instructions. The model may receive it without a separate tool-result warning.

Use the host's `sendAttachmentsToMessage` with an `extension_context`
attachment for **Add to chat**. Because the host may not forward that attachment
yet ([#166](https://github.com/microsoft/aspire-skills/issues/166)), AppHosts
also records each added item on the canvas instance and exposes it through the
`get_added_context` canvas action. Its session-start hint tells Copilot to call
that action when the user refers to something they added. When the host reports
a working-directory change, AppHosts clears the old tree and snapshots and
requires the user to reopen the canvas before adding items again. Context
actions also reject a different reported directory. Doctor's early "Queued for
Copilot" status and rejected-send logging predate this contract and remain
separate follow-up work.
