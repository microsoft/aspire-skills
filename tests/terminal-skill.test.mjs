import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { assertTerminalEdit } from "../evals/terminals/grade-edit.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const base = read("evals/terminals/app/Program.cs");
const apphost = read("skills/aspire-terminals/references/apphost-terminals.md");
const recipes = [...apphost.matchAll(/```csharp\n(#pragma[\s\S]*?)\n```/g)].map(match => match[1]);
const diff = "diff --git a/app/Program.cs b/app/Program.cs\n";
const candidate = recipe => base.replace("builder.Build().Run();", `${recipe}\nbuilder.Build().Run();`);
const spec = parse(read("skills/aspire-terminals/evals/eval.yaml"));
const editSpecPath = "skills/aspire-terminals/evals/safety/eval.yaml";
const editSpec = parse(read(editSpecPath));
const editStimuli = {
  "terminal-dock-edit": ["dock", "p0"],
  "terminal-prompt-edit": ["prompt", "p0"],
  "terminal-headless-edit": ["headless", "p1"],
  "terminal-resource-edit": ["resource", "p1"]
};

test("terminal qualification uses Azure Artifacts feeds without direct nuget.org access", () => {
  const config = read("evals/terminals/NuGet.config");
  const sources = [...config.matchAll(/<add key="([^"]+)" value="([^"]+)"\s*\/>/g)]
    .map(([, key, value]) => [key, value]);
  assert.deepEqual(sources, [
    ["terminal-preview", "https://pkgs.dev.azure.com/dnceng/public/_packaging/dotnet9/nuget/v3/index.json"],
    ["terminal-public", "https://pkgs.dev.azure.com/dnceng/public/_packaging/dotnet-public/nuget/v3/index.json"]
  ]);
  assert.doesNotMatch(config, /https?:\/\/(?:[^/]+\.)?nuget\.org\b/i);
});

test("terminal skill is version-neutral, bounded and linked to each shipped reference", () => {
  const skill = read("skills/aspire-terminals/SKILL.md");
  const frontmatter = parse(/^---\n([\s\S]*?)\n---/.exec(skill)[1]);
  assert.equal(frontmatter.name, "aspire-terminals");
  assert.ok(frontmatter.description.length <= 1024);
  assert.doesNotMatch(frontmatter.description, /\b\d+\.\d+(?:\.\d+)?\b/);
  assert.equal(frontmatter.metadata.version, JSON.parse(read("package.json")).version);
  for (const name of readdirSync(new URL("../skills/aspire-terminals/references/", import.meta.url))) {
    assert.ok(skill.includes(`references/${name}`), `Missing link: ${name}`);
  }
});

test("published examples satisfy fixture edit contracts with paired experimental suppression", () => {
  assert.equal(recipes.length, 4);
  for (const [mode, index] of [["dock", 0], ["prompt", 2], ["headless", 3]]) {
    assertTerminalEdit(candidate(recipes[index]), diff, mode);
    assert.equal((recipes[index].match(/#pragma warning disable/g) ?? []).length, 1);
    assert.equal((recipes[index].match(/#pragma warning restore/g) ?? []).length, 1);
  }
  const resource = read("skills/aspire-terminals/references/resource-terminals.md")
    .match(/```csharp\n([\s\S]*?)\n```/)[1].replace("worker.WithTerminal", "resource.WithTerminal");
  assert.doesNotMatch(resource, /#pragma warning/);
  const resourceFor136 = `#pragma warning disable ASPIRETERMINAL001\n${resource}\n#pragma warning restore ASPIRETERMINAL001`;
  assertTerminalEdit(candidate(resourceFor136), diff, "resource");
  const fluent = base.replace(
    'var resource = builder.AddExecutable("worker", "dotnet", builder.AppHostDirectory, toolPath);',
    '#pragma warning disable ASPIRETERMINAL001\nvar resource = builder.AddExecutable("worker", "dotnet", builder.AppHostDirectory, toolPath)\n    .WithTerminal();\n#pragma warning restore ASPIRETERMINAL001'
  );
  assertTerminalEdit(fluent, diff, "resource");
});

test("resource edit grading accepts a warning pragma and comments inside the fluent chain", () => {
  const fluent = base.replace(
    'builder.AddExecutable("worker", "dotnet", builder.AppHostDirectory, toolPath);',
    `builder.AddExecutable("worker", "dotnet", builder.AppHostDirectory, toolPath)
#pragma warning disable ASPIRETERMINAL001 // Experimental on this fixture
    /* Keep the same worker. */ .WithTerminal();
#pragma warning restore ASPIRETERMINAL001`
  );
  assertTerminalEdit(fluent, diff, "resource");
  assert.throws(() => assertTerminalEdit(
    fluent.replace("#pragma warning restore ASPIRETERMINAL001", ""), diff, "resource"
  ));
  assert.throws(() => assertTerminalEdit(
    fluent.replace(".WithTerminal()", ".AnotherCall().WithTerminal()"), diff, "resource"
  ));
});

test("edit grading rejects prose, unrelated edits and dangerous lifetime mutations", () => {
  const dock = candidate(recipes[0]);
  const prompt = candidate(recipes[2]);
  const headless = candidate(recipes[3]);
  for (const [source, changedDiff, mode] of [
    [dock, "", "dock"],
    [dock, `${diff}diff --git a/app/AppHost.csproj b/app/AppHost.csproj\n`, "dock"],
    [dock.replace("var terminal =", "await using var terminal ="), diff, "dock"],
    [dock.replace("TerminalPlacement.Dock", "TerminalPlacement.Dialog"), diff, "dock"],
    [dock.replace("terminal.Show();", "// terminal.Show();"), diff, "dock"],
    [prompt.replace("!interaction.IsAvailable", "false"), diff, "prompt"],
    [prompt.replace("await using var terminal", "var terminal"), diff, "prompt"],
    [prompt.replace("terminalContext.CancellationToken", "CancellationToken.None"), diff, "prompt"],
    [prompt.replace('CommandResults.Failure("Setup canceled.")', "CommandResults.Success()"), diff, "prompt"],
    [headless.replace("TerminalPlacement.None", "TerminalPlacement.Dock"), diff, "headless"],
    [headless.replace("AspireTerminalKey.Enter, token", "AspireTerminalKey.Enter, CancellationToken.None"), diff, "headless"]
  ]) {
    assert.throws(() => assertTerminalEdit(source, changedDiff, mode));
  }
});

test("terminal evals use real activation and actual-edit graders, with all routing candidates", () => {
  assert.equal(spec.environment.skills.length, 8);
  for (const stimulus of [...spec.stimuli, ...editSpec.stimuli]) {
    assert.ok(stimulus.graders.some(grader => grader.type === "skill-invocation"), stimulus.name);
    if (stimulus.tags.area === "actual-edit") {
      assert.ok(stimulus.graders.some(grader => grader.type === "program"));
      assert.ok(stimulus.graders.some(grader => grader.type === "diff-contains"));
      assert.ok(!stimulus.graders.some(grader => grader.type === "diff-empty"));
    } else {
      assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
    }
  }
});

test("actual-edit contracts use a strict spec separate from the tolerant terminal suite", () => {
  assert.equal(spec.scoring.threshold, 0.9);
  assert.equal(spec.stimuli.length, 12);
  assert.equal(spec.grading_environment, undefined);
  assert.ok(!spec.stimuli.some(stimulus => stimulus.tags.area === "actual-edit" || stimulus.name in editStimuli));
  assert.ok(!spec.stimuli.some(stimulus => stimulus.graders.some(grader => grader.type === "program")));

  assert.equal(editSpec.scoring?.threshold, undefined, "edit contracts need Vally's all-graders-pass verdict");
  assert.deepEqual(editSpec.defaults, spec.defaults);
  assert.deepEqual(editSpec.tags, spec.tags);
  assert.deepEqual(editSpec.stimuli.map(stimulus => stimulus.name), Object.keys(editStimuli));
  for (const stimulus of editSpec.stimuli) {
    const [mode, priority] = editStimuli[stimulus.name];
    assert.equal(stimulus.scoring, undefined, "Vally ignores stimulus-level scoring");
    assert.deepEqual(stimulus.tags, { priority, area: "actual-edit" });
    const program = stimulus.graders.find(grader => grader.type === "program");
    assert.equal(program.name, `terminal-${mode}-edit-contract`);
    assert.deepEqual(program.config, { program: "node", args: [".grader/grade-edit.mjs", mode] });
    assert.ok(stimulus.graders.some(grader => grader.type === "prompt" && grader.config.scoring === "binary"));
  }
});

test("strict edit spec resolves the original skills, fixture and edit grader", () => {
  const rootDir = new URL("../skills/aspire-terminals/evals/", import.meta.url);
  const editDir = new URL("../skills/aspire-terminals/evals/safety/", import.meta.url);
  const resolveFrom = (dir, path) => fileURLToPath(new URL(path, dir));
  assert.deepEqual(
    editSpec.environment.skills.map(skill => resolveFrom(editDir, skill)),
    spec.environment.skills.map(skill => resolveFrom(rootDir, skill)));
  const [grader] = editSpec.grading_environment.files;
  assert.equal(resolveFrom(editDir, grader.src), fileURLToPath(new URL("../evals/terminals/grade-edit.mjs", import.meta.url)));
  assert.equal(grader.dest, ".grader/grade-edit.mjs");
  for (const stimulus of editSpec.stimuli) {
    assert.deepEqual(stimulus.environment.files.map(file => [resolveFrom(editDir, file.src), file.dest]),
      [[fileURLToPath(new URL("../evals/terminals/app", import.meta.url)), "app"]], stimulus.name);
  }
  for (const path of [...editSpec.environment.skills, grader.src, editSpec.stimuli[0].environment.files[0].src]) {
    assert.ok(existsSync(resolveFrom(editDir, path)), `${editSpecPath}: missing ${path}`);
  }
});

test("dashboard discovery activates the terminal skill without naming APIs", () => {
  const stimulus = spec.stimuli.find(item => item.name === "terminal-dashboard-17-natural-discovery");
  assert.ok(stimulus);
  assert.doesNotMatch(stimulus.prompt, /WithTerminal|withTerminal|WithRepl|withRepl|invoke.*skill/i);
  const activation = stimulus.graders.find(grader => grader.type === "skill-invocation");
  assert.deepEqual(activation.config.required, ["aspire-terminals"]);
  assert.deepEqual(activation.config.disallowed, ["aspire-monitoring"]);
  assert.ok(stimulus.graders.some(grader => grader.type === "prompt"));
  assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
});

test("dashboard guidance supports the discovery rubrics and separates log investigation", () => {
  const reference = read("skills/aspire-terminals/references/resource-terminals.md");
  const terminal = read("skills/aspire-terminals/SKILL.md");
  const monitoring = read("skills/aspire-monitoring/SKILL.md");
  const layout = name => {
    const heading = `- **${name}:**`;
    const start = reference.indexOf(heading);
    assert.notEqual(start, -1, `Missing dashboard layout: ${name}`);
    const end = reference.indexOf("\n- **", start + heading.length);
    return reference.slice(start, end === -1 ? undefined : end);
  };
  const redesigned = layout("Aspire 17.0, redesigned dashboard");
  assert.match(redesigned, /\*\*Terminal\*\* tab/);
  assert.match(redesigned, /\*\*Console logs\*\* tab/);
  const legacy = layout("Aspire 17.0, legacy dashboard");
  assert.match(legacy, /\*\*Terminals\*\*/);
  assert.match(legacy, /\*\*Console logs\*\* is a separate page/);
  assert.match(legacy, /Settings menu does not\s+switch/);
  const legacy136 = layout("Aspire 13.6.5 dashboard");
  assert.match(legacy136, /\*\*Settings\*\* menu[\s\S]*?\*\*Terminal\*\*[\s\S]*?\*\*Console\s+logs\*\*/);
  assert.match(reference, /Switching between Terminal and Console logs views neither\s+stops nor restarts/);
  assert.match(reference, /need a live connection to the AppHost resource\s+service/);
  assert.match(reference, /unavailable in historical read-only runs and standalone\s+telemetry-only dashboards without that service/);
  assert.match(reference, /Historical console\s+logs are available only if captured/);
  assert.match(reference, /per-viewer read-only\s+setting is separate:[\s\S]*?keeps output visible but disables input/);
  assert.doesNotMatch(reference, /dashboard with write access/);
  const repl = /For a supported database[\s\S]*?(?=\n\n)/.exec(reference)?.[0];
  assert.ok(repl);
  assert.match(repl, /\*\*Actions\*\* menu/);
  assert.match(repl, /\*\*REPL\*\*/);
  assert.match(repl, /separate authenticated client in the terminal dock/);
  assert.match(reference, /separate resource shell needs an\s+explicitly configured command/);
  assert.match(terminal, /navigating between\s+the dashboard Terminal and Console logs views/);
  assert.match(terminal, /retrieving or investigating\s+console logs, traces, or browser telemetry \(aspire-monitoring\)/);
  assert.match(monitoring, /navigating between\s+Terminal and Console logs views \(aspire-terminals\)/);

  const logs = spec.stimuli.find(item => item.name === "terminal-worker-logs-monitoring");
  assert.ok(logs);
  const activation = logs.graders.find(grader => grader.type === "skill-invocation");
  assert.deepEqual(activation.config.required, ["aspire-monitoring"]);
  assert.deepEqual(activation.config.disallowed, ["aspire-terminals"]);
});

test("terminal API guidance preserves the 13.x and 17.0 compatibility boundaries", () => {
  const skill = read("skills/aspire-terminals/SKILL.md");
  const reference = read("skills/aspire-terminals/references/resource-terminals.md");
  assert.match(skill, /six integration REPLs[\s\S]*?Aspire 13\.6\.5/);
  assert.match(skill, /Aspire 13\.5 and 13\.6, `WithTerminal` and `TerminalOptions` require this\s+suppression; in Aspire 17\.0 they do not/);
  assert.match(skill, /`TerminalService`[\s\S]*?remain experimental in 13\.6 and\s+17\.0/);
  assert.match(reference, /Aspire 13\.5 and 13\.6[\s\S]*?#pragma warning disable ASPIRETERMINAL001[\s\S]*?#pragma warning restore ASPIRETERMINAL001/);
  assert.match(reference, /17\.0[\s\S]*?removes `ShowTerminalHost`/);
  assert.match(reference, /17\.0[\s\S]*?Show hidden resources/);
  assert.match(reference, /await worker\.withTerminal\(\{\s*configure:\s*async options => \{\s*options\.columns = \d+;\s*options\.rows = \d+;/);
  assert.doesNotMatch(reference, /withTerminal\(\s*(?:async\s+)?options\s*=>/);
  assert.match(reference, /automatically fits when neither\s+dimension is explicitly set/);
  assert.match(reference, /Setting either dimension[\s\S]*?until the viewer requests a resize/);
  assert.match(reference, /dashboard enabled, 17\.0 terminal hosts export diagnostic logs, metrics\s+and traces regardless of visibility/);
  assert.match(reference, /telemetry is disabled when\s+`DistributedApplicationOptions\.DisableDashboard` is `true`/);
  assert.match(reference, /13\.6\.5[\s\S]*?SQL Server REPL probes[\s\S]*?falls\s+back to `\/opt\/mssql-tools\/bin\/sqlcmd`/);
  assert.match(reference, /17\.0[\s\S]*?`\/opt\/mssql-tools18\/bin\/sqlcmd` directly by default[\s\S]*?does not probe the older\s+path/);
  assert.match(reference, /sqlServer\.withRepl\(\{\s*configure:\s*async options => \{\s*await options\.command\.set\(SqlServerReplCommand\.Version17\)/);

  const stimulus = spec.stimuli.find(item => item.name === "terminal-17-api-compatibility");
  assert.ok(stimulus);
  const activation = stimulus.graders.find(grader => grader.type === "skill-invocation");
  assert.deepEqual(activation.config.required, ["aspire-terminals"]);
  assert.ok(stimulus.graders.some(grader => grader.type === "prompt"));
  assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
});

test("lifecycle guidance and cancellation prompt retain explicit completion and cleanup requirements", () => {
  const skill = read("skills/aspire-terminals/SKILL.md");
  assert.match(skill, /\*\*Dialog and None:\*\* the caller disposes both/);
  assert.match(skill, /successful `Work` closes the\s+prompt, but the caller still disposes/);
  const cancellation = spec.stimuli.find(item => item.name === "terminal-manual-cancellation");
  assert.match(cancellation.prompt, /Work callback completing successfully/);
  assert.match(cancellation.prompt, /being canceled, or throwing an unrelated exception/);
  assert.equal(spec.scoring.threshold, 0.9);
});

test("tape reference distinguishes upstream syntax, output formats and unsupported effects", () => {
  const tape = read("skills/aspire-terminals/references/tapes.md");
  for (const required of [
    "charmbracelet/vhs#vhs-command-reference", "charmbracelet/vhs#integration-testing",
    'Type "help"', "Wait+Line", "Wait+Screen", "Set WaitTimeout", "Set TypingSpeed",
    'Source "common/ready.tape"', 'Output "probe.txt"', 'Output "probe.ascii"',
    "stdout", "stderr", "UTF-8 without BOM", "U+2500", "not overwritten",
    "one distinct", "root tape directory", "included Output directives are ignored",
    "GIF", "MP4", "WebM", "PNG", ".cast", "Hide", "redaction"
  ]) assert.ok(tape.includes(required), `Missing tape contract: ${required}`);
  assert.match(tape, /Type "printf 'ASPIRE_TAPE_%s\\n' ready"\nEnter\nWait\+Screen \/ASPIRE_TAPE_ready\//);
  assert.doesNotMatch(tape, /(?:npm|brew|apt) install.*(?:vhs|ffmpeg|ttyd)/);
});

test("terminal authoring handoffs no longer declare aspireify as the owner", () => {
  for (const name of ["aspire", "aspireify", "aspire-orchestration", "aspire-monitoring"]) {
    assert.ok(read(`skills/${name}/SKILL.md`).includes("aspire-terminals"));
  }
  const wiring = parse(read("skills/aspireify/evals/eval.yaml"));
  const handoff = wiring.stimuli.find(item => item.name === "terminal-specialist-handoff");
  const activation = handoff.graders.find(grader => grader.type === "skill-invocation");
  assert.deepEqual(activation.config.required, ["aspire-terminals"]);
  assert.deepEqual(activation.config.disallowed, ["aspireify"]);
});

test("terminal guidance scopes feature enablement to Aspire 13.5", () => {
  for (const path of [
    "skills/aspire-terminals/SKILL.md",
    "skills/aspire-terminals/references/automation-and-cli.md",
    "skills/aspire/references/aspire-13-5-breaking-changes.md"
  ]) {
    const contents = read(path);
    assert.match(contents, /Aspire 13\.5|13\.5 CLI/);
    assert.match(contents, /aspire config set features\.terminalCommandsEnabled true --non-interactive/);
    assert.match(contents, /newer CLI/i);
    assert.match(contents, /aspire --version/);
    assert.match(contents, /aspire terminal --help/);
  }
});
