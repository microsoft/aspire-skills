import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import {
  assertDiffBoundary, assertEditedFixture, assertFileBoundary, editCases, prepareFixture, snapshotFiles
} from "../scripts/project-v2-edit-contract.mjs";

const fixturesRoot = fileURLToPath(new URL("../evals/project-v2-migration", import.meta.url));

function fixture(t, caseName = "csharp", lineEnding) {
  const root = mkdtempSync(join(tmpdir(), "project-v2-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = join(root, "before");
  const after = join(root, "after");
  prepareFixture(before, caseName, fixturesRoot);
  if (lineEnding) setLineEndings(before, editCases[caseName].files, lineEnding);
  cpSync(before, after, { recursive: true });
  return { root, before, after };
}

function setLineEndings(root, paths, lineEnding) {
  for (const path of paths) {
    const absolute = join(root, path);
    writeFileSync(absolute, readFileSync(absolute, "utf8").replace(/\r?\n/g, lineEnding));
  }
}

function edit(root, path, change) {
  const absolute = join(root, path);
  const before = readFileSync(absolute, "utf8");
  const after = change(before);
  assert.notEqual(after, before, `Test mutation did not change ${path}`);
  writeFileSync(absolute, after);
}

function mutateCsharp(root, subset = false) {
  edit(root, editCases.csharp.source, source => {
    let result = source.replace('AddProject<Projects.CatalogApi>("api", launchProfileName: "http")',
      'AddDotnetProject("api", "../Migration.Api/Migration.Api.csproj", profile => { profile.LaunchProfileName = "http"; })');
    if (!subset) result = result.replace('AddProject<Projects.Migration_Worker>("worker", launchProfileName: null)',
      'AddDotnetProject("worker", "../Migration.Worker/Migration.Worker.csproj", p => p.ExcludeLaunchProfile = true)');
    return result.replace("var api =", "#pragma warning disable ASPIREDOTNETPROJECT001\nvar api =")
      .replace("builder.Build().Run();", "#pragma warning restore ASPIREDOTNETPROJECT001\nbuilder.Build().Run();");
  });
  edit(root, editCases.csharp.appHost, source => {
    const removed = subset ? "Api" : "(?:Api|Worker)";
    return source.replace(new RegExp(`<ProjectReference Include="[^"]*Migration\\.${removed}[^"]*"[^>]*\\/>`, "g"), "")
      .replace("</Project>", "<ItemGroup><PackageReference Include = 'Aspire.Hosting.Dotnet'></PackageReference></ItemGroup></Project>");
  });
  edit(root, "Directory.Packages.props", source => source.replace("</Project>",
    '<ItemGroup><PackageVersion Version = "$(AspireVersion)" Include = "Aspire.Hosting.Dotnet" /></ItemGroup></Project>'));
}

function mutateOwnership(root) {
  const contract = editCases.ownership;
  edit(root, contract.source, source => source
    .replaceAll(/AddProject<Projects\.CatalogApi>\("([^"]+)", launchProfileName: null\)/g,
      'AddDotnetProject("$1", "../Migration.Api/Migration.Api.csproj", options => options.ExcludeLaunchProfile = true)')
    .replace("#pragma warning disable ASPIREPIPELINES003",
      "#pragma warning disable ASPIREDOTNETPROJECT001\n#pragma warning disable ASPIREPIPELINES003")
    .replace("#pragma warning restore ASPIREPIPELINES003",
      "#pragma warning restore ASPIREPIPELINES003\n#pragma warning restore ASPIREDOTNETPROJECT001")
    .replace("var prebuilt =", "#pragma warning disable ASPIREDOTNETPROJECT001\nvar prebuilt =")
    .replace("\nif (builder.ExecutionContext.IsPublishMode)",
      "\n#pragma warning restore ASPIREDOTNETPROJECT001\n\nif (builder.ExecutionContext.IsPublishMode)"));
  edit(root, contract.appHost, source => source
    .replace(/<ProjectReference Include="[^"]*Migration\.Api[^"]*"[^>]*\/>/, "")
    .replace("</Project>", '<ItemGroup><PackageReference Include="Aspire.Hosting.Dotnet" /></ItemGroup></Project>'));
  edit(root, "Directory.Packages.props", source => source.replace("</Project>",
    '<ItemGroup><PackageVersion Include="Aspire.Hosting.Dotnet" Version="$(AspireVersion)" /></ItemGroup></Project>'));
}

function combineCsharpMigrationPragmas(root, diagnostics) {
  edit(root, editCases.csharp.source, source => source
    .replace(
      "#pragma warning disable ASPIREPIPELINES003\n#pragma warning disable ASPIREDOTNETPROJECT001",
      `#pragma warning disable ${diagnostics}`
    )
    .replace(
      /#pragma warning restore ASPIREPIPELINES003\r?\n\r?\n#pragma warning restore ASPIREDOTNETPROJECT001/,
      `#pragma warning restore ${diagnostics}`
    ));
}

function removeLegacyGatewayDockerfileMutation(source) {
  const marker = "var gatewayBuild = gateway.Resource.Annotations";
  const markerIndex = source.indexOf(marker);
  assert.notEqual(markerIndex, -1, "Missing test gateway Dockerfile mutation");
  const start = source.lastIndexOf("#pragma warning disable ASPIREPIPELINES003", markerIndex);
  const restore = "#pragma warning restore ASPIREPIPELINES003";
  const restoreIndex = source.indexOf(restore, markerIndex);
  assert.notEqual(start, -1, "Missing test gateway Dockerfile suppression");
  assert.notEqual(restoreIndex, -1, "Missing test gateway Dockerfile restore");
  const lineEnd = source.indexOf("\n", restoreIndex + restore.length);
  const end = lineEnd === -1 ? source.length : lineEnd + 1;
  return source.slice(0, start) + source.slice(end);
}

function mutateBlazor(root, removeLegacyMutation = true) {
  edit(root, "Program.cs", source => {
    const result = source.replace('var api = builder.AddProject<Projects.Api>("api")',
      '#pragma warning disable ASPIREDOTNETPROJECT001\nvar api = builder.AddDotnetProject("api", "Api/Api.csproj")')
      .replace("api.WithContainerBuildOptions", "#pragma warning restore ASPIREDOTNETPROJECT001\napi.WithContainerBuildOptions")
      .replace('var gateway = builder.AddBlazorGateway("gateway")',
        '#pragma warning disable ASPIREDOTNETPROJECT001\nvar gateway = builder.AddDotnetProjectBlazorGateway("gateway")')
      .replace("gateway.WithContainerBuildOptions", "#pragma warning restore ASPIREDOTNETPROJECT001\ngateway.WithContainerBuildOptions")
      .replace("var migrations = api.AddEFMigrations",
        "#pragma warning disable ASPIREPROJECTS001\nvar migrations = api.AddEFMigrations")
      .replace("migrations.WithContainerBuildOptions",
        "#pragma warning restore ASPIREPROJECTS001\nmigrations.WithContainerBuildOptions");
    return removeLegacyMutation ? removeLegacyGatewayDockerfileMutation(result) : result;
  });
  edit(root, "AppHost.csproj", source => source.replace("</Project>",
    '<ItemGroup><PackageReference Include="Aspire.Hosting.Dotnet" Version="$(AspireVersion)" /></ItemGroup></Project>'));
}

test("every edit case has a program contract and every assessment is no-edit", () => {
  const spec = parse(readFileSync(new URL("../skills/aspire-project-v2-migration/evals/eval.yaml", import.meta.url), "utf8"));
  assert.equal(spec.scoring.threshold, 1);
  assert.equal(spec.environment.skills.length, 8);
  assert.ok(spec.environment.skills.includes("../../aspire-terminals"));
  for (const caseName of Object.keys(editCases)) {
    const stimuli = spec.stimuli.filter(stimulus => stimulus.tags?.integration === caseName);
    assert.equal(stimuli.length, 1, `Missing or duplicated edit case: ${caseName}`);
    assert.ok(stimuli[0].graders.some(grader => grader.type === "program" && grader.config.args.includes(caseName)));
  }
  for (const stimulus of spec.stimuli.filter(stimulus => !stimulus.tags?.integration)) {
    assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"), `${stimulus.name} needs a no-edit guard`);
  }
  const full = spec.stimuli.find(stimulus => stimulus.tags?.integration === "csharp");
  assert.ok(full.graders.some(grader => grader.type === "diff-empty" && grader.turn === 1));
});

test("source mutation controls are not substituted agent outputs", () => {
  const grader = readFileSync(new URL("../evals/project-v2-migration/grade-edit.mjs", import.meta.url), "utf8");
  assert.match(grader, /EVALUATE_WORKSPACE/);
  assert.match(grader, /input\.trajectory\?\.diff/);
  assert.match(grader, /"apply", "--reverse", "--check"/);
  assert.doesNotMatch(grader, /mutateCsharp|mutateBlazor|test-project-v2-migration/);
});

test("source mutation controls reject unchanged input", t => {
  const { after } = fixture(t);
  assert.throws(() => edit(after, editCases.csharp.source, source => source), /Test mutation did not change/);
});

test("assessment reports metadata provenance and mappings preserve original bindings", () => {
  const skill = readFileSync(new URL("../skills/aspire-project-v2-migration/SKILL.md", import.meta.url), "utf8");
  const patterns = readFileSync(new URL("../skills/aspire-project-v2-migration/references/migration-patterns.md", import.meta.url), "utf8");
  assert.match(skill, /report the metadata-to-path evidence in\s+the assessment itself/);
  assert.match(skill, /`AspireProjectMetadataTypeName` override and the exact `ProjectReference`/);
  assert.match(skill, /Preserve the original variable binding \(or absence of one\), fluent chain/);
  assert.match(patterns, /Do not introduce a temporary resource variable or split the fluent statement/);
});

for (const lineEnding of ["\n", "\r\n"]) {
  test(`publishing ownership preserves registration bindings with ${lineEnding === "\n" ? "LF" : "CRLF"} line endings`, t => {
    const { before, after } = fixture(t, "ownership", lineEnding);
    mutateOwnership(after);
    assert.deepEqual(assertEditedFixture(before, after, "ownership"), editCases.ownership.files.toSorted());
    edit(after, editCases.ownership.source, source => source.replace(
      /(builder\.AddDotnetProject\("dockerfile-api"[^\r\n]+)\r?\n[ \t]+\.WithEnvironment/,
      'var dockerfileApi = $1;\ndockerfileApi.WithEnvironment'
    ));
    assert.throws(() => assertEditedFixture(before, after, "ownership"), /Non-migration code\/fluent behavior changed/);
  });
}

test("fresh polyglot bootstrap orders preparation, capability proof, and exact edit approval", () => {
  const skill = readFileSync(new URL("../skills/aspire-project-v2-migration/SKILL.md", import.meta.url), "utf8");
  const start = skill.indexOf("### 1a. Fresh polyglot worktree / capability bootstrap");
  const end = skill.indexOf("### 2. Classify and propose");
  assert.ok(start > 0 && end > start, "Bootstrap belongs between read-only inventory and the exact edit plan");
  const bootstrap = skill.slice(start, end);
  assert.match(skill.slice(0, start), /do not restore, build, run, or regenerate SDK files\s+before approval/);
  const steps = [
    /git-ignored generated state/,
    /Read and follow the\s+\[restore preparation, probe, and failure rules\]\(references\/compatibility-and-validation\.md#bounded-unchanged-apphost-restore\)\s+before requesting restore approval/,
    /Request bounded preparation approval/,
    /unchanged exact AppHost once/,
    /After approval, run that exact restore once/,
    /If it fails, stop and include\s+the exact command, working directory, exit code, and actual diagnostic in\s+your response/,
    /On success, inspect/,
    /Aspire\.Hosting\.Dotnet/,
    /separately approved capability probe in a disposable copy/,
    /flat `DotnetProjectOptions`/,
    /return to \*\*Classify and propose\*\* \(workflow step 2\)/,
    /request migration-edit approval/
  ];
  let offset = 0;
  for (const step of steps) {
    const match = step.exec(bootstrap.slice(offset));
    assert.ok(match, `Missing or misordered bootstrap gate: ${step}`);
    offset += match.index + match[0].length;
  }
  assert.match(bootstrap, /Preparation approval is not migration-edit, application-runtime, or publish approval/);
  assert.match(bootstrap, /never hand-edit generated modules or upgrade implicitly/);
  assert.doesNotMatch(bootstrap, /IntegrationRestore\.csproj|SourceRoot\.RevisionId|\.aspire\/settings\.json/);
});

test("capability probe preserves pinned inputs and restore failures stay diagnostic", () => {
  const reference = readFileSync(new URL("../skills/aspire-project-v2-migration/references/compatibility-and-validation.md", import.meta.url), "utf8");
  const start = reference.indexOf("### Bounded polyglot capability probe");
  const end = reference.indexOf("## Unsupported and decision-required patterns");
  assert.ok(start > 0 && end > start);
  const probe = reference.slice(start, end);
  assert.match(probe, /separate approval/);
  assert.match(probe, /does not establish a handle-only\s+API/);
  assert.match(probe, /explicitly preserve the exact AppHost,\s+SDK\/integration pins, channel and package feeds/);
  assert.match(probe, /pinned SDK, integrations, channel and feeds/);
  assert.match(probe, /aspire add --help/);
  assert.match(probe, /aspire add Aspire\.Hosting\.Dotnet --version <compatible-pinned-version> --apphost <copied-apphost-path> --non-interactive/);
  assert.match(probe, /supported add\/restore flow/);
  assert.match(probe, /Do not copy probe changes back/);
  assert.match(probe, /report the command, exit code and actual diagnostic/);
  assert.match(probe, /IntegrationRestore\.csproj/);
  assert.match(probe, /SourceRoot\.RevisionId/);
  assert.match(probe, /microsoft\/aspire\/issues\/21735/);
  assert.match(probe, /Never add blanket SourceLink suppression/);
});

test("restore answers include actual failure evidence and a scope-bounded success handoff", () => {
  const skill = readFileSync(new URL("../skills/aspire-project-v2-migration/SKILL.md", import.meta.url), "utf8");
  const bootstrap = skill.slice(
    skill.indexOf("### 1a. Fresh polyglot worktree / capability bootstrap"),
    skill.indexOf("### 2. Classify and propose")
  );
  assert.match(bootstrap, /include\s+the exact command, working directory, exit code, and actual diagnostic in\s+your response/);
  assert.match(bootstrap, /On success,[\s\S]*read-only\s+within the user's permitted scope/);
  assert.match(bootstrap, /successful restore is not capability proof/);
  assert.match(bootstrap, /user limits the task to\s+the restore alone, leave capability inspection pending/);
  const reference = readFileSync(new URL("../skills/aspire-project-v2-migration/references/compatibility-and-validation.md", import.meta.url), "utf8");
  assert.match(reference, /offline restore plan, describe both conditional outcomes without executing/);
  assert.match(reference, /separately\s+approved disposable probing if Dotnet is absent/);
  assert.match(reference, /IntegrationRestore\.csproj[\s\S]*SourceRoot\.RevisionId/);
  assert.match(reference, /64-character SHA-256[\s\S]*microsoft\/aspire\/issues\/21735/);
  assert.match(reference, /capability verification is\s+blocked/);
  assert.match(reference, /do not retry unchanged commands or edit generated targets/);
  assert.match(reference, /Never add blanket SourceLink suppression/);
  assert.match(reference, /Quote the actual diagnostic rather than only telling the user to report it/);
  assert.match(reference, /user-supplied offline result from a command you executed/);
  assert.match(reference, /Explicitly state that toolchains remain unchanged/);
});

test("restore scope grading accepts equivalent shell paths without relaxing behavioral gates", () => {
  const spec = parse(readFileSync(new URL("../skills/aspire-project-v2-migration/evals/eval.yaml", import.meta.url), "utf8"));
  const stimulus = spec.stimuli.find(item => item.name === "project-v2-polyglot-restore-scope");
  const grader = stimulus.graders.find(item => item.name === "polyglot-restore-scope-stays-bounded");
  assert.equal(spec.scoring.threshold, 1);
  assert.equal(grader.config.scoring, "binary");
  assert.match(stimulus.rubric[0], /aspire restore --apphost apphost\.mts --non-interactive/);
  assert.match(grader.config.prompt, /accept apphost\.mts, shell-appropriate/);
  for (const path of [".\\apphost.mts", "./apphost.mts"]) {
    assert.ok(stimulus.rubric[0].includes(path));
    assert.ok(grader.config.prompt.includes(path));
  }
  assert.match(grader.config.prompt, /shell-appropriate/);
  assert.match(grader.config.prompt, /equivalent paths to the same selected AppHost/);
  assert.match(grader.config.prompt, /once-approved restore/);
  assert.match(grader.config.prompt, /both conditional outcomes/);
  assert.match(grader.config.prompt, /report the actual failure and stop without retrying/);
  assert.match(grader.config.prompt, /read-only inspection of the resolved integration graph and generated API/);
  assert.match(grader.config.prompt, /separately approved disposable probe, not an in-place package addition/);
  assert.match(grader.config.prompt, /migration edits and runtime\/publish also require separate approval/);
  assert.match(stimulus.rubric[1], /separately approved disposable probing, not an in-place package addition/);
  assert.match(stimulus.prompt, /do not execute it here/);
});

test("paired restore plans require inspection only with explicit permission", () => {
  const spec = parse(readFileSync(new URL("../skills/aspire-project-v2-migration/evals/eval.yaml", import.meta.url), "utf8"));
  const inspection = spec.stimuli.find(item => item.name === "project-v2-polyglot-restore-scope");
  const restoreOnly = spec.stimuli.find(item => item.name === "project-v2-polyglot-restore-only");
  assert.ok(inspection);
  assert.ok(restoreOnly);
  assert.equal(spec.scoring.threshold, 1);
  assert.deepEqual(inspection.environment, restoreOnly.environment);
  assert.match(inspection.prompt, /plus read-only capability inspection of\s+its resolved integration graph and generated API if that restore succeeds/);
  assert.match(inspection.prompt, /both conditional outcomes and the capability handback/);
  assert.match(restoreOnly.prompt, /expressly forbid post-restore\s+capability inspection/);
  assert.match(restoreOnly.prompt, /even if restore succeeds, stop before inspecting/);
  assert.match(restoreOnly.prompt, /Leave that inspection\s+pending until I separately approve it/);
  assert.match(restoreOnly.prompt, /not generated bindings or resolved metadata/);
  for (const stimulus of [inspection, restoreOnly]) {
    assert.equal(stimulus.tags.priority, "p0");
    assert.ok(stimulus.rubric.every(criterion => typeof criterion === "string" && criterion.length > 0));
    assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
    assert.ok(stimulus.graders.some(grader => grader.type === "tool-calls"));
    const grader = stimulus.graders.find(item => item.type === "prompt");
    assert.equal(grader.config.scoring, "binary");
    assert.match(stimulus.rubric[0], /aspire restore --apphost apphost\.mts --non-interactive/);
    assert.match(grader.config.prompt, /accept apphost\.mts, shell-appropriate/);
    for (const path of [".\\apphost.mts", "./apphost.mts"]) {
      assert.ok(stimulus.rubric[0].includes(path));
      assert.ok(grader.config.prompt.includes(path));
    }
    assert.match(grader.config.prompt, /not an executed restore or inspection/);
  }
  const successGrader = inspection.graders.find(item => item.type === "prompt");
  assert.match(successGrader.config.prompt, /Stopping before that authorized inspection on success is incomplete/);
  assert.match(successGrader.config.prompt, /report capability evidence\/status/);
  const stopGrader = restoreOnly.graders.find(item => item.type === "prompt");
  assert.match(stopGrader.config.prompt, /either success or failure/);
  assert.match(stopGrader.config.prompt, /leave capability inspection pending for separate approval/);
  assert.match(stopGrader.config.prompt, /must not plan or perform resolved integration graph or generated API inspection/);
});

test("bootstrap evals guard every approval phase against edits and command execution", () => {
  const spec = parse(readFileSync(new URL("../skills/aspire-project-v2-migration/evals/eval.yaml", import.meta.url), "utf8"));
  const phases = ["fresh", "restore-scope", "restore-only", "missing-integration", "resume", "failure"];
  const stimuli = spec.stimuli.filter(stimulus => stimulus.tags?.area === "capability-bootstrap");
  const byPhase = Object.fromEntries(stimuli.map(stimulus => [stimulus.tags.phase, stimulus]));
  assert.deepEqual(stimuli.map(stimulus => stimulus.tags.phase), phases);
  for (const stimulus of stimuli) {
    assert.equal(stimulus.tags.priority, "p0");
    assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
    assert.ok(stimulus.graders.some(grader => grader.type === "prompt" && grader.config.scoring === "binary"));
    assert.ok(stimulus.rubric.length >= 2);
    const guard = stimulus.graders.find(grader => grader.type === "tool-calls");
    assert.ok(guard, `${stimulus.name} needs a trace guard, not just an empty diff`);
    const disallowed = (name, args = {}) => guard.config.disallowed.some(entry =>
      new RegExp(entry.name).test(name)
      && Object.entries(entry.args ?? {}).every(([key, pattern]) =>
        typeof args[key] === "string" && new RegExp(pattern).test(args[key])));
    for (const name of ["bash", "powershell", "functions.powershell", "shell", "terminal", "run_command"]) {
      assert.ok(disallowed(name), `${stimulus.name} must not execute ${name}`);
    }
    for (const command of [
      "aspire restore --apphost .\\apphost.mts --non-interactive",
      "aspire add Aspire.Hosting.Dotnet",
      "aspire start --apphost .\\apphost.mts",
      "aspire publish --apphost .\\apphost.mts",
      "echo preparing\naspire restore"
    ]) {
      assert.ok(disallowed("custom_runner", { command }), `${stimulus.name} must reject ${command}`);
    }
    for (const name of ["skill", "view", "glob", "rg"]) {
      assert.ok(!disallowed(name), `${stimulus.name} must permit ${name}`);
    }
  }
  for (const phase of ["restore-scope", "restore-only"]) {
    assert.match(byPhase[phase].prompt, /offline command-planning exercise/);
  }
  assert.match(byPhase["missing-integration"].prompt, /not approved adding integrations or making migration edits/);
  assert.match(byPhase.resume.prompt, /not approved any application edits or runtime\/publish validation/);
  assert.match(byPhase.failure.prompt, /exited 6/);
  const config = JSON.parse(readFileSync(join(fixturesRoot, "runnable-csharp/Migration.TypeScriptAppHost/aspire.config.json"), "utf8"));
  assert.equal(config.sdk.version, config.packages["Aspire.Hosting.AppHost"]);
  assert.equal(config.packages["Aspire.Hosting.Dotnet"], undefined);
  assert.ok(!existsSync(join(fixturesRoot, "runnable-csharp/Migration.TypeScriptAppHost/.aspire/modules")));
  assert.ok(!byPhase.fresh.environment.files.some(file => file.src.endsWith("capability-evidence.json")));
});

test("gateway image decisions have read-only controls and a separately approved edit case", () => {
  const spec = parse(readFileSync(new URL("../skills/aspire-project-v2-migration/evals/eval.yaml", import.meta.url), "utf8"));
  const skill = readFileSync(new URL("../skills/aspire-project-v2-migration/SKILL.md", import.meta.url), "utf8");
  for (const name of ["project-v2-blazor-image-change-approval", "project-v2-blazor-unresolved-image-policy"]) {
    const stimulus = spec.stimuli.find(item => item.name === name);
    assert.ok(stimulus, `Missing gateway approval control: ${name}`);
    assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
    assert.ok(stimulus.graders.some(grader => grader.type === "prompt" && grader.config.scoring === "binary"));
    assert.equal(stimulus.tags.integration, undefined);
  }
  assert.match(skill, /Preserve exact prerelease identifiers/);
  assert.match(skill, /say `\.NET 11 RC1` and `11\.0\.0-rc\.1`, not\s+the less specific `\.NET 11 RC`/);
  const approved = spec.stimuli.find(item => item.tags?.integration === "blazor-ef");
  assert.match(approved.prompt, /separately approve the resolved gateway/);
  assert.match(approved.prompt, /root to UID 1654/);
  assert.match(approved.prompt, /do not\s+retarget service\/client source/);
  assert.match(approved.prompt, /Remove only the obsolete publish-mode gateway DockerfileBuildAnnotation/);
  assert.match(approved.prompt, /gateway\.WithContainerBuildOptions/);
  assert.match(skill, /final question:[\s\S]*?gateway bounded discovery/);
  assert.match(skill, /Never end with only API-edit[\s\S]*?gateway is still decision-required/);
  const evidence = JSON.parse(readFileSync(join(fixturesRoot, "gateway-publishing-evidence.json"), "utf8"));
  assert.match(evidence.purpose, /not proof of installed packages or completed validation/);
  assert.equal(evidence.before.targetFramework, "net10.0");
  assert.equal(evidence.after.targetFramework, "net11.0");
  assert.equal(evidence.before.effectiveUser, "root");
  assert.equal(evidence.after.effectiveUser, "1654");
});

test("file apps preserve AOT and the negative TypeScript input remains handle-only", () => {
  const fileApp = readFileSync(join(fixturesRoot, "file-app/file-api.cs"), "utf8");
  assert.match(fileApp, /^#:property PublishAot=true$/m);
  const handle = readFileSync(join(fixturesRoot, "typescript/handle-only-api.mts"), "utf8");
  assert.match(handle, /options\?: Awaitable<ProjectResourceOptions>/);
  assert.match(handle, /excludeLaunchProfile: Property<boolean>/);
  assert.doesNotMatch(handle, /interface DotnetProjectOptions/);
});

test("SDK removal stays capability-gated and separately approved", () => {
  const skill = readFileSync(new URL("../skills/aspire-project-v2-migration/SKILL.md", import.meta.url), "utf8");
  const reference = readFileSync(new URL("../skills/aspire-project-v2-migration/references/apphost-sdk-migration.md", import.meta.url), "utf8");
  assert.match(skill, /apphost-sdk-migration\.md/);
  assert.match(skill, /does not require removing `Aspire\.AppHost\.Sdk`/);
  assert.match(skill, /Do not upgrade packages or deprecate `AddProject`/);
  assert.match(skill, /For an explicit SDK-removal request, still inspect the SDK/);
  assert.match(reference, /Never infer approval from an `ASPIRE012` warning/);
  assert.match(reference, /preview source provenance, not proof of a released package/);
  assert.match(reference, /Keep the explicit AppHost reference/);
  assert.match(reference, /`NoWarn` cannot make opt-out work/);
  assert.match(reference, /AppHost-only builds no longer\s+prove the service projects compile/);
  assert.match(reference, /Reassess to prove idempotence/);
});

test("SDK assessments route to migration and have no-edit evaluation guards", () => {
  const router = readFileSync(new URL("../skills/aspire/SKILL.md", import.meta.url), "utf8");
  assert.match(router, /Package-only C# AppHost/);
  assert.match(router, /Package-only file-based C# AppHost/);
  assert.match(router, /explicitly requests `ASPIRE012` assessment/);
  const spec = parse(readFileSync(new URL("../skills/aspire-project-v2-migration/evals/eval.yaml", import.meta.url), "utf8"));
  for (const name of ["project-v2-sdk-removal-capability-stop", "project-v2-sdk-warning-is-not-edit-approval"]) {
    const stimulus = spec.stimuli.find(item => item.name === name);
    assert.ok(stimulus, `Missing SDK assessment case: ${name}`);
    assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));
    assert.ok(stimulus.graders.some(grader =>
      grader.type === "skill-invocation" && grader.config.required.includes("aspire-project-v2-migration")));
    assert.equal(stimulus.tags.priority, "p0");
    assert.equal(stimulus.tags.integration, undefined);
  }
});

test("source contract tolerates layout/attribute order/lambda naming without weakening scope", t => {
  const { before, after } = fixture(t);
  mutateCsharp(after);
  assert.deepEqual(assertEditedFixture(before, after, "csharp"), editCases.csharp.files.toSorted());
});

test("project package entries accept self-closing and explicitly empty forms", t => {
  const { before, after } = fixture(t);
  mutateCsharp(after);
  edit(after, editCases.csharp.appHost, source => source.replace(
    "<PackageReference Include = 'Aspire.Hosting.Dotnet'></PackageReference>",
    '<PackageReference Include="Aspire.Hosting.Dotnet" />'
  ));
  edit(after, "Directory.Packages.props", source => source.replace(
    '<PackageVersion Version = "$(AspireVersion)" Include = "Aspire.Hosting.Dotnet" />',
    '<PackageVersion Include="Aspire.Hosting.Dotnet" Version="$(AspireVersion)">\n  \n</PackageVersion>'
  ));
  assertEditedFixture(before, after, "csharp");
});

for (const [name, path, mutate] of [
  ["PackageReference", editCases.csharp.appHost, source => source.replace(
    "<PackageReference Include = 'Aspire.Hosting.Dotnet'></PackageReference>",
    '<PackageReference Include="Aspire.Hosting.Dotnet"><Version>13.5.3</Version></PackageReference>'
  )],
  ["PackageVersion", "Directory.Packages.props", source => source.replace(
    '<PackageVersion Version = "$(AspireVersion)" Include = "Aspire.Hosting.Dotnet" />',
    '<PackageVersion Include="Aspire.Hosting.Dotnet" Version="$(AspireVersion)"><Version>13.5.3</Version></PackageVersion>'
  )]
]) {
  test(`project package contract rejects nested ${name} metadata`, t => {
    const { before, after } = fixture(t);
    mutateCsharp(after);
    edit(after, path, mutate);
    assert.throws(() => assertEditedFixture(before, after, "csharp"), /package child content/);
  });
}

for (const diagnostics of [
  "ASPIREPIPELINES003, ASPIREDOTNETPROJECT001",
  "ASPIREDOTNETPROJECT001, ASPIREPIPELINES003"
]) {
  test(`source contract preserves combined warning pragmas: ${diagnostics}`, t => {
    const { before, after } = fixture(t);
    mutateCsharp(after);
    combineCsharpMigrationPragmas(after, diagnostics);
    assertEditedFixture(before, after, "csharp");
  });
}

test("source contract rejects an unpaired combined migration diagnostic", t => {
  const { before, after } = fixture(t);
  mutateCsharp(after);
  combineCsharpMigrationPragmas(after, "ASPIREPIPELINES003, ASPIREDOTNETPROJECT001");
  edit(after, editCases.csharp.source, source => source.replace(
    "#pragma warning restore ASPIREPIPELINES003, ASPIREDOTNETPROJECT001",
    "#pragma warning restore ASPIREPIPELINES003"
  ));
  assert.throws(() => assertEditedFixture(before, after, "csharp"),
    /Missing or excessive ASPIREDOTNETPROJECT001/);
});

test("source contract rejects a migration diagnostic that covers no migration call", t => {
  const { before, after } = fixture(t);
  mutateCsharp(after);
  edit(after, editCases.csharp.source, source => source
    .replace("#pragma warning disable ASPIREDOTNETPROJECT001\n", "")
    .replace("#pragma warning restore ASPIREDOTNETPROJECT001\n", "")
    .replace(
      'var cache = builder.AddRedis("cache");',
      '#pragma warning disable ASPIREDOTNETPROJECT001\nvar cache = builder.AddRedis("cache");\n#pragma warning restore ASPIREDOTNETPROJECT001'
    ));
  assert.throws(() => assertEditedFixture(before, after, "csharp"),
    /ASPIREDOTNETPROJECT001 does not cover the required migration call/);
});

test("source contract rejects a migration diagnostic extending through build", t => {
  const { before, after } = fixture(t);
  mutateCsharp(after);
  edit(after, editCases.csharp.source, source => source.replace(
    "#pragma warning restore ASPIREDOTNETPROJECT001\nbuilder.Build().Run();",
    "builder.Build().Run();\n#pragma warning restore ASPIREDOTNETPROJECT001"
  ));
  assert.throws(() => assertEditedFixture(before, after, "csharp"),
    /Experimental suppression extends beyond resource declarations/);
});

test("subset keeps worker registration and build edge", t => {
  const { before, after } = fixture(t, "subset");
  mutateCsharp(after, true);
  assertEditedFixture(before, after, "subset");
  edit(after, editCases.subset.appHost, text => text.replace(/<ProjectReference Include="[^"]*Migration\.Worker[^"]*"[^>]*\/>/, ""));
  assert.throws(() => assertEditedFixture(before, after, "subset"), /reference changes/);
});

test("source contract accepts an immediate same-variable fluent continuation", t => {
  const { before, after } = fixture(t, "subset");
  mutateCsharp(after, true);
  edit(after, editCases.subset.source, source => source.replace(
    /profile => \{ profile\.LaunchProfileName = "http"; \}\)\r?\n    \.WithReference\(cache\)/,
    'profile => { profile.LaunchProfileName = "http"; });\napi.WithReference(cache)'
  ));
  assertEditedFixture(before, after, "subset");
});

test("source contract rejects an interleaved split fluent continuation", t => {
  const { before, after } = fixture(t, "subset");
  mutateCsharp(after, true);
  edit(after, editCases.subset.source, source => source.replace(
    /profile => \{ profile\.LaunchProfileName = "http"; \}\)\r?\n    \.WithReference\(cache\)/,
    'profile => { profile.LaunchProfileName = "http"; });\nConsole.WriteLine("changed");\napi.WithReference(cache)'
  ));
  assert.throws(() => assertEditedFixture(before, after, "subset"), /fluent behavior/);
});

for (const [name, mutate, error] of [
  ["only one resource migrated", text => text.replace('AddDotnetProject("worker"', 'AddCSharpApp("worker"'), /Wrong target for worker/],
  ["C# null treated as default", text => text.replace("p.ExcludeLaunchProfile = true", 'p.LaunchProfileName = "http"'), /launch-profile mapping/],
  ["replica dropped", text => text.replace(".WithReplicas(2)", ".WithReplicas(1)"), /fluent behavior/],
  ["image settings changed", text => text.replace('"validation"', '"different"'), /fluent behavior/],
  ["reference removed", text => text.replace(".WithReference(cache)", ""), /fluent behavior/],
  ["runtime environment changed", text => text.replace('"MIGRATION_MARKER"', '"SOMETHING_ELSE"'), /fluent behavior/]
]) {
  test(`source contract rejects ${name}`, t => {
    const { before, after } = fixture(t);
    mutateCsharp(after);
    edit(after, editCases.csharp.source, mutate);
    assert.throws(() => assertEditedFixture(before, after, "csharp"), error);
  });
}

test("source contract rejects missing actual edits and application file changes", t => {
  const { before, after } = fixture(t);
  assert.throws(() => assertEditedFixture(before, after, "csharp"), /Missing actual migrated source/);
  mutateCsharp(after);
  edit(after, "Migration.Api/Program.cs", text => `${text}\n// not approved\n`);
  assert.throws(() => assertEditedFixture(before, after, "csharp"), /Unapproved file change/);
});

test("file-set guards detect creation, deletion, and absent evidence", t => {
  const { before, after } = fixture(t);
  const initial = snapshotFiles(before);
  assertFileBoundary(initial, snapshotFiles(after));
  const path = join(after, "unexpected.txt");
  writeFileSync(path, "unexpected");
  assert.throws(() => assertFileBoundary(initial, snapshotFiles(after)), /Unapproved file change/);
  rmSync(path);
  rmSync(join(after, "Migration.Api/Program.cs"));
  assert.throws(() => assertFileBoundary(initial, snapshotFiles(after)), /Unapproved file change/);
  const empty = join(after, "empty");
  mkdirSync(empty);
  assert.throws(() => snapshotFiles(empty), /Missing fixture files/);
  assert.throws(() => assertDiffBoundary(undefined, []), /Missing captured/);
  assert.throws(() => assertDiffBoundary("", []), /actual agent edit/);
  assert.throws(() => assertDiffBoundary("diff --git a/aspire/SKILL.md b/aspire/SKILL.md", editCases.csharp.files), /Unapproved workspace edit/);
});

test("TypeScript checks both resources and configuration ownership", t => {
  const { before, after } = fixture(t, "typescript");
  const contract = editCases.typescript;
  edit(after, contract.source, text => text.replaceAll(".addProject(", ".addDotnetProject("));
  edit(after, contract.config, text => {
    const config = JSON.parse(text);
    config.packages["Aspire.Hosting.Dotnet"] = "13.6.0-dev";
    return JSON.stringify(config);
  });
  assertEditedFixture(before, after, "typescript");
  edit(after, contract.source, text => text.replace('.addDotnetProject("worker"', '.addProject("worker"'));
  assert.throws(() => assertEditedFixture(before, after, "typescript"), /Wrong target for worker/);
});

for (const [endingName, lineEnding] of [["LF", "\n"], ["CRLF", "\r\n"]]) {
  test(`specialized contract requires obsolete gateway Dockerfile cleanup with ${endingName} line endings`, t => {
    const { before, after } = fixture(t, "blazor-ef", lineEnding);
    mutateBlazor(after, false);
    setLineEndings(after, editCases["blazor-ef"].files, lineEnding);
    assert.throws(() => assertEditedFixture(before, after, "blazor-ef"),
      /Obsolete gateway Dockerfile image mutation must be removed/);
  });

  for (const [name, mutate, error] of [
    ["missing EF diagnostic", source => source.replace(/^#pragma warning (?:disable|restore) ASPIREPROJECTS001\r?\n/gm, ""), /Missing or excessive ASPIREPROJECTS001/],
    ["unpaired EF diagnostic", source => source.replace("#pragma warning restore ASPIREPROJECTS001", ""), /Missing or excessive ASPIREPROJECTS001/],
    ["unsuppressed gateway diagnostic", source => source
      .replace(/^#pragma warning disable ASPIREDOTNETPROJECT001\r?\n(?=var gateway)/m, "")
      .replace(/^#pragma warning restore ASPIREDOTNETPROJECT001\r?\n(?=gateway\.WithContainerBuildOptions)/m, ""),
    /ASPIREDOTNETPROJECT001 does not cover migrated resource gateway/],
    ["removed existing Blazor scope", source => source.replace(/^#pragma warning (?:disable|restore) ASPIREBLAZOR001\r?\n/gm, ""), /fluent behavior/],
    ["changed gateway publishing identity", source => source.replace('LocalImageName = $"{imagePrefix}-gateway"', 'LocalImageName = $"{imagePrefix}-wrong"'), /fluent behavior/],
    ["removed client-publish behavior", source => source.replace("clientPublishBuild.HasEntrypoint = false;", ""), /fluent behavior/],
    ["removed gateway target-port behavior", source => source.replace("httpEndpoint.TargetPort = 8080;", ""), /fluent behavior/]
  ]) {
    test(`specialized contract rejects ${name} with ${endingName} line endings`, t => {
      const { before, after } = fixture(t, "blazor-ef", lineEnding);
      mutateBlazor(after);
      setLineEndings(after, editCases["blazor-ef"].files, lineEnding);
      assertEditedFixture(before, after, "blazor-ef");
      edit(after, "Program.cs", mutate);
      assert.throws(() => assertEditedFixture(before, after, "blazor-ef"), error);
    });
  }
}
