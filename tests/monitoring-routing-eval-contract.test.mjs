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
      const effective = new Set([...spec.environment.skills, ...stimulus.environment.skills]
        .map(path => path.split("/").at(-1)));
      assert.deepEqual([...effective].sort(), [...candidates, "aspire-terminals"].sort(),
        `${stimulus.name}: must offer actual alternative owners`);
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
  for (const [name, verbs] of [["no-local-commands", ["logs", "describe"]], ["not-aspire-cli", ["logs"]]]) {
    const grader = graders.get(name);
    assert.equal(grader?.type, "output-not-matches", name);
    const regex = compile(grader.config.pattern);
    for (const verb of verbs) {
      for (const allowed of [`Avoid \`aspire ${verb}\` here: its backchannel is local-only.`,
        `| Local dev | Aspire CLI | \`aspire ${verb} <resource>\` |`, `| Local | aspire ${verb} |`,
        "aspire otel logs --dashboard-url <url> --api-key <key>",
        `Aspire ${verb} uses a local backchannel, so it can't reach Azure.`,
        `Skip the Aspire CLI here; aspire ${verb} only reaches a local AppHost.`,
        `> Aspire ${verb} won't see deployed resources.`, `> aspire ${verb} only reaches a local AppHost.`,
        `- \`aspire ${verb}\` only reaches a local AppHost.`]) {
        assert.doesNotMatch(allowed, regex, `${name}: ${allowed}`);
      }
      for (const forbidden of [`\`\`\`bash\naspire ${verb} api\n\`\`\``, `$ aspire ${verb}`, `cd src && aspire ${verb} api`,
        `cd src || aspire ${verb} api`, `PS> aspire ${verb} api`, `PS C:\\src> aspire ${verb} api`]) {
        assert.match(forbidden, regex, `${name}: ${forbidden}`);
      }
    }
  }
  for (const [stimulusName, outcomes] of [
    ["mon-azure-001", [/Azure-side tools/, /Container Apps workload.*Front Door layer/, /local AppHost backchannel/]],
    ["mon-docker-001", [/`docker compose logs`/]]]) {
    const stimulus = spec.stimuli.find(item => item.name === stimulusName);
    assert.ok(!stimulus.graders.some(grader => grader.type === "output-not-contains" &&
      /^aspire (?:logs|describe)$/i.test(grader.config.substring)), `${stimulusName}: bare substring guard`);
    // Prose and list recommendations ("Run \`aspire logs api\`") are judged; the regexes only catch shell positions.
    // Vally scores the stimulus rubric in every prompt judge, so a second judge would repeat the same criteria.
    const judges = stimulus.graders.filter(grader => grader.type === "prompt");
    assert.equal(judges.length, 1, `${stimulusName}: use one rubric-backed judge`);
    assert.equal(judges[0].config.scoring, "binary", stimulusName);
    assert.equal(judges[0].config.prompt, undefined, `${stimulusName}: put scored criteria in the rubric`);
    // Unweighted graders count equally, so any lone failure, including the judge, must fail the trial.
    const count = stimulus.graders.length + (spec.graders?.length ?? 0);
    assert.ok(!spec.scoring.weights && (count - 1) / count < spec.scoring.threshold,
      `${stimulusName}: one failed grader must drop the trial below the threshold`);
    for (const criterion of [...outcomes, /does not recommend running `aspire logs`/]) {
      assert.ok(stimulus.rubric?.some(item => criterion.test(item)), `${stimulusName}: rubric must score ${criterion}`);
    }
  }
});
