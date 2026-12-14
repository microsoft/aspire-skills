# Labels and milestones

Source of truth for the aspire-skills triage taxonomy. The model is adapted from
`microsoft/aspire` (`untriaged` on open, `area-*` routing, `needs-author-action`
stale loop, `triage:*` markers, and `Backlog` vs release milestones).

## Triage state

| Label | Color | Meaning |
|-------|-------|---------|
| `untriaged` | `fbca04` | Added on open by `.github/policies/labelManagement.issueOpened.yml`. Removed when the triage pass runs. |
| `triage:bot-seen` | `ededed` | Added by the triage pass so seen issues are distinguishable from untouched issues. Never paired with `untriaged`. |
| `triage:needs-human` | `d93f0b` | The triage pass could not decide scope, severity, urgency, or ownership with confidence. A maintainer must look. |
| `needs-author-action` | `c5def5` | Waiting on the reporter. Policies add `no-recent-activity` after 14 idle days and close 7 days later. An author reply removes it. |
| `no-recent-activity` | `ededed` | Managed by policy. Do not apply by hand. |

## Area (exactly one primary, a second only when the issue truly spans two)

| Label | Color | Paths and topics |
|-------|-------|------------------|
| `area-aspireify` | `1d76db` | `skills/aspireify/**`, `skills/aspire-init/**`, `skills/aspire-project-v2-migration/**`, `extensions/aspireify/**` domain logic. Adding Aspire to an existing app, init, migration. |
| `area-orchestration` | `1d76db` | `skills/aspire-orchestration/**`, `skills/aspire-terminals/**`, `skills/aspire/**` (router). Running, restarting, waiting on resources, terminals, skill routing. |
| `area-deployment` | `1d76db` | `skills/aspire-deployment/**`. Publish, deploy, environments, cloud targets. |
| `area-monitoring` | `1d76db` | `skills/aspire-monitoring/**`. Dashboard, logs, traces, metrics, MCP telemetry tools. |
| `area-canvas` | `1d76db` | `extensions/**`, `assets/canvas/**`, `docs/canvas-ui.md`. Canvas UI, canvas runtime, AppHosts and Doctor canvases. |
| `area-evals` | `1d76db` | `evals/**`, `skills/*/evals/**`, `skill-eval*.yml`, `skill-experiment.yml`. Eval tasks, graders, fixtures, lift experiments. |
| `area-engineering` | `1d76db` | `.github/**`, `scripts/**`, `tests/**`, manifests, packaging, release, CI, repository tooling. |

Routing rules:

- A bug in an Aspireify canvas UI is `area-canvas`; a wrong Aspireify recommendation shown in the canvas is `area-aspireify`.
- A router misroute is filed under the area of the skill that should have run.
- Test or eval changes that exist only to cover one skill take that skill's area, not `area-evals`.

## Kind (exactly one)

Use the existing GitHub default labels and the matching issue type.

| Label | Issue type | When |
|-------|-----------|------|
| `bug` | Bug | A skill gives wrong or unsafe guidance, or a canvas or script misbehaves. |
| `enhancement` | Feature | New guidance, new skill, new canvas capability, or new automation. |
| `documentation` | Task | Repo docs only (`README.md`, `CONTRIBUTING.md`, `docs/**`). Skill guidance changes are `bug` or `enhancement`. |
| `question` | (none) | Support question. Answer, then close or convert. |

Other existing labels keep their GitHub meaning: `duplicate`, `wontfix`, `invalid`,
`good first issue`, `help wanted`. Dependabot labels (`dependencies`, `javascript`,
`github_actions`, `automated-security`) and `agent:working` are not triage labels.

## Milestones

| Milestone | Meaning |
|-----------|---------|
| *(none)* | Default for backlog items (`⚪ backlog, no milestone`), matching `microsoft/aspire`. |
| `Backlog` | Optional bucket if a maintainer explicitly assigns one. The triage pass leaves backlog items unmilestoned. |
| `<next release version>` (for example `0.0.7`) | Committed for the next plugin release. Use the version in `package.json` on `dev` when it has not been released yet. |

Leave the milestone unset unless the issue is a release-blocking S1/S2 bug or a
maintainer confirms release commitment.

## Setup commands

Idempotent. Run from any directory with `gh` authenticated as a maintainer.

```powershell
$repo = "microsoft/aspire-skills"
$labels = @(
  @("untriaged", "fbca04", "New issue that has not been triaged"),
  @("triage:bot-seen", "ededed", "Triage pass has seen this issue"),
  @("triage:needs-human", "d93f0b", "Triage pass wants a maintainer to take a second look"),
  @("needs-author-action", "c5def5", "Requires more information or action from the author"),
  @("no-recent-activity", "ededed", "Managed by policy: no activity while waiting on the author"),
  @("area-aspireify", "1d76db", "aspireify, aspire-init, project v2 migration"),
  @("area-orchestration", "1d76db", "aspire-orchestration, aspire-terminals, router"),
  @("area-deployment", "1d76db", "aspire-deployment"),
  @("area-monitoring", "1d76db", "aspire-monitoring: dashboard, logs, traces, metrics"),
  @("area-canvas", "1d76db", "Canvas extensions and canvas UI"),
  @("area-evals", "1d76db", "Eval tasks, graders, fixtures, lift experiments"),
  @("area-engineering", "1d76db", "CI, scripts, tests, packaging, release, repo tooling")
)
foreach ($l in $labels) { gh label create $l[0] --repo $repo --color $l[1] --description $l[2] --force }

$existing = gh api --paginate "repos/$repo/milestones?state=all" --jq '.[].title'
foreach ($m in @("Backlog", "<next release version>")) {
  if ($existing -notcontains $m) { gh api "repos/$repo/milestones" -f title=$m | Out-Null }
}
```
