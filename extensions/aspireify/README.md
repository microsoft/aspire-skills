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
5. shows a topology of the included resources with one focused inspector;
6. lets the user add or remove plan resources, add their initial connections
   atomically, rename or retype resources in the inspector, enable Service
   Defaults on any .NET project, and manage connections from each resource
   editor using constrained Aspire-aware resource-type selectors;
7. tracks up to 50 saved proposal edits per AppHost so users can undo and redo
   resource and connection changes, reset all generated resource fields together,
   or reset an edited generated connection;
8. identifies every invalid or duplicate resource name on the map and in the inspector, explains the
   violated naming rule, and prevents invalid edits from being saved;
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
The topology shows each included resource once. Child resources are nested;
solid arrows represent references and dashed arrows represent waits. Shared
dependencies and cycles connect the same nodes without duplicating resources.
Roots and children retain proposal order within their layout positions; up to
three columns group sources and dependencies, with cycles sharing a column.
Selecting a node highlights its connections and opens its inspector, where
incoming and outgoing connections can be edited.

**Hide inspector** gives the map the full review width. Scroll horizontally or
use **Pan left** / **Pan right** to trace wider graphs. On narrow screens the
confirmation controls follow the map instead of covering it. The expandable
**Connections overview** lists every placed connection in words, including
parent relationships and disconnected resources, without selecting each node.
Unplaced connections and their reasons remain directly below it.

Before confirmation, **Needs your attention** links to resource validation
errors, unsaved edits, omissions, and unplaced connections. **Blocks confirmation**
uses the same validation as Confirm; informational omissions and placement
warnings do not add new approval requirements. Deferred or excluded items remain
agent-supplied review evidence, not proof of prior chat agreement.

Endpoint IDs keep connections attached to the correct resource even while names
collide. Ambiguous name-only endpoints, missing or excluded endpoints, and
conflicting or cyclic parent relationships are listed below the map rather than
attributed or nested speculatively. Before confirmation, **Edit** lets you choose
both endpoints explicitly or remove the connection; duplicate names must first
be made unique. Missing or excluded endpoints are omitted from the confirmed
plan unless repaired. The list remains visible but read-only after confirmation.

Use Up/Down, Home/End, or a first letter to select a resource in the listed
order; Right moves to its first child and Left moves to its parent. Enter or
Space activates a node, and F2 focuses a connection action in the inspector.
On narrow screens activation moves focus to the inspector; **Back to topology**
returns it to the selected node. Selection survives normal snapshot updates and
resets when changing AppHosts. Selecting a node does not itself edit the plan,
but leaving a changed field can trigger its usual change event, creating a
revision and undo step. Pending saves still block confirmation.
Hiding the inspector persists while navigating or refreshing the same target;
activating a resource or pressing F2 reveals it. The connection editor flags an
existing source/kind/target combination and disables Save until it is changed.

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
[External inventory handoff](../../skills/aspireify/references/scan-and-propose.md#external-inventory-handoff)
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
