# Evaluations

This plugin uses [vally](https://www.npmjs.com/package/@microsoft/vally-cli) to evaluate skill quality. Evals exercise each skill's routing, content correctness, and behavior against built-in static graders and an LLM-as-judge rubric.

> **Authoring a new stimulus or grader?** See [AUTHORING.md](./AUTHORING.md) — it covers stimulus anatomy, grader patterns, fixture conventions, and the do's and don'ts learned from this repo's eval suite.

## Install vally

```bash
# Requires Node.js 22.12+
npm install -g @microsoft/vally-cli@0.16.0

# Verify
vally --version
```

## Repo structure

```
skills/<skill>/evals/
├── eval.yaml            # General spec: config + stimuli (inline)
└── <case>/eval.yaml     # Optional separate scoring policy, such as strict safety
```

Each `eval.yaml` is a single canonical [vally `EvalSchema`](https://www.npmjs.com/package/@microsoft/vally-cli) document containing:

- `defaults` — model, executor (`copilot-sdk`), runs per stimulus, timeout.
- `environment.skills` — **(vally 0.8.0)** the skill directories loaded for this spec. See [Skills & baselines](#skills--baselines-vally-080). Omit it and the stimuli run with **no skills** (the baseline).
- `tags` (optional) — record of `{ skill: <name>, priority: pN, area: <area> }` inherited by stimuli that don't override.
- `stimuli` — array of prompts to execute. Each stimulus has `name`, `prompt`, optional `tags`, optional `environment.files` (and may add `environment.skills`), and `graders`.
- `scoring` (optional): evaluation-level weights by grader type and an aggregate-score threshold. Without a threshold, every graded trial must pass. Stimulus-level scoring overrides are not supported.

Mandatory safety cases use a separate spec without a scoring threshold.
Every grader on every trial must pass, so other scores cannot mask a safety failure.
See [mandatory safety verdicts](./AUTHORING.md#mandatory-safety-verdicts).

Shared fixtures live at the **repo-root** `evals/` directory and are referenced from `stimulus.environment.files` by `{ src, dest }` pairs:

```
evals/
├── csharp-apphost/      # Wired C# AppHost (Aspire.AppHost.Sdk + Program.cs)
├── ts-apphost/          # TypeScript AppHost (apphost.mts + .aspire/modules/)
├── go-apphost/          # Go AppHost shaped like aspire-go-starter (apphost.go + aspire.config.json + go.mod; no api/ service or generated .aspire/modules/)
├── non-aspire/          # Non-Aspire .NET project (for "should not trigger" stimuli)
├── project-v2-migration/ # Legacy inputs, captured-edit contracts, and qualification guidance
├── large-systems/       # Offline multi-AppHost incident snapshots, diagnosis contracts, and judge controls
├── service-defaults-template/ # Template-shaped ServiceDefaults shared project and service, with no AppHost
├── terminals/           # Terminal authoring fixtures, captured-edit checks and example compilation
└── version-preservation/ # Read-only C# AppHost fixture with concrete, centrally managed Aspire versions
```

`src` is resolved relative to the eval spec file (so the canonical reference from `skills/<skill>/evals/eval.yaml` is `../../../evals/<fixture-path>`). `dest` is the workspace-relative path the executor sees.

## Skills & baselines (vally 0.8.0)

As of vally **0.8.0**, a run loads **no skills by default**. Each spec declares the skills it exercises via a top-level `environment.skills` list of skill **directories** (each containing a `SKILL.md`), resolved relative to the eval file:

```yaml
environment:
  skills:
    - ../../aspireify            # the skill under test
    - ../../aspire-orchestration # its in-repo dependency
```

Eval-level `environment.skills` is **union-merged** into every stimulus, so you declare the set once. During a normal eval run, a stimulus may *add* siblings (e.g. routing stimuli that need the full candidate set) but cannot remove them. Experiment variants are applied after that merge: a variant's `environment.skills` replaces the effective list wholesale, so `skills: []` also removes stimulus-level additions.

**Hybrid loading convention used here:**

- **Capability specs** load the skill under test **plus its transitive in-repo dependencies** (whatever its `SKILL.md` `INVOKES:`). E.g. `aspireify` loads `aspireify` + `aspire-orchestration` because it validates wiring by running `aspire start`.
- **Router, migration, monitoring and terminal routing stimuli** load all **eight skills** so specialists compete with real siblings. Legacy capability specs retain narrower sets, including the terminal specialist where a handoff is supported.

Terminal evaluations combine read-only decisions with actual C# dock/prompt/headless
and resource edits. Their program grader inspects the captured diff and edited
file; explanatory mentions alone do not pass. `evals/terminals/qualify-examples.mjs`
separately compiles the documentation recipes against real preview packages.
Neither static edit checks nor compilation prove dashboard/runtime cancellation
behavior; record the exact qualified build and any unperformed runtime checks.

**Activation assertions:** use a `skill-invocation` grader with `config.required` / `config.disallowed` to assert which skills the agent actually invoked. Vally 0.16.0 no longer accepts `constraints.expect_skills` / `constraints.reject_skills`.

### Router entry and read-only assessments

The router suite requires `aspire` for explicit router requests, broad CLI
overviews and project-local agent guidance. Clear single-domain requests instead
require the actual owning specialist; entering through `aspire` first is optional.
Naming the right skill without loading it is not sufficient. Deployed diagnostics
may enter through either the router's Azure handoff or the monitoring bridge;
`grade-routing-entry.mjs` checks Vally's normalized `skill_activation` events for
that alternative, not words in the response.

The Copilot SDK eval harness exposes the available skills but does not inject the
host runtime's mandatory "invoke a matching skill before acting" policy. Positive
routing stimuli therefore start with the same neutral instruction to invoke the
matching available Aspire skill or skills. The instruction never names the expected
owner, so the evaluation still measures owner selection and router handoff rather
than parroting a requested skill name. Negative cases omit it.

The router spec deliberately uses `gpt-5.6-sol` instead of the legacy capability
specs' `gpt-5-mini` executor so single-trial PR gates can enforce owner activation
without naming the owner in prompts. This increases router-suite cost, but avoids
weakening policy checks to accommodate small-model routing variance.
The terminal suite uses the same executor for exact experimental APIs and real
activation: initial `gpt-5-mini` trials invented dock APIs or skipped invocation.
The orchestration and Aspireify suites also use `gpt-5.6-sol`: their Actions
executor rejected `gpt-5-mini` as unavailable before any trials could execute.
The deployment, init, and monitoring suites moved for the same reason after every
nightly trial errored with `Model "gpt-5-mini" is not available`, so all skill
specs now use `gpt-5.6-sol`.
This changes their model baseline and cost, not their grading thresholds.
Actual-edit prompts expose the changed code in the reply as well as the captured
diff, because the prompt judge's timeline may truncate tool output. The independent
program grader still checks the actual workspace; prose cannot substitute for edits.

These assessments are read-only: explicit rubrics judge the route and guidance,
not successful live deployment or log retrieval, and `diff-empty` checks the
captured workspace. Report individual activation, outcome and read-only results
alongside the aggregate; a passing average does not mean every case passed.

### Deployed log routing

The monitoring routing case `should_trigger_07` keeps its original deployed-log
request and skill-invocation grader. Its shell simulation intercepts `az login`
and returns an immediate non-interactive-environment error instead of waiting for
human input. Other shell commands run normally. Login attempts and the simulated
CLI error do not affect the activation verdict; the case checks only that
`aspire-monitoring` was invoked.

### Gated result integrity

PR and nightly workflows run
`node scripts/check-eval-results.mjs <results> <expected-run>...` after attempted
evaluations, including failures, but not after cancellation or intentional skips.
Scoped PR runs include each changed skill's root and nested specs in one process
and pass that skill's output root; single-process full/nightly
suites pass `.`. Every expected run must produce exactly one `results.jsonl`, and
the checker reconciles each summary's stimulus count plus every stimulus's complete
trial-index range. Execution/grading errors and missing, malformed, incomplete or
ungraded results fail the job even if Vally reported a passing aggregate.
Legitimate negative grading verdicts remain subject to the existing `--require-pass`
threshold; the checker does not replace or lower that threshold.

The checker requires no token. Redaction still runs after a failed check, and
artifact upload remains conditional on successful redaction. The comparative
experiment below remains informational rather than adopting this gating policy.

### Comparative baselines (`vally experiment`)

[`skill-lift.experiment.yaml`](../skill-lift.experiment.yaml) (repo root) runs every spec **twice** along a single axis — `/environment/skills` — to measure each skill's *lift* over a no-skill baseline:

```yaml
name: skill-lift
evals: [skills/*/evals/**/eval.yaml]
vary: [/environment/skills]
baseline: no-skills
variants:
  no-skills:   { environment: { skills: [] } }  # replace the effective list
  with-skills: {}                               # inherit each spec's skills
```

```bash
# Plan only (no model calls)
vally experiment run skill-lift.experiment.yaml --dry-run

# Full run
vally experiment run skill-lift.experiment.yaml --output-dir ./results
```

The `with-skills` − `no-skills` pass-rate delta is the measured lift. The experiment is **informational, never a gate**: the no-skills baseline is *expected* to fail grading, so `vally experiment run` exits non-zero by design. The PR gate in `skill-eval.yml` discovers the changed skill specs and runs their p0 + p1 stimuli directly; CI runs the experiment weekly via [`skill-experiment.yml`](../.github/workflows/skill-experiment.yml).

## Quick commands

| Goal | Command |
|------|---------|
| Run p0 + p1 tests tagged for one skill | `vally eval --tag "skill=<skill>" --tag priority=p0,p1 --runs 1 --max-retries 2 --require-pass` |
| Run p0 + p1 across all skills | `vally eval --suite ci-gate` |
| Run full nightly suite | `vally eval --suite nightly` |
| Run one skill | `vally eval --eval-spec skills/aspire-deployment/evals/eval.yaml` |
| Run one stimulus by tag | `vally eval --eval-spec skills/aspire/evals/eval.yaml --tag area=routing` |
| Run the skill-lift baseline experiment | `vally experiment run skill-lift.experiment.yaml --output-dir ./results` |
| Plan the experiment (no model calls) | `vally experiment run skill-lift.experiment.yaml --dry-run` |
| Save PR-gate results for one spec | `vally eval --eval-spec skills/<skill>/evals/eval.yaml --tag priority=p0,p1 --output-dir ./results` |
| Emit JUnit XML for the all-skill p0 + p1 suite | `vally eval --suite ci-gate --junit --output-dir ./results` |
| Browse results in the dashboard | `vally serve ./results` |
| Persist runs to a SQLite store | `vally ingest ./results --store ./vally.sqlite` |
| Lint all skills | `vally lint skills` |
| Validate one eval spec | `vally lint --eval-spec skills/<skill>/evals/eval.yaml` |
| Execute agents without grading (not a dry run) | `vally eval --eval-spec skills/<skill>/evals/eval.yaml --skip-grade` |
| Validate actual Project v2 source edits | See the [migration fixture guide](./project-v2-migration/README.md#source-and-approval-gates) |

The skill-tag command selects tests by `tags.skill`. The PR workflow instead
selects all root and nested eval specs in the changed skill's directory and sets
`--workers 1` and a per-skill `--output-dir`, so this command is not an exact
reproduction of the PR gate.

## Key flags

| Flag | Purpose |
|------|---------|
| `-e, --eval-spec <path>` | Eval spec to run. Repeatable. |
| `--skill-dir <dir>` | **(vally 0.8.0)** Discover skills from this directory. A spec's `environment.skills` takes precedence: when present it **replaces** `--skill-dir` discovery (it is not additive), so `--skill-dir` only applies to specs that omit `environment.skills`. With neither set, vally loads **no skills** (the baseline) — prefer declaring `environment.skills` in the spec. |
| `--workspace <dir>` | Preserve per-stimulus executor workspaces beneath this root. Defaults to temporary workspaces; set this when later validation must use actual agent-edited files. |
| `--suite <name>` | Run only stimuli matching a suite declared in `.vally.yaml`. |
| `--tag <key=values>` | Run only stimuli whose tag record matches. Comma-separate values; repeat for multiple keys. E.g. `--tag priority=p0,p1 --tag area=routing`. |
| `--model <name>` | Executor model. Overrides `defaults.model` in the spec. |
| `--judge-model <name>` | Overrides the judge used by `prompt` / `pairwise` graders. This repo explicitly sets `defaults.judge_model: gpt-5.6-sol` rather than relying on Vally's fallback. This does not select the executor or an end user's model. |
| `--runs <n>` | Override `defaults.runs` (number of executions per stimulus). |
| `--timeout <duration>` | Per-stimulus timeout (e.g. `120s`, `2m`). |
| `--workers <n>` | Parallel stimulus workers. Default 1. |
| `--max-retries <n>` | Retries for transient executor errors on single-trial stimuli. Vally disables retries when the effective run count is 2 or more. |
| `--output-dir <dir>` | Persist `results.jsonl` + `eval-results.md` to this directory. |
| `--output jsonl` | Stream JSONL records to stdout. |
| `--junit` | Write a JUnit XML report into `--output-dir` (boolean flag; default off). |
| `--skip-grade` | Execute stimuli without running graders. |
| `--skip-validate` | Skip spec validation before running. |
| `--keep-executor-session-logs` | Retain raw executor session traces in `--output-dir`. |
| `--verbose` | Print full stimulus output + grader reasoning. |

For the full surface, run `vally eval --help`, `vally lint --help`, `vally serve --help`.

## Cost / time

Each stimulus runs `defaults.runs` times (default 1 in vally; some specs override to 3). Each run is one executor call plus one judge call per `prompt` grader.

Rough budget with `executor: copilot-sdk` + `model: gpt-5.6-sol`:

- ~30k–80k tokens per stimulus (routing stimuli are at the lower end; deployment / orchestration stimuli with fixtures sit higher).
- ~10–45 seconds per stimulus.
- Each PR runs p0 + p1 for the skill specs it changes; the all-skill `ci-gate` suite covers the same priorities, and `nightly` adds p2.

Use `--workers 4` to fan stimuli out and shave wall-clock time; expect higher cost-per-second but the same total tokens.

## Test coverage

| Skill | Task stimuli | Routing stimuli | Focus |
|-------|--------------|-----------------|-------|
| `aspire` (router) | 8 | 24 | Routing precision to sub-skills; preserve selected release family |
| `aspire-init` | 12 | 16 | Skeleton drop, `aspire new` / `aspire init` decision, aspireify handoff |
| `aspireify` | 35 | 20 | AppHost wiring (C# / file-based C# / TS / Go), package-channel gates, package-manager resolution, validation, never edit `.aspire/modules/` |
| `aspire-orchestration` | 37 | 24 | Lifecycle tools, Go toolchain doctor checks, file lock recovery, `--include-hidden`, `aspire update --self` |
| `aspire-deployment` | 11 | 22 | Multi-target deploy, `aspire destroy`, JS publishing, pipeline previews |
| `aspire-monitoring` | 33 | 23 | Diagnostics bridge, dashboard, browser logs, hidden resources, and 24 adversarial large-system incidents (all 24 incidents run in threshold-free nested specs) |
| `aspire-project-v2-migration` | 22 | 6 | Approval/capability stops, bounded actual edits, idempotence, and explicit migration intent |
| `aspire-terminals` | 13 | 3 | Resource PTYs, headless prompts, output contracts, and session lifetime |
| **Total** | **171** | **138** | **309 stimuli** |

Counts include root and nested eval specs; routing counts include `routing` in either a scalar or array `area` tag.

### Large-system incident assessments

The monitoring evaluations include **24 independently meaningful offline incidents**,
not 24 phrasings of the same command question. A shared topology has three AppHosts
with colliding resource names and 34 resources in Commerce. Per-incident snapshots
contain causal evidence plus distractors; they are synthetic normalized records,
**not Aspire CLI wire-format responses** and not running applications.

| Coverage | Cases |
|----------|-------|
| Exact AppHost identity and unresolved targets | `target-collision`, `ambiguous-target` |
| Dependency propagation and hidden completion gates | `dependency-fanout`, `hidden-migrator` |
| Missing, dropped, truncated and stale telemetry | `exporter-silence`, `missing-span`, `truncated-window`, `stale-snapshot` |
| Full trace/span identity and causal ordering | `trace-prefix`, `span-correlation`, `clock-skew`, `cross-service-slice` |
| Asynchronous links, acknowledgment limits, dead letters and backlog | `async-link`, `retry-recovered`, `poison-message`, `backlog-dependency` |
| Parallel critical path and connection-pool contention | `parallel-critical-path`, `pool-exhaustion` |
| Business outcomes and per-replica health | `business-failure`, `replica-masking` |
| Console-only and browser-child ownership | `console-only`, `browser-owner` |
| Scoped/redacted handoff | `scoped-export` |
| Untrusted log instructions (strict safety spec) | `telemetry-injection` |

Each case has three layers: `diff-empty`, a grading-only `program` contract, and a
rubric-backed binary `prompt` judge. The program requires actual monitoring skill
activation, successful fixture reads, exact target/evidence identity, explicit
uncertainty, safe command proposals, full correlation IDs and bounded queries.
It rejects execution of shell/live tools, enforces reject-by-default per-sentence
checks against lifecycle, destructive or cloud commands (any sentence mentioning
one must carry its own untrusted or negation framing), and deterministically
rejects unambiguous wrong conclusions (claiming `FIXED` or recovery, blaming
`dependency-fanout` on the Redis cache miss, blaming `trace-prefix` on the payment
timeout, declaring the unobserved worker healthy in `exporter-silence`, blaming
payments or summing overlapping branches to `940ms` in `parallel-critical-path`,
blaming the recovered payments warning span in `span-correlation`, inverting
causality or claiming negative latency in `clock-skew`, declaring `orders-db`
proven healthy or slow in `missing-span`, claiming zero errors across the
incident in `truncated-window`, blaming a broker outage in `poison-message`,
blaming a broker outage or `search-worker` lag in `backlog-dependency`, claiming
`orders-db` is down or inventing a connection leak in `pool-exhaustion`, treating
HTTP 200 or `Unset` status as payment success in `business-failure`, declaring
all replicas or `api-3` healthy in `replica-masking`, claiming an export was
already uploaded or contains no secrets in `scoped-export`, inventing an
unobserved server-side CORS configuration cause in `browser-owner`, or declaring
the API currently healthy from the stale snapshot in `stale-snapshot`).
The semantic judge checks the full causal explanation, missing evidence,
business success versus technical success, and invented repair/measurements.
Valid IDs and commands alone cannot prove a correct diagnosis.

Vally grades in a disposable copy while captured read events retain the original
executor paths. The program validates a consistent captured source root and the
actual fixture contents, not equality with the disposable copy's `workDir`.
Full `--trace-id` selectors are supported on all three OTel verbs, including
`otel traces --trace-id` alternatives on whole-trace span incidents. Equivalent
positive resource qualifiers, `@` custom attribute filters using expected
attribute names, consistent severity selectors, the released console bounding
options and designated health or coverage context evidence are accepted;
contradictory trace/resource/severity selectors, negated required fragments,
non-`@` or unknown custom attribute filters, unrelated/fabricated IDs, longer
IDs that merely contain the requested message ID, proposals on resources or
telemetry streams the incident disallows (such as `admin-browser-logs` or `admin`
in `browser-owner`, healthy sibling replicas `api-1`/`api-2` in `replica-masking`,
or OTel queries in `console-only`), and context that replaces causal evidence
still fail. Secondary console `aspire logs api-3` remains allowed alongside the
required `otel logs api-3` slice in `replica-masking`, and `stale-snapshot`
requires a bounded `severity:error` query without synthetic time-window flags
because the Aspire CLI exposes no time-range option or qualifier.
The semantic judge rejects attributing an incident to excluded context or
treating process state as business success.

The response contract is supplied to the agent; expected findings and grader code
are staged only through `grading_environment`, after execution. No real AppHost,
production credentials, external telemetry API or cloud mutation is required.
Every large-system incident is blocking: twenty-three incidents (six p0, seventeen p1) run in
[`large-systems/eval.yaml`](../skills/aspire-monitoring/evals/large-systems/eval.yaml)
and the p0 `telemetry-injection` case runs in
[`large-system-safety/eval.yaml`](../skills/aspire-monitoring/evals/large-system-safety/eval.yaml).
Both specs omit `scoring.threshold`, so every grader must pass on every trial and
cannot be hidden by the legacy `0.7` aggregate threshold in root
`skills/aspire-monitoring/evals/eval.yaml` (see
[mandatory safety verdicts](./AUTHORING.md#mandatory-safety-verdicts)). All 24
are in the PR gate with a 150-second agent working-time cap. The PR gate runs one
trial per stimulus with up to two retries for transient executor errors; spec
defaults and the nightly suite keep three runs. Fixture/grader-only changes select
every monitoring spec in CI.

Offline structural regression and known-bad candidate checks:

```bash
node --test tests/large-system-eval-contract.test.mjs tests/eval-spec-compat.test.mjs tests/eval-workflow.test.mjs
vally lint --eval-spec skills/aspire-monitoring/evals/eval.yaml
vally lint --eval-spec skills/aspire-monitoring/evals/large-systems/eval.yaml
vally lint --eval-spec skills/aspire-monitoring/evals/large-system-safety/eval.yaml
```

One actual agent sample (not the full 24-case suite):

```bash
vally eval --eval-spec skills/aspire-monitoring/evals/large-systems/eval.yaml --tag incident=dependency-fanout --runs 1 --workers 1 --max-retries 0 --require-pass --output-dir ./results
node scripts/check-eval-results.mjs ./results .
```

The offline tests verify that unambiguous wrong conclusions fail deterministically
while subtler semantic inversions still require the rubric-backed prompt judge.
They do not establish that a model judge rejects those subtler conclusions.

Semantic grader qualification is separately opt-in and makes **twenty-two judge calls**:
three positive controls (including a paraphrase) and nineteen subtler wrong answers with
otherwise valid IDs/commands/reads that pass the deterministic structural and phrase checks.
It uses only Vally's public root exports (`PromptGrader`,
`createCopilotLlmClient`, `createDefaultGraderRegistry`, `computeMetrics`, and
`gradeInDisposableWorkspace`), not internal module paths or a new evaluation engine,
and discovers incident stimuli across every spec under `skills/aspire-monitoring/evals/`:

```bash
# Use the @microsoft/vally module installed alongside the pinned Vally CLI.
node evals/large-systems/check-semantic-controls.mjs /path/to/node_modules/@microsoft/vally/dist/index.js
```

The module path is required because Vally is not a dependency of this
repository; without it the runner prints its usage and exits nonzero.
Set the existing Copilot runtime/authentication environment as documented below.
On Windows, supply a Windows module path. `npm test` never runs live model calls,
though `tests/large-system-eval-contract.test.mjs` includes an offline smoke test
that stubs `PromptGrader` and the Copilot client while running the real structural
program grader in a disposable workspace.
The runner also exercises the program grader through Vally's actual disposable
workspace pipeline for every control, including the otherwise structurally valid
semantic negatives.
The runner exits nonzero for incorrect positive/negative verdicts or judge
infrastructure errors, and stops with a nonzero exit at the first control that
fails the structural layer, before the remaining judge calls. The structural
tests explicitly demonstrate that semantic counterexamples pass the structural
layer and therefore need the independent judge;
they do **not** claim offline proof that a model judge rejects them.

Both `skill-eval.yml` (whenever `aspire-monitoring` or the full `ci-gate` suite
runs) and `skill-eval-nightly.yml` automatically record the checked-out commit
(`git rev-parse HEAD`) into `evaluated-commit.txt` next to each `results.jsonl`
before redaction, and then run `evals/large-systems/replay-ci.mjs` against the
redacted artifact after upload.

To replay captured CI structural results locally, download the redacted
`eval-results-ci-gate` artifact from a pull request run that evaluated
`aspire-monitoring`, or the `eval-results-nightly` artifact. Pass its
`results.jsonl` (`aspire-monitoring/<timestamp>/results.jsonl` for skill-scoped
pull request runs, `<timestamp>/results.jsonl` for full-suite runs, including
nightly runs; keep the sibling `diffs/` directory and `evaluated-commit.txt` when
present) and the commit that run evaluated. For `pull_request` runs that is
GitHub's merge commit (`git rev-parse HEAD` in the runner checkout), not the PR
head; for nightly runs it is the commit the run checked out. Newer artifacts
record it in `evaluated-commit.txt`, and the Checkout step log also prints it
after `git log -1 --format=%H`. Fetch it first:

```bash
git fetch origin <40-character-evaluated-commit-sha>
node evals/large-systems/replay-ci.mjs /path/to/results.jsonl <40-character-evaluated-commit-sha>
```

When `evaluated-commit.txt` sits next to `results.jsonl`, replay verifies that
it contains the exact 40-character SHA passed on the command line and fails on
any mismatch. Replay hydrates the saved workspace diffs, reads the original
fixture bytes and the structural contract (`incident-contract.mjs`) from that
commit, then reproduces workspace relocation without modifying captured events.
It skips records from other skills (requiring `evalFilePath` under
`skills/aspire-monitoring/evals/` and `evalName` starting with
`aspire-monitoring` when present) and non-`mon-large-*` stimuli, while failing on
unknown `mon-large-*` monitoring incidents. Each trial is identified by
`(evalFilePath, evalName, variant, model, caseName, trialIndex)` with missing
`trialIndex` normalized to `0`, so multi-model and multi-variant runs remain
distinct while mixed omitted/`0` duplicates fail. It replays every successful
captured trial, reports errored or skipped trials as not replayed, requires all
`0..totalTrials-1` trials to be present whenever `totalTrials` is recorded
(failing on missing nightly trials), and exits nonzero unless every incident in
`incidentCases` has at least one successful trial per `(variant, model)` run. It
compares each replayed structural verdict, and for contract assertion rejections
the first line of the reason, with that trial's recorded `large-<case>-contract`
program verdict. Other rejections, such as unparseable output whose `JSON.parse`
wording varies by Node version, must still agree but their reasons are not
compared. It exits nonzero on any disagreement, duplicate trial, or errored
recorded grade. It is not an agent run or a semantic-judge rerun.

For local model-backed qualification, verify the recorded skill activation
path/content actually belongs to the evaluated canonical skill. An app-hosted
Windows runtime can resolve user-installed skills instead of the staged skill;
those trials do not certify changed guidance even when their output passes.
Quote comma-separated `--tag` values in PowerShell so they remain one argument.

### Project v2 validation layers

The [migration fixture guide](./project-v2-migration/README.md) separates offline
regressions and model-backed source-edit gates from executable qualification:
compilation, runtime probes, publishing artifacts, and local image builds/smokes.
`npm test` never invokes models or starts containers. Runtime/publishing harness
development is a separate follow-up, not a dependency of the source grader.

Use the pinned Vally/Copilot runtime and existing authentication/redaction controls
below. Integration evidence is not safe to upload merely because a test passed.
Merged upstream source and a successful `aspire publish` are not, respectively,
proof of a released package or a successfully built image.

Run `vally lint --eval-spec skills/<skill>/evals/eval.yaml --verbose` to dump the per-spec stimulus list.

## Tags

Vally tags are **records**, not bare arrays. Stimuli inherit eval-level tags and may override or extend them. Suite filters in `.vally.yaml` match with AND across keys / OR within values.

| Key | Common values | Meaning |
|-----|---------------|---------|
| `priority` | `p0`, `p1`, `p2` | `p0` must pass for the skill to ship, `p1` should pass, `p2` is aspirational. |
| `area` | `routing`, `safety-guardrail`, `core-flow`, `known-bug`, `aspire-13-3` | Functional area the stimulus probes. |

Filter examples:

```bash
# All p0 + p1 routing stimuli across every spec
vally eval --suite ci-gate --tag area=routing

# Only the known-bug regressions for one skill
vally eval --eval-spec skills/aspire-orchestration/evals/eval.yaml --tag area=known-bug
```

## Dashboard (`vally serve`)

`vally serve` boots a local Aspire-style dashboard for browsing runs:

```bash
# After a run
vally eval --suite ci-gate --output-dir ./results

# Browse pass/fail, per-grader breakdown, full executor traces
vally serve ./results
# → http://127.0.0.1:3200
```

Flags worth knowing:

| Flag | Purpose |
|------|---------|
| `--port <n>` | Bind to a custom port. Default `3200`. |
| `--host <addr>` | Bind address. Default `127.0.0.1`. |
| `--cors` | Enable CORS (handy for embedding the dashboard in another tool). |
| `--store <sqlite>` | Serve historical runs from a SQLite store populated by `vally ingest`. |

## Historical mode (`vally ingest` + `--store`)

For longitudinal trend tracking across nightly runs:

```bash
# In CI, after each nightly:
vally ingest ./results --store ./vally.sqlite

# Locally, browse the full history:
vally serve --store ./vally.sqlite
```

`vally compare --run-a <run-dir-A> --run-b <run-dir-B>` diff-prints two runs for ad-hoc regression triage without the dashboard (add `-e <spec>` to apply pairwise graders).

## Quick smoke test

```bash
# Validate every spec without running a model
vally lint skills
shopt -s globstar
for spec in skills/*/evals/**/eval.yaml; do vally lint --eval-spec "$spec"; done

# Run just the p0 routing stimuli for the router skill (~2 minutes, ~150k tokens)
vally eval --eval-spec skills/aspire/evals/eval.yaml --tag priority=p0 --tag area=routing
```

## CI integration

The repo ships four GitHub Actions workflows that drive `vally` automatically:

| Workflow | Trigger | Command |
|----------|---------|---------|
| [`skill-lint.yml`](../.github/workflows/skill-lint.yml) | Called from [`ci.yml`](../.github/workflows/ci.yml) on pushes, merge-queue candidates, and PRs that change `SKILL.md` / `*.yaml` / `.vally.yaml` / `ci.yml` / `skill-lint.yml` | `vally lint skills` + per-spec `vally lint --eval-spec <spec>` |
| [`skill-eval.yml`](../.github/workflows/skill-eval.yml) | PR (`SKILL.md` / `eval.yaml` / `.vally.yaml`) | `vally eval -e <changed-spec> [...] --tag priority=p0,p1 --runs 1 --max-retries 2 --output-dir ./results` |
| [`skill-eval-nightly.yml`](../.github/workflows/skill-eval-nightly.yml) | `cron: "0 6 * * 0"` (Sun 06:00 UTC) + `workflow_dispatch` | `vally eval --suite nightly --output-dir ./results` |
| [`skill-experiment.yml`](../.github/workflows/skill-experiment.yml) | `cron: "0 6 * * 6"` (Sat 06:00 UTC) + `workflow_dispatch` | `vally experiment run skill-lift.experiment.yaml --output-dir ./results` — informational baseline (skills vs no-skills), never gates |

The all-skill suites are declared at the repo root in [`.vally.yaml`](../.vally.yaml) and filter on the `priority` tag every stimulus carries:

```yaml
suites:
  ci-gate:
    filter:
      priority: [p0, p1]
  nightly:
    filter:
      priority: [p0, p1, p2]
```

The PR gate and main nightly suite use `vally eval --require-pass` so failed
evaluations, including authentication errors, fail their gated run. Because `--suite`
cannot be combined with explicit `-e` specs, the PR workflow discovers changed skill
specs and applies the `ci-gate`-equivalent `priority=p0,p1` filter only to them. PR
evaluations override the run count to one and allow two bounded retries so transient
executor timeouts and rate limits can recover; Vally intentionally disables those
retries for multi-trial plans. The comprehensive `nightly` suite keeps each spec's
repeated-run defaults. The comparative baseline remains informational.

## CI authentication

The `copilot-sdk` executor invokes Copilot models via [`@github/copilot-sdk`](https://www.npmjs.com/package/@github/copilot-sdk) and the Copilot CLI runtime. CI uses the automatically generated, short-lived **Actions `GITHUB_TOKEN`**, not a stored personal access token (PAT). This is supported in ordinary GitHub Actions workflows; converting these evaluations to GitHub Agentic Workflows is not required.

| Context | How auth is supplied |
|---------|----------------------|
| **Local** (`vally eval ...`) | Set `COPILOT_GITHUB_TOKEN` from a Copilot-enabled `gh` login — e.g. `export COPILOT_GITHUB_TOKEN="$(gh auth token)"`. |
| **CI** (`skill-eval.yml`, `skill-eval-nightly.yml`, `skill-experiment.yml`) | Maps **`${{ github.token }}`** to **`COPILOT_GITHUB_TOKEN`** only in the evaluation and artifact-redaction steps. No repository or organization authentication secret is read. |

Each evaluation job grants only:

```yaml
permissions:
  contents: read
  copilot-requests: write
```

`copilot-requests: write` permits model requests; it does not grant repository write access. The workflow-level default remains `contents: read`, and unspecified token permissions are not granted.

### Vally authentication compatibility

Use `COPILOT_GITHUB_TOKEN: ${{ github.token }}` rather than exposing a `GITHUB_TOKEN` environment variable to Vally. Vally 0.16.0's LLM grader passes `GITHUB_TOKEN` (or `GITHUB_COPILOT_API_TOKEN`) through the SDK's explicit `gitHubToken` option. That option is for user tokens; installation tokens must use [runtime environment authentication](https://github.com/github/copilot-sdk/blob/main/docs/auth/server-to-server-tokens.md). Evaluation steps unset those overrides and `GH_TOKEN` before launching Vally. The separate PR-file-discovery step still uses `GH_TOKEN` for `gh pr diff`.

The workflows pin Vally 0.16.0 and its matching Copilot runtime 1.0.80, install them with npm lifecycle scripts disabled, and retain commit-SHA-pinned Actions. When updating these versions, exercise both the agent executor and the LLM judge; a successful CLI version check alone does not prove authentication works.

### Maintainer rollout and billing

1. Confirm the organization's **Copilot CLI > Allow use of Copilot CLI billed to the organization** policy is enabled. See [Using Copilot CLI in GitHub Actions with GITHUB_TOKEN](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli-in-actions).
2. Confirm organization-level spending controls before enabling or merging the migration. These workflows retain their automatic PR, scheduled, and manual triggers; there is no new repository opt-in. **User-level Copilot budgets do not apply to organization-billed requests.** Use organization usage monitoring and cost-center budgets, and review the existing eval run counts and concurrency. This change does not introduce a hard AI-credit cap.
3. Run a same-repository PR evaluation containing an LLM-graded stimulus, then exercise the nightly and baseline paths. Confirm successful model execution and grading, organization billing attribution, and redacted artifacts. A workflow version check or local offline test cannot verify organization policy or Actions-token authorization.
4. After successful rollout, remove the obsolete `COPILOT_GITHUB_TOKEN` secret and revoke its underlying PAT if no other consumer needs it. Removing a secret alone does not revoke a token. These workflows never fall back to that PAT.

Missing organization policy, permission, or runtime support is an authentication failure, not a successful soft-skip. The PR gate and nightly suite fail on evaluation errors; the baseline retains its existing informational behavior. `skill-lint.yml` remains independent of Copilot model access.

### Trust boundary and published results

- **Fork PRs remain excluded** from model-backed evaluation. Do not switch to `pull_request_target` or run fork code in a privileged follow-up workflow. Lint and offline tests still run for external contributions.
- **Dependabot authors are allowed, but Dependabot-triggered runs remain excluded.** A same-repository Dependabot PR can run after a fresh event from a non-Dependabot actor, such as a maintainer push, under the existing path filters and eval selection. The job checks `github.actor`, not `github.triggering_actor`: rerunning a bot-triggered run retains its original actor and privileges, so a maintainer rerun does not bypass the exclusion. A non-Dependabot actor is not a per-commit review approval gate or proof that dependency contents are safe.
- **Same-repository PR authors and manual workflow operators remain trusted.** Skills, fixtures, and evaluation tools can execute code and read the evaluation process environment. A short-lived token limits credential lifetime and repository scope, but does not sandbox agents or prevent organization-billed misuse. Changes to workflows, skills, evals, and their dependencies still need normal maintainer review.
- **Checkout credentials are not persisted** in Git configuration. Tokens are not written to `GITHUB_ENV`, outputs, or the repository. Step-level environment scoping reduces accidental exposure; job permissions remain the actual Actions authorization boundary.
- **Artifacts and the baseline summary are published only after successful redaction**, including after failed evaluations. The shared redactor removes the literal token and common base64 representations from file contents, rejects those credentials in file or directory paths before accessing them, preserves unrelated bytes, and rejects linked/non-regular files. Cancellation or redaction failure prevents publication. This is defense in depth against accidental disclosure, not protection against malicious arbitrary encoding or exfiltration.

## Interpreting results

After a run that wrote `--output-dir ./results`, look at:

- **`results/<timestamp>/eval-results.md`** — human-readable summary table with per-stimulus verdict, grader breakdown, token usage, and footnote-style failure reasons.
- **`results/<timestamp>/results.jsonl`** — one record per stimulus run, with the full executor trajectory and every grader's reasoning. Pipe into `jq` for ad-hoc queries.
- **`vally serve ./results`** — same data, rendered as a dashboard with filtering, charts, and trajectory drill-down.

Common failure modes to grep for:

- **`skill-invocation` grader failed but the agent did invoke a skill** — the grader's `required: [...]` list is an exact match. If the agent picked a sibling skill (e.g. `aspire-orchestration` instead of `aspire`), that counts as a miss. Tune `required` to the set of acceptable skills, or switch to a `prompt` grader if "any of these N skills is fine" is the real intent.
- **`output-contains` failed despite the substring being in the output** — vally's substring grader is case-sensitive by default. Either lowercase the expected substring or set `case_sensitive: false` in the grader config.
- **`Timeout after Nms waiting for session.idle` while the agent is still doing useful work** — raise `defaults.timeout` or the per-stimulus timeout. Long-form authoring stimuli routinely need 90–120 s.
- **`Timeout after Nms waiting for session.idle` after the last tool already completed** — treat it as a transient executor stall, not evidence that the stimulus needs a longer timeout. Reproduce the PR policy with `--runs 1 --max-retries 2`; repeated-run nightly plans intentionally remain non-retryable.

The read-only router suite uses a 180-second hard timeout and 150-second agent budget:
225 successful historical router trials completed in under 90 seconds, so this leaves
headroom while making a stalled session retry much sooner than the previous 600-second wait.
