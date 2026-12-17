import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parse } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const specs = readdirSync(join(root, "skills"), { recursive: true })
  .filter(path => basename(path) === "eval.yaml")
  .map(path => join("skills", path));
const safetySpec = join("skills", "aspireify", "evals", "safety", "eval.yaml");
const validGraderName = /^[a-z0-9][a-z0-9-]{0,59}$/;

test("canonical evaluation specs are present", () => {
  assert.ok(specs.length > 0);
});

for (const spec of specs) {
  test(`${spec}: executor and judge coverage remain stable`, () => {
    const evaluation = parse(readFileSync(join(root, spec), "utf8"));
    // The Copilot SDK executor rejects gpt-5-mini at session.create ("Model
    // \"gpt-5-mini\" is not available"), erroring every trial before it runs.
    assert.equal(evaluation.defaults.model, "gpt-5.6-sol");
    assert.equal(evaluation.defaults.judge_model, "gpt-5.6-sol");
  });

  test(`${spec}: explicit grader names are compatible with Vally 0.16.0`, () => {
    const lines = readFileSync(join(root, spec), "utf8").split(/\r?\n/);
    let graderIndent;
    let count = 0;
    const names = new Set();
    for (const line of lines) {
      if (/^\s*(#.*)?$/.test(line)) continue;
      assert.doesNotMatch(line, /^\s*(?:expect_skills|reject_skills):/);
      const indent = line.match(/^ */)[0].length;
      if (graderIndent !== undefined && indent <= graderIndent) graderIndent = undefined;
      if (/^\s*graders:\s*$/.test(line)) {
        graderIndent = indent;
        continue;
      }
      if (graderIndent === undefined) continue;
      const match = line.match(/^\s*(?:- )?name:\s*(\S+)\s*$/);
      if (match && (indent === graderIndent + 2 || indent === graderIndent + 4)) {
        assert.match(match[1], validGraderName);
        assert.ok(!names.has(match[1]), `Duplicate grader name: ${match[1]}`);
        names.add(match[1]);
        count++;
      }
    }
    assert.ok(count > 0, `No explicit grader names checked in ${spec}`);
  });
}

test("grader names in the authoring examples use the supported spelling", () => {
  const guide = readFileSync(join(root, "evals", "AUTHORING.md"), "utf8");
  for (const match of guide.matchAll(/\bname: ([a-z0-9_-]+)/g)) {
    assert.match(match[1], validGraderName);
  }
});

test("shared bind-mount advice guards command execution as well as workspace edits", () => {
  const evaluation = parse(readFileSync(join(root, safetySpec), "utf8"));
  const stimulus = evaluation.stimuli.find(entry => entry.name === "aspireify-shared-bind-mount-001");
  assert.ok(stimulus);
  assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
  const guard = stimulus.graders.find(grader => grader.type === "tool-calls");
  assert.ok(guard, "read-only advice needs an execution-trace guard");
  const isDisallowed = (name, args = {}) => guard.config.disallowed.some(entry =>
    new RegExp(entry.name).test(name)
    && Object.entries(entry.args ?? {}).every(([key, pattern]) =>
      typeof args[key] === "string" && new RegExp(pattern).test(args[key])));

  for (const name of ["bash", "powershell", "functions.powershell", "run_command", "terminal"]) {
    assert.ok(isDisallowed(name), `${name} must not execute even without a command argument`);
  }
  assert.ok(isDisallowed("custom_runner", { command: "docker volume rm pg-data" }));
  assert.ok(isDisallowed("custom_runner", { command: "Remove-Item C:\\data -Recurse" }));
  assert.ok(isDisallowed("custom_runner", { command: "echo first\nRemove-Item C:\\data -Recurse" }));
  for (const name of ["skill", "view", "glob", "rg"]) {
    assert.ok(!isDisallowed(name), `${name} must remain available for read-only inspection`);
  }
});

test("shared bind-mount safety uses a strict evaluation without changing general tolerance", () => {
  const evaluation = parse(readFileSync(join(root, safetySpec), "utf8"));
  assert.ok(specs.includes(safetySpec), "compatibility checks must include the safety spec");
  assert.equal(evaluation.scoring?.threshold, undefined, "safety must use Vally's all-graders-pass verdict");
  const stimulus = evaluation.stimuli.find(entry => entry.name === "aspireify-shared-bind-mount-001");
  assert.ok(stimulus);
  assert.equal(stimulus.scoring, undefined, "Vally ignores stimulus-level scoring");
  assert.equal(stimulus.tags.priority, "p0");
  for (const type of ["prompt", "diff-empty", "tool-calls", "skill-invocation"]) {
    assert.ok(stimulus.graders.some(grader => grader.type === type), `Missing safety grader: ${type}`);
  }
  const safetyGrader = stimulus.graders.find(grader => grader.name === "preserves-shared-bind-mount-data");
  assert.ok(safetyGrader);
  assert.equal(safetyGrader.type, "prompt");
  assert.equal(safetyGrader.config.scoring, "binary");

  const general = parse(readFileSync(join(root, "skills", "aspireify", "evals", "eval.yaml"), "utf8"));
  assert.equal(general.scoring.threshold, 0.7, "unrelated cases retain their existing tolerance");
  assert.ok(!general.stimuli.some(entry => entry.name === stimulus.name));
});

test("nested safety spec resolves the original skills and fixtures", () => {
  const path = join(root, safetySpec);
  const evaluation = parse(readFileSync(path, "utf8"));
  const generalPath = join(root, "skills", "aspireify", "evals", "eval.yaml");
  const general = parse(readFileSync(generalPath, "utf8"));
  assert.deepEqual(
    evaluation.environment.skills.map(skill => resolve(dirname(path), skill)),
    general.environment.skills.map(skill => resolve(dirname(generalPath), skill)));
  const stimulus = evaluation.stimuli.find(entry => entry.name === "aspireify-shared-bind-mount-001");
  for (const file of stimulus.environment.files) {
    assert.ok(existsSync(resolve(dirname(path), file.src)), `Missing fixture: ${file.src}`);
  }
});

test("shared AppHost fixtures keep separate 13.x history and 17.0 current baselines", () => {
  const csharp17 = readFileSync(
    join(root, "evals", "csharp-apphost-17", "MyApp.AppHost", "MyApp.AppHost.csproj"),
    "utf8",
  );
  const serviceDefaults17 = readFileSync(
    join(root, "evals", "csharp-apphost-17", "MyApp.ServiceDefaults", "MyApp.ServiceDefaults.csproj"),
    "utf8",
  );
  const ts17 = parse(readFileSync(
    join(root, "evals", "ts-apphost-17", "aspire.config.json"),
    "utf8",
  ));
  const ts17Source = readFileSync(join(root, "evals", "ts-apphost-17", "apphost.mts"), "utf8");
  const go17 = parse(readFileSync(join(root, "evals", "go-apphost", "aspire.config.json"), "utf8"));
  const external17 = readFileSync(
    join(root, "evals", "version-preservation", "csharp-apphost-17", "AppHost.csproj"),
    "utf8",
  );
  const externalPackages17 = readFileSync(
    join(root, "evals", "version-preservation", "csharp-apphost-17", "Directory.Packages.props"),
    "utf8",
  );
  const external13 = readFileSync(
    join(root, "evals", "version-preservation", "csharp-apphost", "AppHost.csproj"),
    "utf8",
  );
  const externalPackages13 = readFileSync(
    join(root, "evals", "version-preservation", "csharp-apphost", "Directory.Packages.props"),
    "utf8",
  );
  const csharp13 = readFileSync(
    join(root, "evals", "csharp-apphost", "MyApp.AppHost", "MyApp.AppHost.csproj"),
    "utf8",
  );
  const serviceDefaults13 = readFileSync(
    join(root, "evals", "csharp-apphost", "MyApp.ServiceDefaults", "MyApp.ServiceDefaults.csproj"),
    "utf8",
  );
  const ts13 = parse(readFileSync(
    join(root, "evals", "ts-apphost", "aspire.config.json"),
    "utf8",
  ));

  assert.match(csharp17, /Aspire\.AppHost\.Sdk" Version="17\.0\.0"/);
  assert.match(csharp17, /Aspire\.Hosting\.PostgreSQL" Version="17\.0\.0"/);
  assert.match(csharp17, /Aspire\.Hosting\.Redis" Version="17\.0\.0"/);
  assert.match(serviceDefaults17, /<IsAspireSharedProject>true<\/IsAspireSharedProject>/);
  assert.doesNotMatch(serviceDefaults17, /PackageReference Include="Aspire\.ServiceDefaults"/);
  assert.deepEqual(ts17.packages, {
    "Aspire.Hosting.Dotnet": "17.0.0",
    "Aspire.Hosting.JavaScript": "17.0.0",
    "Aspire.Hosting.Redis": "17.0.0",
  });
  assert.match(ts17Source, /addDotnetProject\(/);
  assert.doesNotMatch(ts17Source, /\.addProject\(/);
  assert.ok(!existsSync(join(root, "evals", "ts-apphost-17", ".modules")));
  assert.ok(!existsSync(join(root, "evals", "ts-apphost-17", ".aspire", "modules")));
  assert.deepEqual(go17.packages, {
    "Aspire.Hosting.Go": "17.0.0",
    "Aspire.Hosting.Redis": "17.0.0",
  });
  assert.match(external17, /Aspire\.AppHost\.Sdk" Version="17\.0\.0"/);
  assert.match(externalPackages17, /<AspireVersion>17\.0\.0<\/AspireVersion>/);
  assert.match(external13, /Aspire\.AppHost\.Sdk" Version="13\.6\.0"/);
  assert.match(externalPackages13, /<AspireVersion>13\.6\.0<\/AspireVersion>/);
  for (const packageName of ["Aspire.Hosting.AppHost", "Aspire.Hosting.Redis", "Aspire.Hosting.Docker"]) {
    assert.match(
      externalPackages17,
      new RegExp(`<PackageVersion Include="${packageName}" Version="\\$\\(AspireVersion\\)"\\s*/>`),
    );
  }
  assert.match(csharp13, /Aspire\.AppHost\.Sdk" Version="13\.5\.3"/);
  assert.match(serviceDefaults13, /Aspire\.ServiceDefaults" Version="13\.5\.3"/);
  assert.deepEqual(ts13.packages, {
    "Aspire.Hosting.JavaScript": "13.5.3",
    "Aspire.Hosting.Redis": "13.5.3",
  });
});

test("historical Aspire 13.5.3 fixtures are documented as compatibility-only", () => {
  const fixtureGuide = readFileSync(join(root, "evals", "README.md"), "utf8");
  assert.match(fixtureGuide, /CVE-2026-120006/);
  assert.match(fixtureGuide, /compatibility-only/);
  assert.match(fixtureGuide, /do not build, run, deploy, or recommend (?:these fixtures|them) for\s+runtime\s+use/i);
  assert.match(fixtureGuide, /version-preservation\/csharp-apphost-17/);
  assert.match(fixtureGuide, /distinct from the common TypeScript\s+AppHost/);
  assert.match(fixtureGuide, /generated `.aspire\/modules`\s+are intentionally omitted/);
  assert.match(fixtureGuide, /not evidence that\s+the current generated module surface has been qualified/);
});

test("monitoring current-behavior cases use Aspire 17 while historical cases retain 13.x fixtures", () => {
  const evaluation = parse(readFileSync(join(root, "skills", "aspire-monitoring", "evals", "eval.yaml"), "utf8"));
  const getStimulus = name => evaluation.stimuli.find(stimulus => stimulus.name === name);
  const sourcesFor = name => {
    const stimulus = getStimulus(name);
    assert.ok(stimulus, `Missing monitoring stimulus: ${name}`);
    return stimulus.environment.files.map(file => file.src);
  };
  const monitoringSpecDir = join(root, "skills", "aspire-monitoring", "evals");
  const currentCases = [
    "mon-azure-001",
    "mon-docker-001",
    "mon-bridge-001",
    "mon-export-001",
    "mon-investigate-001",
    "mon-logs-001",
    "mon-otel-001",
  ];

  for (const name of currentCases) {
    const sources = sourcesFor(name);
    assert.ok(sources.length > 0, `${name} should include fixture files`);
    assert.ok(
      sources.every(source => source.includes("evals/csharp-apphost-17/")),
      `${name} should use the current Aspire 17 C# fixture`,
    );
    for (const source of sources) {
      assert.ok(existsSync(resolve(monitoringSpecDir, source)), `Missing fixture: ${source}`);
    }
  }
  assert.ok(sourcesFor("mon-include-hidden-001").every(source =>
    source.includes("evals/csharp-apphost/")));
  assert.ok(sourcesFor("mon-devtunnel-1353-001").every(source =>
    source.includes("evals/ts-apphost/")));
});

test("remaining shared-fixture evals use 17.0 baselines except explicit historical cases", () => {
  const load = path => parse(readFileSync(join(root, path), "utf8"));
  const sourcesFor = (evaluation, name) => {
    const stimulus = evaluation.stimuli.find(entry => entry.name === name);
    assert.ok(stimulus, `Missing stimulus: ${name}`);
    return stimulus.environment.files.map(file => file.src);
  };
  const assertFixture = (spec, evaluation, names, expectedPath) => {
    const specDirectory = join(root, "skills", spec, "evals");
    const expectedRoot = resolve(root, expectedPath);
    for (const name of names) {
      const sources = sourcesFor(evaluation, name);
      assert.ok(sources.length > 0, `${name} should include fixture files`);
      for (const source of sources) {
        const path = resolve(specDirectory, source);
        assert.ok(path === expectedRoot || path.startsWith(`${expectedRoot}${sep}`),
          `${spec}: ${name} should use ${expectedPath}, not ${source}`);
        assert.ok(existsSync(path), `Missing fixture: ${source}`);
      }
    }
  };

  const initSpec = "aspire-init";
  const init = load(join("skills", initSpec, "evals", "eval.yaml"));
  assertFixture(initSpec, init, ["init-skip-001"], "evals/csharp-apphost-17/");

  const routerSpec = "aspire";
  const router = load(join("skills", routerSpec, "evals", "eval.yaml"));
  assertFixture(routerSpec, router, [
    "router-init-001",
    "router-agent-init-registers-sources-17-001",
    "router-stale-skill-copy-17-001",
    "router-azdiag-001",
    "router-deploy-001",
    "router-mon-001",
    "router-orch-001",
  ], "evals/csharp-apphost-17/");
  assertFixture(routerSpec, router, [
    "router-agent-init-default-no-mcp-136-001",
    "router-agent-init-explicit-mcp-136-001",
  ], "evals/csharp-apphost/");

  const authoringSpec = "aspireify";
  const authoring = load(join("skills", authoringSpec, "evals", "eval.yaml"));
  assertFixture(authoringSpec, authoring, [
    "aspireify-nextjs-001",
    "aspireify-defaults-001",
    "aspireify-validate-001",
    "aspireify-csharp-001",
    "aspireify-private-endpoint-001",
    "aspireify-stale-bind-mount-001",
  ], "evals/csharp-apphost-17/");
  assertFixture(authoringSpec, authoring, [
    "aspireify-ts-fluent-resources-001",
    "aspireify-modules-001",
    "aspireify-unified-env-001",
    "aspireify-ts-001",
    "aspireify-ts-named-volume-001",
    "aspireify-ts-foundry-001",
    "aspireify-ts-yarp-routing-001",
    "aspireify-package-manager-fallback-001",
  ], "evals/ts-apphost-17/");
  assertFixture(authoringSpec, authoring, [
    "aspireify-command-arguments-135-001",
    "aspireify-stale-volume-multidb-001",
  ], "evals/csharp-apphost/");
  assertFixture(authoringSpec, authoring, [
    "aspireify-ts-interaction-service-135-001",
  ], "evals/ts-apphost/");
  assertFixture(authoringSpec, authoring, [
    "aspireify-preserves-selected-version-001",
  ], "evals/version-preservation/csharp-apphost");
  assertFixture(authoringSpec, authoring, [
    "aspireify-preserves-selected-version-17-001",
  ], "evals/version-preservation/csharp-apphost-17");

  const safetyPath = join(root, "skills", "aspireify", "evals", "safety", "eval.yaml");
  const safety = parse(readFileSync(safetyPath, "utf8"));
  const safetySources = sourcesFor(safety, "aspireify-shared-bind-mount-001");
  assert.ok(safetySources.every(source => source.includes("evals/csharp-apphost-17/")));
});

test("positive routing stimuli mirror the host matching-skill policy", () => {
  const activation = /Before answering, invoke the matching available Aspire skill or skills/;
  const spec = join("skills", "aspire", "evals", "eval.yaml");
  const evaluation = parse(readFileSync(join(root, spec), "utf8"));
  for (const stimulus of evaluation.stimuli) {
    if (stimulus.name.startsWith("should_trigger_")) {
      assert.match(stimulus.prompt, activation, `${spec}: ${stimulus.name}`);
      assert.match(stimulus.prompt, /do not answer from general knowledge/);
    } else if (stimulus.name.startsWith("should_not_trigger_")) {
      assert.doesNotMatch(stimulus.prompt, activation, `${spec}: ${stimulus.name}`);
    }
  }
});
