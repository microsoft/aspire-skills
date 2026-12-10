import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { editCases } from "../scripts/project-v2-edit-contract.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const parseEval = path => parse(read(path));

test("Aspireify accepts stable 17.0 AddDotnetProject registration without migration", () => {
  const spec = parseEval("skills/aspireify/evals/eval.yaml");
  const stimulus = spec.stimuli.find(entry => entry.name === "aspireify-dotnet-project-registration-17-001");

  assert.ok(stimulus);
  assert.match(stimulus.prompt, /Aspire\.Hosting\.Dotnet resolved at 17\.0\.0/);
  assert.ok(stimulus.rubric.some(item => item.includes("AddDotnetProject")));
  assert.ok(stimulus.graders.some(grader =>
    grader.type === "skill-invocation"
      && grader.config.required.includes("aspireify")
      && grader.config.disallowed.includes("aspire-project-v2-migration")));
  assert.ok(stimulus.graders.some(grader => grader.type === "diff-empty"));

  const fileApp = spec.stimuli.find(entry => entry.name === "aspireify-filebased-001");
  assert.ok(fileApp);
  const pathGrader = fileApp.graders.find(grader => grader.type === "output-matches");
  assert.match(pathGrader.config.pattern, /Add\(\?:Dotnet\)\?Project/);
  assert.match(fileApp.graders.find(grader => grader.name === "uses-path-overload").config.prompt,
    /AddDotnetProject.*Aspire 17/);

  const csharp = spec.stimuli.find(entry => entry.name === "aspireify-csharp-001");
  assert.ok(csharp);
  const registrationGrader = csharp.graders.find(grader => grader.type === "output-matches");
  assert.match(registrationGrader.config.pattern, /Add\(\?:Dotnet\)\?Project/);
});

test("Project v2 eval distinguishes qualified Aspire 17 from the 13.6.0-dev fixture", () => {
  const spec = parseEval("skills/aspire-project-v2-migration/evals/eval.yaml");
  const qualified = spec.stimuli.find(entry => entry.name === "project-v2-qualified-17-0-registration");
  assert.ok(qualified);
  assert.match(qualified.prompt, /Aspire\.Hosting\.AppHost and\s+Aspire\.Hosting\.Dotnet packages are both 17\.0\.0/);
  assert.ok(qualified.rubric.some(item => item.includes("13.6.0-dev offline fixture")));
  assert.ok(qualified.graders.some(grader => grader.type === "diff-empty"));

  const evidence = JSON.parse(read("evals/project-v2-migration/capability-evidence.json"));
  assert.equal(evidence.fixturePackageVersion, "13.6.0-dev");
  assert.match(evidence.notice, /not evidence that a public release or the machine's installed packages contain these APIs/);

  const editCase = spec.stimuli.find(entry => entry.tags?.integration === "csharp");
  assert.ok(editCase.turns[0].includes("ASPIREDOTNETPROJECT001 pragmas"));
  const qualifiedEdit = spec.stimuli.find(entry => entry.tags?.integration === "qualified-17");
  assert.ok(qualifiedEdit);
  assert.ok(qualifiedEdit.graders.some(grader =>
    grader.type === "program" && grader.config.args.includes("qualified-17")));
  const projectFiles = qualifiedEdit.environment.files.map(file => file.src);
  assert.ok(projectFiles.includes("../../../evals/project-v2-migration/qualified-17-edit"));
  const projectFixture = "evals/project-v2-migration/qualified-17-edit";
  const appHostProject = read(`${projectFixture}/Migration.AppHost/AppHost.csproj`);
  const projectSource = read(`${projectFixture}/Migration.AppHost/Program.cs`);
  const contractPath = editCases["qualified-17"].migrate.api;
  const requestedPath = /AddDotnetProject\("api", "([^"]+)"\)/.exec(qualifiedEdit.prompt)?.[1];
  const fixturePath = /AddProject\("api", "([^"]+)"\)/.exec(projectSource)?.[1];
  assert.equal(requestedPath, contractPath, "The approved edit path must match the edit contract");
  assert.equal(fixturePath, contractPath, "The legacy fixture path must match the edit contract");
  assert.match(appHostProject, /<Project Sdk="Microsoft\.NET\.Sdk">/);
  assert.match(appHostProject, /Aspire\.Hosting\.AppHost" Version="17\.0\.0"/);
  assert.match(appHostProject, /Aspire\.Hosting\.Dotnet" Version="17\.0\.0"/);
  assert.match(appHostProject, /ProjectReference Include="\.\.\/Migration\.Api\/Migration\.Api\.csproj"/);
  assert.match(projectSource, /AddProject\("api", "\.\.\/Migration\.Api\/Migration\.Api\.csproj"\)/);
  assert.match(read(`${projectFixture}/Migration.Api/Migration.Api.csproj`), /Microsoft\.NET\.Sdk\.Web/);
  assert.match(read(`${projectFixture}/Migration.Api/Program.cs`), /app\.Run\(\)/);
  const readme = read("evals/project-v2-migration/README.md");
  assert.ok(readme.includes("The qualified edit fixture includes a real sibling"));
  assert.ok(readme.includes("`Migration.Api`"));

  const skill = read("skills/aspire-project-v2-migration/SKILL.md");
  assert.doesNotMatch(skill, /offline evaluation fixture|edit graders|qualified 17\.0 case/i);
  assert.match(skill, /Aspire 17 requires no suppression/);
  assert.match(skill, /older pre-release package\s+may require/);
});

test("Project v2 guidance limits ASPIREDOTNETPROJECT001 to the selected API evidence", () => {
  const skill = read("skills/aspire-project-v2-migration/SKILL.md");
  const patterns = read("skills/aspire-project-v2-migration/references/migration-patterns.md");
  const compatibility = read("skills/aspire-project-v2-migration/references/compatibility-and-validation.md");

  for (const guidance of [skill, patterns, compatibility]) {
    assert.match(guidance, /not an unconditional|only when|Only use|does not require/i);
    assert.match(guidance, /13\.6/);
    assert.match(guidance, /17/);
  }
});
