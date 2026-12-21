import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const section = (text, heading) => {
  const start = text.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `Missing section: ${heading}`);
  const level = heading.match(/^#+/)[0];
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(new RegExp(`\\n${level} `));
  return end === -1 ? rest : rest.slice(0, end);
};

const skill = read("skills/aspire-orchestration/SKILL.md");
const reference = read("skills/aspire-orchestration/references/app-commands.md");

test("orchestration checks the PATH aspire CLI against the AppHost SDK", () => {
  const rules = section(skill, "## CLI Version Check");
  for (const required of [
    "`aspire` CLI on `PATH`", "aspire --version", "Aspire.AppHost.Sdk", "#:sdk",
    "aspire <command> --help", "older than the AppHost's Aspire version", "`packages`", "aspire.config.json", "aspire update --self",
    "Never update the CLI without approval", "Do not switch to `dotnet aspire` automatically",
    "references/app-commands.md#check-the-aspire-cli-version"
  ]) {
    assert.ok(rules.includes(required), `CLI Version Check is missing: ${required}`);
  }
  assert.doesNotMatch(rules, /dotnet tool restore/);
  const errors = section(skill, "## Error Handling");
  assert.match(errors, /\| Command not recognized[^\n]*older than the AppHost's Aspire version[^\n]*\(#cli-version-check\)[^\n]*aspire update --self/);
});

test("app-commands reference recommends updating an outdated CLI instead of switching tools", () => {
  const rules = section(reference, "## Check The Aspire CLI Version");
  for (const required of [
    "aspire --version", "aspire <command> --help", "Aspire.AppHost.Sdk",
    "CLI is older than the AppHost's Aspire version", "recommend `aspire update --self`", "only after approval",
    "For TypeScript and Go AppHosts", "`--help` confirms the command", "Neither the version nor command support", "Do not prefer `dotnet aspire` automatically"
  ]) {
    assert.ok(rules.includes(required), `Check The Aspire CLI Version is missing: ${required}`);
  }
  assert.doesNotMatch(reference, /## Choose The Aspire CLI/);
});

test("aspireify links to the orchestration CLI version check", () => {
  const aspireify = section(read("skills/aspireify/SKILL.md"), "## Project-Local Override");
  assert.ok(aspireify.includes("skills/aspire-orchestration/SKILL.md#cli-version-check"));
  assert.match(aspireify, /aspire update --self/);
  assert.doesNotMatch(aspireify, /dotnet aspire/);
});

test("CLI version eval grades an outdated PATH CLI without defaulting to the local tool", () => {
  const sdk = /<Sdk Name="Aspire\.AppHost\.Sdk" Version="([^"]+)"/.exec(
    read("evals/csharp-apphost/MyApp.AppHost/MyApp.AppHost.csproj"))[1];
  const spec = parse(read("skills/aspire-orchestration/evals/eval.yaml"));
  const stimulus = spec.stimuli.find(item => item.name === "orch-cli-version-check-001");
  assert.ok(stimulus, "Missing CLI version eval stimulus");
  assert.ok(stimulus.prompt.includes("13.1.1"));
  const versions = stimulus.graders.find(grader => grader.name === "compares-cli-and-sdk-versions");
  assert.ok(versions.config.prompt.includes(sdk));
  const update = stimulus.graders.find(grader => grader.name === "recommends-path-cli-update");
  assert.match(update.config.prompt, /rather\s+than automatically switching to `dotnet aspire`/);
  assert.ok(stimulus.graders.some(grader => grader.type === "output-contains" && grader.config.substring === "aspire update --self"));
});