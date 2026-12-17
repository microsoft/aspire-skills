import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function sourceConfig(sourceOverride) {
  const sourceUrl = new URL(sourceOverride);
  assert.equal(sourceUrl.protocol, "https:", "Qualification source must use HTTPS");
  const xmlSource = sourceUrl.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return `<?xml version="1.0" encoding="utf-8"?>\n<configuration><packageSources><clear /><add key="qualification-override" value="${xmlSource}" /></packageSources></configuration>\n`;
}

function main() {
  const fixture = fileURLToPath(new URL(".", import.meta.url));
  const currentVersion = "17.0.1";
  const legacyVersion = "13.5.3";
  const reference = readFileSync(new URL("../../skills/aspire-terminals/references/apphost-terminals.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const recipes = [...reference.matchAll(/```csharp\n(#pragma[\s\S]*?)\n```/g)].map(match => match[1]);
  assert.equal(recipes.length, 4, "Expected dock, manual prompt, Work prompt and headless recipes");
  const resource = readFileSync(new URL("../../skills/aspire-terminals/references/resource-terminals.md", import.meta.url), "utf8")
    .replace(/\r\n/g, "\n")
    .match(/```csharp\n([\s\S]*?)\n```/)[1];
  assert.doesNotMatch(resource, /^[ \t]*#[ \t]*pragma[ \t]+warning\b/m,
    "The documented Aspire 17 resource recipe must compile without suppression");
  const root = mkdtempSync(join(tmpdir(), "aspire-terminal-qualification-"));
  const restoreAndBuild = project => {
    const restoreArgs = ["restore", project, "--configfile", join(root, "NuGet.config")];
    restoreArgs.push("--verbosity", "minimal");
    execFileSync("dotnet", restoreArgs, {
      cwd: root, stdio: "inherit", timeout: 240_000
    });
    execFileSync("dotnet", ["build", project, "--no-restore", "--nologo", "-v:q"], {
      cwd: root, stdio: "inherit", timeout: 240_000
    });
  };
  try {
    cpSync(join(fixture, "app"), join(root, "app"), { recursive: true });
    const config = join(root, "NuGet.config");
    const sourceOverride = process.env.ASPIRE_TERMINAL_NUGET_SOURCE;
    if (sourceOverride) {
      writeFileSync(config, sourceConfig(sourceOverride));
      console.log("Using ASPIRE_TERMINAL_NUGET_SOURCE instead of the checked-in NuGet feeds.");
    } else {
      cpSync(join(fixture, "NuGet.config"), config);
    }
    const source = readFileSync(join(root, "app/Program.cs"), "utf8")
      .replace("builder.Build().Run();", "var worker = resource;\nbuilder.Build().Run();");
    writeFileSync(join(root, "app/Program.cs"),
      source.replace("builder.Build().Run();", `${resource}\n${recipes.join("\n\n")}\n\nbuilder.Build().Run();`));
    restoreAndBuild(join(root, "app/AppHost.csproj"));
    cpSync(join(fixture, "app"), join(root, "legacy"), { recursive: true });
    const project = readFileSync(join(root, "legacy/AppHost.csproj"), "utf8")
      .replaceAll(currentVersion, legacyVersion);
    writeFileSync(join(root, "legacy/AppHost.csproj"), project);
    const legacyResource = `#pragma warning disable ASPIRETERMINAL001\n${resource}\n#pragma warning restore ASPIRETERMINAL001`;
    writeFileSync(join(root, "legacy/Program.cs"),
      source.replace("builder.Build().Run();", `${legacyResource}\nbuilder.Build().Run();`));
    restoreAndBuild(join(root, "legacy/AppHost.csproj"));
    console.log(`Restore and compile succeeded for four AppHost recipes and unsuppressed resource PTY on ${currentVersion}.`);
    console.log(`Restore and compile succeeded for resource PTY with legacy suppression on ${legacyVersion} (compile-only; service not run).`);
    console.log("Runtime behavior was not exercised.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
