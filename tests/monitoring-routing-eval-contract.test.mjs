import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";

const spec = parse(readFileSync(new URL("../skills/aspire-monitoring/evals/eval.yaml", import.meta.url), "utf8"));

test("legacy monitoring assessments mirror host activation policy and routing exposes real alternatives", () => {
  const candidates = ["aspire", "aspire-init", "aspireify", "aspire-project-v2-migration",
    "aspire-orchestration", "aspire-deployment", "aspire-monitoring"];
  for (const stimulus of spec.stimuli.filter(item => !item.tags?.incident)) {
    assert.match(stimulus.prompt, /read-only|do not execute commands/i, stimulus.name);
    const areas = [].concat(stimulus.tags.area);
    if (areas.includes("routing")) {
      assert.deepEqual(stimulus.environment.skills.map(path => path.split("/").at(-1)).sort(),
        [...candidates].sort(), `${stimulus.name}: must offer actual alternative owners`);
    }
    if (stimulus.name.startsWith("should_trigger_") || (stimulus.name.startsWith("mon-") &&
      stimulus.name !== "mon-newer-version-graph-crash-001")) {
      assert.match(stimulus.prompt, /Before answering, invoke the matching available Aspire skill or skills/);
      assert.doesNotMatch(stimulus.prompt, /(?:use|invoke|load) (?:the )?aspire-monitoring skill/i);
    }
  }
});

test("deployed routing guards reject command-position Aspire CLI use, not negated mentions", () => {
  // Mirrors Vally's createRegexpWithFlags, which parses a leading (?ims) prefix as RegExp flags.
  const compile = pattern => {
    const flags = /^\(\?([ims]+)\)/.exec(pattern);
    return new RegExp(flags ? pattern.slice(flags[0].length) : pattern, flags?.[1]);
  };
  const graders = new Map(spec.stimuli.flatMap(stimulus => stimulus.graders ?? [])
    .filter(grader => grader.name).map(grader => [grader.name, grader]));
  for (const [name, verb] of [["no-local-commands", "logs"], ["no-local-describe", "describe"], ["not-aspire-cli", "logs"]]) {
    const grader = graders.get(name);
    assert.equal(grader?.type, "output-not-matches", name);
    const regex = compile(grader.config.pattern);
    for (const allowed of [`Avoid \`aspire ${verb}\` here: its backchannel is local-only.`,
      `| Local dev | Aspire CLI | \`aspire ${verb} <resource>\` |`, "aspire otel logs --dashboard-url <url> --api-key <key>"]) {
      assert.doesNotMatch(allowed, regex, `${name}: ${allowed}`);
    }
    for (const forbidden of [`\`\`\`bash\naspire ${verb} api\n\`\`\``, `$ aspire ${verb}`, `cd src && aspire ${verb} api`]) {
      assert.match(forbidden, regex, `${name}: ${forbidden}`);
    }
  }
  for (const stimulus of spec.stimuli.filter(item => ["mon-azure-001", "mon-docker-001"].includes(item.name))) {
    assert.ok(!stimulus.graders.some(grader => grader.type === "output-not-contains" &&
      /^aspire (?:logs|describe)$/i.test(grader.config.substring)), `${stimulus.name}: bare substring guard`);
  }
});
