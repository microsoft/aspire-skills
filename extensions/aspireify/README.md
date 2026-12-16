# Aspireify canvas

This canvas is Aspireify's strict Step 3 confirmation boundary: one generated,
timestamped AppHost proposal snapshot shown before AppHost wiring begins.

The Aspireify skill owns scanning, proposal logic, AppHost edits, and validation.
Discovery questions and implementation tradeoffs stay in chat; the proposal is the
only interactive decision surface shown in the canvas.
The canvas only:

1. opens through `open_aspireify`;
2. receives the detected AppHost style, discovered runnable services, and optional
   external dependency inventory through
   `load_discovery`, using the skill's existing stable ID, name, type, framework,
   HTTP exposure, path, inclusion, resource name, and Service Defaults fields;
3. receives resources and connections through `set_proposal`, using the current
   `proposalGeneration` and the skill's existing resource and edge fields;
4. explicitly maps discovered services and external dependencies to proposed Aspire resources and lists any
   discovered service without a proposal mapping in a compact "Not in the
   proposed graph" section, without adding it to the graph. Services the skill
   passes in `set_proposal`'s optional `serviceTreatments` show as **Not
   modeled** or **Deferred** with an agent-supplied reason (and, when deferred, what
   remains unresolved); every other unmapped service shows as **Not assessed**.
   External dependencies have equivalent accounting without becoming fake
   runnable services or artificial graph nodes;
5. shows a topology of the included resources with one dismissible resource
   panel, closed until a resource is selected;
6. lets the user add or remove plan resources, add their initial connections
   atomically, rename or retype resources in the inspector, enable Service
   Defaults on any .NET project, and manage connections from each resource
   editor using constrained Aspire-aware resource-type selectors;
7. tracks up to 50 saved proposal edits per AppHost so users can undo and redo
   resource and connection changes, reset all generated resource fields together,
   or reset an edited generated connection;
8. identifies every invalid or duplicate resource name on the map and in the
   inspector, explains the violated naming rule, and prevents invalid edits from
   being saved;
9. keeps unresolved implementation tradeoffs in chat rather than inventing new
   canvas data; and
10. returns the confirmed choices, unmapped services (`notProposed`), plan,
    external inventory, resource mappings, and decisions (`externalDependencies`),
    canonical `appHostPath` and `appHostIdentity`, `approvedRevision`, generation,
    and hash through `get_confirmation`.

After confirmation, the canvas becomes read-only and `get_confirmation` returns
the immutable submitted snapshot even if a stale client attempts a later mutation.
Match `appHostIdentity` to the intended AppHost before using the approval.
`approvedRevision` is the displayed revision the user approved. All three actions
reject conflicting `appHostPath` values.
Before confirmation, `get_confirmation` fails without exposing an executable plan.
Proposal and confirmation state are stored with the Copilot session so reconnecting
or reloading the provider preserves the Step 3 decision.
State is scoped to the canonical AppHost path. On POSIX, literal backslashes in
file and directory names are preserved rather than treated as separators, so
distinct AppHosts do not share proposal state.
The confirmed surface states that implementation continues in chat; it never
becomes a startup, editing, validation, or execution tracker.

For another run, select **Start new review**, then **Continue** and approve
Copilot's prompt before calling `load_discovery` with `startNewRun: true`.
Proposal confirmation also requires a trusted host prompt; unsupported hosts
cannot approve. Authorization applies only to the current target and revision.
The prior confirmation and edit history are archived.

Discovery, plan choices, and reasons are agent-supplied and unverified.
Confirmation approves the snapshot, not their accuracy or claimed chat agreements.
This residual review-integrity risk still requires human review.

Explicit UNC/network paths are rejected before filesystem access. Mapped drives,
mounted shares, and local aliases to remote storage are not detected.

Connections are directed: `from` references, waits for, or is a child of `to`.
The topology shows each resource once, draws references as solid arrows, waits
as dashed arrows, and parent-child links as dotted lines without an arrow, while
keeping parent-child nesting in the accessible list structure. Select a resource
to open its details and edit its connections. The details open in a panel on the
right of the map's frame, which narrows the map; on narrow screens the panel sits
below the map inside the same frame. The frame grows to fit the panel at its
natural height, so the map matches the panel and the panel does not scroll on its
own. Selecting another resource switches the same panel; the close button or
Escape dismisses it and returns focus to the resource.
The map initially fits the entire graph
and stays fitted as the panel opens, closes, or resizes. It keeps its natural
row spacing so connections stay short, and sits centered on a dot-grid canvas
that fills the frame. On narrow
screens the map starts at 100% so names stay readable. Use the zoom controls or
100% reset for closer inspection, and Fit to view to return to the whole graph.
The compact map toolbar includes Add resource and zoom controls. Proposal
guidance, the connection legend, keyboard shortcuts, and snapshot details show
as tooltips on hover or keyboard focus; Escape hides an open tooltip.
When something needs review, a warning bar above the map gives a short, generic
summary. Selecting the bar expands grouped confirmation blockers, connections not
on the map, and items not in the proposed graph, with Edit or Show actions.
Rows for multiple or cyclic parents also offer Remove, and their Edit dialog keeps
both endpoints so you can change the relationship to references or waits for.
Unresolved issues cannot be dismissed.
Connections to excluded resources are left out of the confirmed plan unless
repaired, while connections to missing resources and multiple or cyclic parents
block confirmation.

The AppHost style is read-only in this surface. Loading only indicates that the
generated proposal snapshot is being received. Scanning, clarification, proposal
generation, implementation, startup, and validation remain in the Aspireify skill
and chat.

Extension hooks advertise the canvas at session start, reinforce the Step 3
handoff for full-graph Aspireify prompts and skill activation, guide the agent after
opening and populating the canvas, and treat `[aspireify canvas: ...]` callbacks
as explicit user requests. The hooks follow the aspireify skill's Detection rule:
the canvas is for the Propose phase of the full workflow only, meaning an unwired
AppHost or an explicit request to aspireify, re-scan, or re-propose the whole
resource graph. Targeted edits to a wired AppHost, single integrations or APIs,
and TypeScript toolchain repair stay in chat.

It intentionally has no repository detector, scanner, proposal generator,
AppHost editor, deployment controls, initialization flow, or validation workflow.

## External dependencies

The canvas tracks supplied external dependencies separately from runnable
services, shows their resource mappings or **Not modeled**, **Deferred**, and
**Not assessed** decisions, and preserves this accounting in immutable
confirmation and chat handoff. It does not create resources or change
configuration, authentication, health checks, or startup ordering. See
[Send the canvas payload](../../skills/aspireify/references/scan-and-propose.md#send-the-canvas-payload)
for the skill's handoff guidance.

Excluded and removed resource mappings remain in "Not in the proposed graph"
even when another resource for the same dependency is included.

Regenerating a proposal honors removals even when a generated resource mapped to
a user-added resource with a different ID. Replacing the resource list withdraws
generated mappings no longer supplied, while preserving user-added resources and
connections. Omitting the list preserves mappings. Replacing discovery detaches
mappings for missing dependency IDs and clears their treatments. Removal records
survive inventory gaps and reloads, so rediscovered dependencies do not restore
deleted resources. Starting a new run with `startNewRun: true` clears that removal
history.

## Shared canvas UI

Aspireify uses the shared canvas theme, typography, controls, and local SVG
sprite. Resource-kind colors and review layouts stay local; the confirmation
boundary is unchanged. See [Shared canvas UI](../../docs/canvas-ui.md) for asset
ownership, relative symlinks, plugin mirrors, and visual review guidance.

## Troubleshooting

- **The canvas never opens.** Some clients cannot host the canvas surface. The
  skill falls back to presenting and confirming the same proposal in chat, so
  continue there instead of waiting on a panel.
- **The panel shows "Proposal unavailable" with a "Try again" button.** The
  initial snapshot request failed (for example, a dropped connection to the
  extension's local server). Select **Try again**, or ask the agent to reopen
  the canvas if it keeps failing.
- **"Proposal generation failed" with a "Retry proposal" button.** The skill's
  most recent proposal regeneration errored. Select **Retry proposal**; if it
  keeps failing, describe the problem in chat so the skill can adjust the
  proposal before retrying.
- **A stale or duplicate canvas tab shows "Missing or invalid Aspireify
  token" or won't load at all.** The canvas backend issues a fresh token each
  time it starts, so a bookmarked or reopened old tab stops matching it. Close
  the stale tab and reopen the canvas from the agent instead of reusing a
  saved URL.
- **Edits fail with "The confirmed resource plan is read-only."** Select
  **Start new review** to revise a confirmed proposal.
- **`get_confirmation` says the proposal is not confirmed.** Review and confirm
  the proposal in the canvas first. The action intentionally withholds the plan
  until that confirmation boundary has been crossed.
- **The confirmed footer says chat still needs to be notified.** The decision
  is already saved and read-only. Select **Notify chat** to retry the handoff;
  no proposal data is changed or reconfirmed.
- **Undo or redo reports "Undo and redo are unavailable while the proposal is
  changing."** A new proposal snapshot is still arriving. Wait for it to
  finish loading, then retry.
- **A resource card is stuck on "Needs attention" and won't save.** The
  resource name violates an Aspire naming rule; the card explains which rule
  and blocks the save until the name is fixed (see point 8 above).
- **Copying a resource's path doesn't populate the clipboard.** Some hosts
  restrict clipboard access. Select the path text shown next to **Copy path**
  and copy it manually instead.
