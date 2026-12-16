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
