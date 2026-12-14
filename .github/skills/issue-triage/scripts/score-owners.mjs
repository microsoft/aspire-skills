import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MS_PER_DAY = 86_400_000;

export const DEFAULT_PR_WINDOW_DAYS = 90;
export const DEFAULT_ISSUE_WINDOW_DAYS = 180;
export const PR_MULTIPLIER = 3;
export const ISSUE_MULTIPLIER = 2;
export const CODEOWNERS_BONUS = 1;

export const AREAS = [
  "area-aspireify",
  "area-orchestration",
  "area-deployment",
  "area-monitoring",
  "area-canvas",
  "area-evals",
  "area-engineering",
];

// Canonical area prefixes used for both PR file routing and path-specific CODEOWNERS matching.
export const AREA_PATH_PREFIXES = {
  "area-aspireify": [
    "skills/aspireify/",
    "skills/aspire-init/",
    "skills/aspire-project-v2-migration/",
  ],
  "area-orchestration": [
    "skills/aspire-orchestration/",
    "skills/aspire-terminals/",
    "skills/aspire/",
  ],
  "area-deployment": [
    "skills/aspire-deployment/",
  ],
  "area-monitoring": [
    "skills/aspire-monitoring/",
  ],
  "area-canvas": [
    "extensions/",
    "assets/canvas/",
    "docs/canvas-ui.md",
  ],
  "area-evals": [
    "evals/",
    ".github/workflows/skill-eval",
    ".github/workflows/skill-experiment.yml",
    "scripts/check-eval-results.mjs",
    "scripts/redact-eval-artifacts.mjs",
  ],
  "area-engineering": [
    ".github/",
    "scripts/",
    "tests/",
    "package.json",
    "package-lock.json",
    "docs/development.md",
    "CONTRIBUTING.md",
    "README.md",
  ],
};

const KNOWN_BOT_LOGINS = new Set([
  "copilot",
  "copilot-swe-agent",
  "dependabot",
  "github-actions",
  "aspire-repo-bot",
  "microsoft-github-policy-service",
]);

const RELEASE_OR_MERGE_BRANCH_RE = /^(release|bump-dev|backport)\//i;
const RELEASE_OR_MERGE_TITLE_RE =
  /^(Release\b|Prepare (?:release\b|v?\d)|Advance dev\b|Bump dev\b|Backport\b|Merge (?:main|release\/))/i;

function normalizePath(filePath) {
  return String(filePath ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
}

export function isBotAuthor(author) {
  if (!author) return true;
  if (typeof author === "string") {
    return isBotLogin(author);
  }
  if (author.is_bot === true) return true;
  return isBotLogin(author.login);
}

export function isBotLogin(login) {
  if (!login || typeof login !== "string") return true;
  const trimmed = login.trim().toLowerCase();
  if (!trimmed) return true;
  if (trimmed.startsWith("app/") || trimmed.endsWith("[bot]")) return true;
  return KNOWN_BOT_LOGINS.has(trimmed);
}

export function isReleaseOrMergePr(pr) {
  const head = String(pr?.headRefName ?? "");
  const title = String(pr?.title ?? "").trim();
  return RELEASE_OR_MERGE_BRANCH_RE.test(head) || RELEASE_OR_MERGE_TITLE_RE.test(title);
}

function classifySingleFile(rawPath) {
  const path = normalizePath(rawPath);
  if (!path) return { area: null, testOnly: false };

  // Ignore mirrored plugin symlinks, generated OpenCode catalogs, and changelog notes.
  if (
    path.startsWith(".github/plugins/") ||
    path.startsWith("opencode/") ||
    path === "CHANGELOG.md"
  ) {
    return { area: null, testOnly: false };
  }

  // Eval files under evals/, any skill's evals/ subtree, or eval workflows/scripts.
  if (
    path.startsWith("evals/") ||
    /^skills\/[^/]+\/evals\//.test(path) ||
    path.startsWith(".github/workflows/skill-eval") ||
    path === ".github/workflows/skill-experiment.yml" ||
    path === "scripts/check-eval-results.mjs" ||
    path === "scripts/redact-eval-artifacts.mjs"
  ) {
    return { area: "area-evals", testOnly: false };
  }

  if (
    path.startsWith("skills/aspireify/") ||
    path.startsWith("skills/aspire-init/") ||
    path.startsWith("skills/aspire-project-v2-migration/")
  ) {
    return { area: "area-aspireify", testOnly: false };
  }

  if (
    path.startsWith("skills/aspire-orchestration/") ||
    path.startsWith("skills/aspire-terminals/") ||
    path.startsWith("skills/aspire/")
  ) {
    return { area: "area-orchestration", testOnly: false };
  }

  if (path.startsWith("skills/aspire-deployment/")) {
    return { area: "area-deployment", testOnly: false };
  }

  if (path.startsWith("skills/aspire-monitoring/")) {
    return { area: "area-monitoring", testOnly: false };
  }

  if (
    path.startsWith("extensions/") ||
    path.startsWith("assets/canvas/") ||
    path === "docs/canvas-ui.md"
  ) {
    return { area: "area-canvas", testOnly: false };
  }

  // Tests that accompany a skill/canvas PR follow that PR's primary area rather than inflating area-engineering.
  if (path.startsWith("tests/")) {
    return { area: null, testOnly: true };
  }

  if (
    path.startsWith(".github/") ||
    path.startsWith("scripts/") ||
    path.startsWith("docs/") ||
    path === "package.json" ||
    path === "package-lock.json" ||
    path === "CONTRIBUTING.md" ||
    path === "README.md"
  ) {
    return { area: "area-engineering", testOnly: false };
  }

  return { area: null, testOnly: false };
}

export function matchPrToAreas(files) {
  const matched = new Set();
  let touchedTests = false;

  for (const entry of files ?? []) {
    const filePath = typeof entry === "string" ? entry : entry?.path;
    const result = classifySingleFile(filePath);
    if (result.area) {
      matched.add(result.area);
    } else if (result.testOnly) {
      touchedTests = true;
    }
  }

  if (touchedTests && matched.size === 0) {
    matched.add("area-engineering");
  }

  return [...matched];
}

export function parseCodeowners(text) {
  const rules = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const pattern = parts[0];
    const owners = parts
      .slice(1)
      .filter(token => token.startsWith("@") && !token.includes("/"))
      .map(token => token.slice(1));
    if (owners.length === 0) continue;
    const isWildcard = pattern === "*" || pattern === "/*" || pattern === "**";
    rules.push({ pattern, owners, isWildcard });
  }
  return rules;
}

function codeownerPatternMatchesArea(pattern, area) {
  const normalized = normalizePath(pattern).replace(/\*+$/, "");
  if (!normalized) return false;
  const prefixes = AREA_PATH_PREFIXES[area] ?? [];
  return prefixes.some(prefix => {
    const cleanPrefix = normalizePath(prefix);
    return cleanPrefix.startsWith(normalized) || normalized.startsWith(cleanPrefix);
  });
}

export function linearDecayWeight(eventIso, nowMs, windowDays) {
  const eventMs = Date.parse(eventIso);
  if (!Number.isFinite(eventMs)) return null;
  const ageDays = (nowMs - eventMs) / MS_PER_DAY;
  if (ageDays < 0) return 1;
  if (ageDays > windowDays) return null;
  return (windowDays - ageDays) / windowDays;
}

export function scoreAreaOwners({
  area,
  mergedPrs = [],
  closedIssues = [],
  codeownersRules = [],
  excludeLogins = [],
  now = new Date(),
  prWindowDays = DEFAULT_PR_WINDOW_DAYS,
  issueWindowDays = DEFAULT_ISSUE_WINDOW_DAYS,
  top = 3,
}) {
  if (!AREAS.includes(area)) {
    throw new Error(`Unknown area "${area}". Expected one of: ${AREAS.join(", ")}`);
  }

  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) {
    throw new Error(`Invalid timestamp: ${now}`);
  }

  const excluded = new Set(
    excludeLogins.filter(Boolean).map(login => String(login).trim().toLowerCase())
  );

  const candidates = new Map();
  const canonicalLogins = new Map();

  function getCandidate(login) {
    const key = login.toLowerCase();
    if (!canonicalLogins.has(key)) {
      canonicalLogins.set(key, login);
    }
    if (!candidates.has(key)) {
      candidates.set(key, {
        login: canonicalLogins.get(key),
        prCount: 0,
        prWeight: 0,
        latestPrDate: null,
        issueCount: 0,
        issueWeight: 0,
        latestIssueDate: null,
        codeownersMatch: false,
        codeownersPatterns: [],
        examples: [],
      });
    }
    return candidates.get(key);
  }

  let totalAreaPrs = 0;
  for (const pr of mergedPrs) {
    if (!pr?.mergedAt || isReleaseOrMergePr(pr)) continue;
    const weight = linearDecayWeight(pr.mergedAt, nowMs, prWindowDays);
    if (weight === null) continue;

    const areas = matchPrToAreas(pr.files);
    if (!areas.includes(area)) continue;
    totalAreaPrs += 1;

    if (isBotAuthor(pr.author)) continue;
    const login = pr.author?.login;
    if (!login || excluded.has(login.toLowerCase())) continue;

    const entry = getCandidate(login);
    entry.prCount += 1;
    entry.prWeight += weight;
    const dateStr = pr.mergedAt.slice(0, 10);
    if (!entry.latestPrDate || dateStr > entry.latestPrDate) {
      entry.latestPrDate = dateStr;
    }
    entry.examples.push({
      kind: "pr",
      number: pr.number,
      url: pr.url,
      date: pr.mergedAt,
    });
  }

  let totalAreaCompletedIssues = 0;
  for (const issue of closedIssues) {
    if (!issue?.closedAt) continue;
    const reason = String(issue.stateReason ?? "").toUpperCase();
    if (reason === "NOT_PLANNED" || reason === "DUPLICATE") continue;

    const weight = linearDecayWeight(issue.closedAt, nowMs, issueWindowDays);
    if (weight === null) continue;

    const labelNames = (issue.labels ?? []).map(label =>
      typeof label === "string" ? label : label?.name
    );
    if (!labelNames.includes(area)) continue;
    totalAreaCompletedIssues += 1;

    const seenAssignees = new Set();
    for (const assignee of issue.assignees ?? []) {
      if (isBotAuthor(assignee)) continue;
      const login = typeof assignee === "string" ? assignee : assignee?.login;
      if (!login) continue;
      const key = login.toLowerCase();
      if (excluded.has(key) || seenAssignees.has(key)) continue;
      seenAssignees.add(key);

      const entry = getCandidate(login);
      entry.issueCount += 1;
      entry.issueWeight += weight;
      const dateStr = issue.closedAt.slice(0, 10);
      if (!entry.latestIssueDate || dateStr > entry.latestIssueDate) {
        entry.latestIssueDate = dateStr;
      }
      entry.examples.push({
        kind: "issue",
        number: issue.number,
        url: issue.url,
        date: issue.closedAt,
      });
    }
  }

  const wildcardOwners = new Set();
  for (const rule of codeownersRules) {
    if (rule.isWildcard) {
      for (const owner of rule.owners) wildcardOwners.add(owner);
      continue;
    }
    if (!codeownerPatternMatchesArea(rule.pattern, area)) continue;
    for (const owner of rule.owners) {
      if (isBotLogin(owner) || excluded.has(owner.toLowerCase())) continue;
      const entry = getCandidate(owner);
      entry.codeownersMatch = true;
      if (!entry.codeownersPatterns.includes(rule.pattern)) {
        entry.codeownersPatterns.push(rule.pattern);
      }
    }
  }

  const scored = [...candidates.values()].map(entry => {
    const codeownersBonus = entry.codeownersMatch ? CODEOWNERS_BONUS : 0;
    const rawScore =
      PR_MULTIPLIER * entry.prWeight +
      ISSUE_MULTIPLIER * entry.issueWeight +
      codeownersBonus;
    const sortedExamples = [...entry.examples]
      .sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number)
      .slice(0, 3)
      .map(({ kind, number, url, date }) => ({ kind, number, url, date: date.slice(0, 10) }));
    const latestActivity = [entry.latestPrDate, entry.latestIssueDate]
      .filter(Boolean)
      .sort()
      .at(-1) ?? "";

    return {
      login: entry.login,
      score: Number(rawScore.toFixed(3)),
      rawScore,
      prCount: entry.prCount,
      prWeight: Number(entry.prWeight.toFixed(3)),
      latestPrDate: entry.latestPrDate,
      issueCount: entry.issueCount,
      issueWeight: Number(entry.issueWeight.toFixed(3)),
      latestIssueDate: entry.latestIssueDate,
      codeownersMatch: entry.codeownersMatch,
      codeownersPatterns: entry.codeownersPatterns,
      latestActivity,
      examples: sortedExamples,
    };
  });

  scored.sort(
    (a, b) =>
      b.rawScore - a.rawScore ||
      b.latestActivity.localeCompare(a.latestActivity) ||
      a.login.localeCompare(b.login)
  );

  return {
    area,
    generatedAt: new Date(nowMs).toISOString(),
    prWindowDays,
    issueWindowDays,
    totalAreaPrs,
    totalAreaCompletedIssues,
    wildcardCodeowners: [...wildcardOwners],
    excludedLogins: [...excluded],
    candidates: scored.slice(0, top).map(({ rawScore, latestActivity, ...rest }) => rest),
  };
}

export function formatOwnerEvidenceMarkdown(result, repo = "microsoft/aspire-skills") {
  const areaShort = result.area.replace(/^area-/, "");
  const top = result.candidates[0];
  if (!top) {
    return (
      `**Suggested owner(s)**: none (no qualifying activity in ${result.area} over the last ` +
      `${result.prWindowDays}/${result.issueWindowDays} days after excluding bots and the reporter).`
    );
  }

  const runnersUp = result.candidates
    .slice(1)
    .map(c => `@${c.login} (score **${c.score.toFixed(3)}**)`)
    .join(", ");
  const headerSuffix = runnersUp ? `; next: ${runnersUp}` : "";
  const article = /^[aeiou]/i.test(areaShort) ? "an" : "a";
  const lines = [
    `**Suggested owner(s)**: @${top.login}, score **${top.score.toFixed(3)}**${headerSuffix}, ${article} ${areaShort}-area routing suggestion, not an assignment.`,
    "Evidence:",
  ];

  const dates = [];
  if (top.latestPrDate) dates.push(`latest qualifying merge: ${top.latestPrDate}`);
  if (top.latestIssueDate) dates.push(`latest qualifying closure: ${top.latestIssueDate}`);
  const datePart = dates.length > 0 ? ` ${dates[0][0].toUpperCase()}${dates[0].slice(1)}${dates[1] ? `; ${dates[1]}` : ""}.` : "";

  const exampleLinks = top.examples.map(ex => {
    const href =
      ex.url ||
      `https://github.com/${repo}/${ex.kind === "pr" ? "pull" : "issues"}/${ex.number}`;
    return `[#${ex.number}](${href})`;
  });
  const examplesPart = exampleLinks.length > 0 ? ` Examples: ${exampleLinks.join(", ")}.` : "";

  lines.push(
    `- Across ${result.totalAreaPrs} substantive merged ${areaShort}-area PRs in the last ${result.prWindowDays} days and ${result.totalAreaCompletedIssues} completed ${areaShort}-area issues in the last ${result.issueWindowDays} days, @${top.login} authored ${top.prCount} PR(s) and was assigned ${top.issueCount} completed issue(s).${datePart}${examplesPart}`
  );

  if (top.codeownersMatch) {
    lines.push(
      `- [.github/CODEOWNERS](https://github.com/${repo}/blob/main/.github/CODEOWNERS) lists @${top.login} for ${top.codeownersPatterns.map(p => `\`${p}\``).join(", ")} (+${CODEOWNERS_BONUS}).`
    );
  } else if (result.wildcardCodeowners.length > 0) {
    lines.push(
      `- [.github/CODEOWNERS](https://github.com/${repo}/blob/main/.github/CODEOWNERS) uses a repo-wide wildcard rule (${result.wildcardCodeowners.map(o => `@${o}`).join(", ")}), so CODEOWNERS contributed 0 to area differentiation.`
    );
  }

  const coBonus = top.codeownersMatch ? CODEOWNERS_BONUS : 0;
  lines.push(
    `- Score = ${PR_MULTIPLIER} * ${top.prWeight.toFixed(3)} PR weight + ${ISSUE_MULTIPLIER} * ${top.issueWeight.toFixed(3)} completed-issue weight + ${coBonus} CODEOWNERS match, calculated before rounding. Each event's weight decreases linearly from 1 to 0 over its ${result.prWindowDays}- or ${result.issueWindowDays}-day window. Bots and the reporter were excluded.`
  );

  return lines.join("\n");
}

function runGhJson(args) {
  const output = execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(output);
}

export function fetchGitHubActivity({
  repo = "microsoft/aspire-skills",
  now = new Date(),
  prWindowDays = DEFAULT_PR_WINDOW_DAYS,
  issueWindowDays = DEFAULT_ISSUE_WINDOW_DAYS,
}) {
  const nowMs = now.getTime();
  const prSince = new Date(nowMs - prWindowDays * MS_PER_DAY).toISOString().slice(0, 10);
  const issueSince = new Date(nowMs - issueWindowDays * MS_PER_DAY).toISOString().slice(0, 10);

  const mergedPrs = runGhJson([
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    "merged",
    "--search",
    `merged:>=${prSince}`,
    "--limit",
    "500",
    "--json",
    "number,title,url,author,mergedAt,headRefName,files",
  ]);

  const closedIssues = runGhJson([
    "issue",
    "list",
    "--repo",
    repo,
    "--state",
    "closed",
    "--search",
    `closed:>=${issueSince}`,
    "--limit",
    "500",
    "--json",
    "number,title,url,assignees,labels,closedAt,stateReason",
  ]);

  return { mergedPrs, closedIssues };
}

function parseCliArgs(argv) {
  const options = {
    repo: "microsoft/aspire-skills",
    area: null,
    reporter: null,
    format: "json",
    top: 3,
    codeowners: null,
    prWindowDays: DEFAULT_PR_WINDOW_DAYS,
    issueWindowDays: DEFAULT_ISSUE_WINDOW_DAYS,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo") options.repo = argv[++i];
    else if (arg === "--area") options.area = argv[++i];
    else if (arg === "--reporter") options.reporter = argv[++i];
    else if (arg === "--format") options.format = argv[++i];
    else if (arg === "--top") options.top = Number.parseInt(argv[++i], 10);
    else if (arg === "--codeowners") options.codeowners = argv[++i];
    else if (arg === "--pr-days") options.prWindowDays = Number.parseInt(argv[++i], 10);
    else if (arg === "--issue-days") options.issueWindowDays = Number.parseInt(argv[++i], 10);
    else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!["json", "markdown"].includes(options.format)) {
    throw new Error(`Unsupported --format "${options.format}". Use "json" or "markdown".`);
  }
  if (!Number.isInteger(options.top) || options.top < 1) {
    throw new Error(`Invalid --top value: ${options.top}`);
  }
  return options;
}

function main(argv) {
  const options = parseCliArgs(argv);
  if (options.help) {
    console.log(
      "Usage: node score-owners.mjs [--repo owner/repo] [--area area-*] [--reporter login] [--format json|markdown] [--top 3] [--codeowners path]"
    );
    return;
  }

  const defaultCodeowners = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "CODEOWNERS"
  );
  const codeownersPath = options.codeowners ?? defaultCodeowners;
  const codeownersRules = existsSync(codeownersPath)
    ? parseCodeowners(readFileSync(codeownersPath, "utf8"))
    : [];

  const now = new Date();
  const { mergedPrs, closedIssues } = fetchGitHubActivity({
    repo: options.repo,
    now,
    prWindowDays: options.prWindowDays,
    issueWindowDays: options.issueWindowDays,
  });

  const targetAreas = options.area ? [options.area] : AREAS;
  const excludeLogins = options.reporter ? [options.reporter] : [];
  const results = targetAreas.map(area =>
    scoreAreaOwners({
      area,
      mergedPrs,
      closedIssues,
      codeownersRules,
      excludeLogins,
      now,
      prWindowDays: options.prWindowDays,
      issueWindowDays: options.issueWindowDays,
      top: options.top,
    })
  );

  if (options.format === "markdown") {
    for (const result of results) {
      if (results.length > 1) console.log(`### ${result.area}\n`);
      console.log(formatOwnerEvidenceMarkdown(result, options.repo));
      if (results.length > 1) console.log("");
    }
    return;
  }

  const output = results.length === 1 ? results[0] : { repo: options.repo, generatedAt: now.toISOString(), areas: results };
  console.log(JSON.stringify(output, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
