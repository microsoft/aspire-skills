import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatOwnerEvidenceMarkdown,
  isBotAuthor,
  isReleaseOrMergePr,
  linearDecayWeight,
  matchPrToAreas,
  parseCodeowners,
  scoreAreaOwners,
} from "../.github/skills/issue-triage/scripts/score-owners.mjs";

const NOW = new Date("2026-12-14T12:00:00.000Z");

test("linearDecayWeight decays linearly from 1 to 0 over the window and excludes older events", () => {
  assert.equal(linearDecayWeight("2026-12-14T12:00:00.000Z", NOW.getTime(), 90), 1);
  assert.equal(linearDecayWeight("2026-10-30T12:00:00.000Z", NOW.getTime(), 90), 0.5);
  assert.equal(linearDecayWeight("2026-09-15T12:00:00.000Z", NOW.getTime(), 90), 0);
  assert.equal(linearDecayWeight("2026-09-14T11:59:59.000Z", NOW.getTime(), 90), null);
});

test("matchPrToAreas ignores plugin mirrors, opencode catalogs, and CHANGELOG while routing evals and tests cleanly", () => {
  assert.deepEqual(
    matchPrToAreas([
      { path: "skills/aspireify/SKILL.md" },
      { path: ".github/plugins/aspire-skills/skills/aspireify/SKILL.md" },
      { path: "opencode/v2/skills/aspireify/SKILL.md" },
      { path: "CHANGELOG.md" },
      { path: "tests/aspireify/renderer.test.mjs" },
    ]),
    ["area-aspireify"]
  );

  assert.deepEqual(
    matchPrToAreas([
      { path: "skills/aspireify/evals/task.yaml" },
      { path: ".github/workflows/skill-eval-gate.yml" },
    ]),
    ["area-evals"]
  );

  assert.deepEqual(
    matchPrToAreas([{ path: "tests/release-versions.test.mjs" }]),
    ["area-engineering"]
  );

  assert.deepEqual(
    matchPrToAreas([{ path: "docs/canvas-ui.md" }]),
    ["area-canvas"]
  );
});

test("isBotAuthor and isReleaseOrMergePr exclude bots and release/bump/backport PRs", () => {
  assert.equal(isBotAuthor({ login: "app/dependabot", is_bot: true }), true);
  assert.equal(isBotAuthor({ login: "app/aspire-repo-bot", is_bot: false }), true);
  assert.equal(isBotAuthor({ login: "Copilot", is_bot: false }), true);
  assert.equal(isBotAuthor({ login: "copilot-swe-agent", is_bot: false }), true);
  assert.equal(isBotAuthor({ login: "ellahathaway", is_bot: false }), false);

  assert.equal(isReleaseOrMergePr({ headRefName: "release/0.0.6", title: "Release 0.0.6" }), true);
  assert.equal(isReleaseOrMergePr({ headRefName: "bump-dev/0.0.7", title: "Bump dev version to 0.0.7" }), true);
  assert.equal(isReleaseOrMergePr({ headRefName: "backport/pr-111-to-dev", title: "Merge main into dev" }), true);
  assert.equal(isReleaseOrMergePr({ headRefName: "maintenance/doctor-fix", title: "Fix Aspire Doctor output" }), false);
});

test("scoreAreaOwners weights 90d PRs, 180d completed issues, and path-specific CODEOWNERS while excluding bots, reporter, and wildcard CODEOWNERS", () => {
  const codeowners = parseCodeowners(`
    # Repo wildcard should not give a flat +1 bonus
    * @alice @bob
    extensions/ @bob
  `);

  const mergedPrs = [
    // Today -> weight 1.0 -> 3.0 points for alice
    {
      number: 200,
      title: "Fix canvas layout",
      url: "https://github.com/microsoft/aspire-skills/pull/200",
      author: { login: "alice", is_bot: false },
      mergedAt: "2026-12-14T12:00:00.000Z",
      headRefName: "alice/canvas-layout",
      files: [{ path: "extensions/aspire-apphosts/ui/app.js" }],
    },
    // 45 days ago -> weight 0.5 -> 1.5 points for bob
    {
      number: 180,
      title: "Update doctor canvas",
      url: "https://github.com/microsoft/aspire-skills/pull/180",
      author: { login: "bob", is_bot: false },
      mergedAt: "2026-10-30T12:00:00.000Z",
      headRefName: "bob/doctor",
      files: [{ path: "extensions/aspire-doctor/extension.mjs" }],
    },
    // Release PR must be ignored
    {
      number: 168,
      title: "Release 0.0.6",
      url: "https://github.com/microsoft/aspire-skills/pull/168",
      author: { login: "bob", is_bot: false },
      mergedAt: "2026-12-10T12:00:00.000Z",
      headRefName: "release/0.0.6",
      files: [{ path: "extensions/aspire-doctor/extension.mjs" }],
    },
    // Reporter carol must be excluded
    {
      number: 201,
      title: "Canvas tweak",
      url: "https://github.com/microsoft/aspire-skills/pull/201",
      author: { login: "carol", is_bot: false },
      mergedAt: "2026-12-14T12:00:00.000Z",
      headRefName: "carol/tweak",
      files: [{ path: "extensions/aspireify/ui/app.js" }],
    },
    // Bot must be excluded
    {
      number: 202,
      title: "Bot tweak",
      url: "https://github.com/microsoft/aspire-skills/pull/202",
      author: { login: "app/dependabot", is_bot: true },
      mergedAt: "2026-12-14T12:00:00.000Z",
      headRefName: "dependabot/npm",
      files: [{ path: "extensions/aspireify/ui/app.js" }],
    },
  ];

  const closedIssues = [
    // 90 days ago in 180-day window -> weight 0.5 -> 1.0 points for bob
    {
      number: 50,
      url: "https://github.com/microsoft/aspire-skills/issues/50",
      labels: [{ name: "area-canvas" }],
      assignees: [{ login: "bob", is_bot: false }],
      closedAt: "2026-09-15T12:00:00.000Z",
      stateReason: "COMPLETED",
    },
    // NOT_PLANNED must be excluded
    {
      number: 51,
      url: "https://github.com/microsoft/aspire-skills/issues/51",
      labels: [{ name: "area-canvas" }],
      assignees: [{ login: "bob", is_bot: false }],
      closedAt: "2026-12-14T12:00:00.000Z",
      stateReason: "NOT_PLANNED",
    },
  ];

  const result = scoreAreaOwners({
    area: "area-canvas",
    mergedPrs,
    closedIssues,
    codeownersRules: codeowners,
    excludeLogins: ["Carol"],
    now: NOW,
  });

  // bob: 3 * 0.5 + 2 * 0.5 + 1 (extensions/ CODEOWNERS) = 3.500
  // alice: 3 * 1.0 + 0 + 0 (wildcard ignored) = 3.000
  assert.equal(result.totalAreaPrs, 4);
  assert.equal(result.totalAreaCompletedIssues, 1);
  assert.deepEqual(result.wildcardCodeowners, ["alice", "bob"]);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates[0].login, "bob");
  assert.equal(result.candidates[0].score, 3.5);
  assert.equal(result.candidates[0].codeownersMatch, true);
  assert.equal(result.candidates[1].login, "alice");
  assert.equal(result.candidates[1].score, 3);
  assert.equal(result.candidates[1].codeownersMatch, false);

  const md = formatOwnerEvidenceMarkdown(result);
  assert.match(md, /@bob, score \*\*3\.500\*\*/);
  assert.match(md, /a canvas-area routing suggestion, not an assignment/);
  assert.match(md, /\[#180\]/);
  assert.match(md, /\[#50\]/);
  assert.doesNotMatch(md, /\u2014/);
});
