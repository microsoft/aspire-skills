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
const pinsAspireCli = manifest => Object.entries(manifest.tools ?? {}).some(([id, tool]) =>
  id.toLowerCase() === "aspire.cli" && typeof tool.version === "string" && tool.commands?.includes("aspire"));

const skill = read("skills/aspire-orchestration/SKILL.md");
const reference = read("skills/aspire-orchestration/references/app-commands.md");

test("orchestration prefers a verified repository-pinned CLI from the manifest directory", () => {
  const rules = section(skill, "## CLI Selection");
  for (const required of [
    ".config/dotnet-tools.json", "aspire.cli", "`version`", "`aspire` command",
    "dotnet tool restore", "dotnet aspire <command>", "manifest's directory", "--apphost",
    "dotnet aspire --version", "major version", "dotnet aspire <command> --help",
    "references/app-commands.md#choose-the-aspire-cli"
  ]) {
    assert.ok(rules.includes(required), `CLI Selection is missing: ${required}`);
  }
  assert.match(rules, /Never edit the manifest[^.]*without approval/);
  const errors = section(skill, "## Error Handling");
  assert.match(errors, /\| Command not recognized[^\n]*stale global `aspire`[^\n]*\(#cli-selection\)[^\n]*dotnet aspire <command>/);
});

test("app-commands reference documents a manifest that actually pins Aspire.Cli", () => {
  const rules = section(reference, "## Choose The Aspire CLI");
  const example = /```json\n([\s\S]*?)\n\s*```/.exec(rules);
  assert.ok(example, "Missing manifest example");
  assert.equal(pinsAspireCli(JSON.parse(example[1])), true);
  assert.equal(pinsAspireCli({ version: 1, tools: { "dotnet-ef": { version: "1.0.0", commands: ["dotnet-ef"] } } }), false);
  for (const required of [
    '"isRoot": true', "lists only other tools", "current directory upward",
    "dotnet tool restore", "dotnet aspire start --non-interactive --apphost", "dotnet tool run aspire",
    "instead of silently falling back", "Aspire.AppHost.Sdk", "dotnet aspire <command> --help",
    "Without a manifest that pins `aspire.cli`", "Pin matches the SDK major",
    "Pin mismatches", "Neither matches", "If unsupported, stop",
    "only to commands that support AppHost targeting"
  ]) {
    assert.ok(rules.includes(required), `Choose The Aspire CLI is missing: ${required}`);
  }
});

test("aspireify routes CLI commands through the orchestration CLI selection rules", () => {
  const aspireify = section(read("skills/aspireify/SKILL.md"), "## Project-Local Override");
  assert.match(aspireify, /dotnet tool restore[\s\S]*`dotnet aspire` from the directory containing `\.config\/`/);
  assert.ok(aspireify.indexOf("CLI Selection") < aspireify.indexOf("If `.agents/skills/aspireify/SKILL.md` exists"));
  assert.match(aspireify, /check the selected CLI's version/);
  assert.ok(aspireify.includes("skills/aspire-orchestration/SKILL.md#cli-selection"));
});

test("local tool eval fixture pins the CLI version that matches the AppHost SDK", () => {
  const manifest = JSON.parse(read("evals/local-cli-manifest/.config/dotnet-tools.json"));
  assert.equal(pinsAspireCli(manifest), true);
  const sdk = /<Sdk Name="Aspire\.AppHost\.Sdk" Version="([^"]+)"/.exec(
    read("evals/csharp-apphost/MyApp.AppHost/MyApp.AppHost.csproj"))[1];
  assert.equal(manifest.tools["aspire.cli"].version, sdk);

  const spec = parse(read("skills/aspire-orchestration/evals/eval.yaml"));
  const stimulus = spec.stimuli.find(item => item.name === "orch-local-tool-cli-001");
  assert.ok(stimulus, "Missing local tool eval stimulus");
  assert.ok(stimulus.environment.files.some(file =>
    file.src === "../../../evals/local-cli-manifest/.config/dotnet-tools.json" && file.dest === ".config/dotnet-tools.json"));
  const compatibility = stimulus.graders.find(grader => grader.name === "checks-version-before-lifecycle");
  assert.match(compatibility.config.prompt, /version AND confirm the command with `--help`/);
  const invocation = stimulus.graders.find(grader => grader.name === "prefers-pinned-local-tool");
  assert.ok(invocation.config.prompt.includes("--non-interactive"));
});
