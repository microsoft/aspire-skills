import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const reference = read("skills/aspireify/references/typescript-authoring.md");
const resourceContinuation = /^(?:with[A-Z_$]|add[A-Z_$]|waitFor|publish[A-Z_$]|getEndpoint$|runAs[A-Z_$])/;
const expressionKeywords = /^(?:return|await|yield|throw|typeof|void|delete|case|in|of|else|do)$/;
const ignoredTypeScriptText = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;

function hasParenthesizedResourceChain(code) {
  const masked = code.replace(ignoredTypeScriptText, text => text.replace(/[^\r\n]/g, " "));
  for (const match of masked.matchAll(/\(\s*await\b/g)) {
    const previous = /([A-Za-z_$][\w$]*|[)\]])\s*$/.exec(masked.slice(0, match.index))?.[1];
    if (previous && !expressionKeywords.test(previous)) continue;
    const isBuilderResource = /^\(\s*await\s*(?:\(\s*)*builder\s*\.\s*add[A-Z_$][\w$]*\s*\(/.test(masked.slice(match.index));
    let depth = 1;
    for (let i = match.index + 1; i < masked.length; i++) {
      if (masked[i] === "(") depth++;
      if (masked[i] === ")" && --depth === 0) {
        const method = /^\s*!?\s*\??\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(masked.slice(i + 1))?.[1];
        if (method && (isBuilderResource || resourceContinuation.test(method))) return true;
        break;
      }
    }
  }
  return false;
}

const section = heading => {
  const content = reference.split(`## ${heading}\n`)[1]?.split("\n## ")[0];
  assert.ok(content, `Missing ${heading} section`);
  return content;
};

test("Aspireify TypeScript examples do not parenthesize awaits to continue fluent chains", () => {
  const root = new URL("../../skills/aspireify/", import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter(file => file.endsWith(".md"));
  let count = 0;
  for (const file of files) {
    const markdown = readFileSync(new URL(file, root), "utf8");
    for (const [, code] of markdown.matchAll(/```(?:ts|typescript)\r?\n([\s\S]*?)\r?\n```/g)) {
      count++;
      assert.equal(hasParenthesizedResourceChain(code), false, file);
    }
  }
  assert.ok(count > 0, "Missing TypeScript examples");
});

test("fluent-chain guard permits awaiting a concrete resource value", () => {
  for (const code of [
    "const resource = await builder.addProject('api', './Api.csproj');",
    "const resource = await builder.addProject('api', './Api.csproj').withReference(db);",
    "builder.addViteApp('web', './web').withReference(api);",
    "await builder.build().run();",
    "const api = await builder\n  .addProject('api', './Api.csproj')\n  .withReference(db);",
    "if (await interaction.isAvailable()) {\n  const result = await interaction.promptInputAsync('a', 'b').then(x => x);\n}",
    "await yarp.addRoute('/api/{**catch-all}', api.getEndpoint('http'));",
    "(await fs.stat(path)).isDirectory();",
    "(await fs.stat(path)).isDirectory()\nawait builder.addRedis('cache').withReference(db);",
    "builder.addViteApp('web', './web').withReference(await api.getEndpoint('http')).waitFor(api);",
    "await builder.addProject('api', './Api').withComputeEnvironment(await builder.addAzureContainerAppEnvironment('aca')).withExternalHttpEndpoints();",
    "builder.addProject('api', './Api').waitFor(await builder.addRedis('cache')).withReference(db);",
    "const example = \"(await builder.addRedis('cache')).withReference(db)\";",
    "// (await builder.addRedis('cache')).withReference(db)",
  ]) {
    assert.equal(hasParenthesizedResourceChain(code), false, code);
  }
  for (const code of [
    "(await builder.addViteApp('web', './web')).withReference(api);",
    "(await builder.addJavaScriptApp('api', '../api', { runScriptName: 'dev' }))\n  .withHttpEndpoint({ name: 'http', env: 'PORT' });",
    "(await builder.addContainer('api', 'image', { args: ['echo; echo (ready)'] })).withReference(db);",
    "(await builder.addProject('api', getPath({ path: './Api' }))).withReference(db);",
    "(await builder.addAzureStorage('s')).runAsEmulator();",
    "(await builder.addRedis('cache'))!.withReference(db);",
    "(await builder.addRedis('cache'))?.withReference(db);",
    "(await (builder.addRedis('cache'))).withReference(db);",
    "return (await builder.addRedis('cache')).withReference(db);",
    "const make = async () => (await builder.addRedis('cache')).withReference(db);",
    "while ((await builder.addRedis('cache')).withReference(db)) {}",
    "const api = (await builder.addProject('api', './Api.csproj'))\n  .withEnvironment('KEY', value);",
    "(await builder.addViteApp('web', './web')).publishAsStaticWebsite({ apiTarget: api });",
    "(await builder.addProject('api', './Api.csproj')).publishAsAzureContainerApp(async () => {});",
    "(await builder.addPostgres('pg')).addDatabase('appdb');",
    "const db = (await pg.addDatabase('db')).withDataVolume();",
    "(await api).withEnvironment('KEY', value);",
  ]) {
    assert.equal(hasParenthesizedResourceChain(code), true, code);
  }
});

test("canonical skeleton awaits lifecycle boundaries without parenthesized awaits", () => {
  const skeleton = section("Skeleton");
  assert.equal(hasParenthesizedResourceChain(skeleton), false);
  assert.match(skeleton, /const builder = await createBuilder\(\);/);
  assert.match(skeleton, /await builder\.build\(\)\.run\(\);/);
});

test("fluent guidance explains promise types without removing required callback awaits", () => {
  const guidance = section("Promise-fluent return types");
  for (const term of ["ResourcePromise", "PromiseLike", "13.3", "trackPromise", "flushPendingPromises", "AppHostUsageError"]) {
    assert.ok(guidance.includes(term), `Missing ${term} explanation`);
  }
  assert.match(guidance, /callback/i);
  assert.match(section("Endpoint Update Behavior"), /await e\.excludeReferenceEndpoint\.set\(true\)/);
  assert.match(section("Dockerfile Builder APIs (experimental)"), /await context\.builder\(\)/);
  assert.match(section("Dockerfile Builder APIs (experimental)"), /await stage\.run\('npm ci'\)/);
  assert.match(section("YARP Routing"), /await yarp\.addRoute\(/);
  assert.match(section("YARP Routing"), /await yarp\.addCatchAllRoute\(/);
  assert.match(section("Compute Environments"), /await app\.configureCustomDomain\(customDomain, certificateName\)/);
  assert.match(reference, /await context\.arguments\(\)/);
  assert.match(reference, /await args\.requiredValue\('message'\)/);
  assert.match(reference, /await context\.services\(\)\.getInteractionService\(\)/);
  assert.match(reference, /await interaction\.isAvailable\(\)/);
});

test("resource and endpoint examples resolve values before reuse", () => {
  const environment = section("Unified `withEnvironment` API");
  assert.match(environment, /const apiKey = await builder\.addParameter\(/);
  assert.match(environment, /const cache = await builder\.addRedis\(/);
  assert.match(environment, /const db = await builder\.addPostgres\(/);
  const endpoint = section("Endpoint Property Expressions");
  assert.match(endpoint, /const httpEndpoint = await api\.getEndpoint\(/);
  assert.match(endpoint, /await httpEndpoint\.property\(EndpointProperty\.Url\)/);
  assert.match(endpoint, /await httpEndpoint\.property\(EndpointProperty\.Host\)/);
  assert.match(endpoint, /await httpEndpoint\.property\(EndpointProperty\.Port\)/);
  assert.match(section("YARP Routing"), /await yarp\.addRoute\([^;\n]*await api\.getEndpoint\(/);
  assert.match(section("YARP Routing"), /await yarp\.addCatchAllRoute\(await web\.getEndpoint\(/);
  assert.match(section("Compute Environments"), /const aca = await builder\.addAzureContainerAppEnvironment\(/);
  assert.match(section("Compute Environments"), /const aks = await builder\.addAzureKubernetesEnvironment\(/);
});

test("TypeScript eval fixture awaits lifecycle boundaries without parenthesized awaits", () => {
  const fixture = read("evals/ts-apphost/apphost.mts");
  assert.equal(hasParenthesizedResourceChain(fixture), false);
  assert.match(fixture, /const builder = await createBuilder\(\)/);
  assert.match(fixture, /await builder\.build\(\)\.run\(\)/);
});
