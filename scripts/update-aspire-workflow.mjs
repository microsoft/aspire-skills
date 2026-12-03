import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

const sourceRepository = { owner: "microsoft", repo: "aspire-skills" };
const targetRepository = { owner: "microsoft", repo: "aspire" };
const catalogPath = "src/Aspire.Cli/Agents/Hooks/telemetry-catalog.json";
const branch = "update-aspire-telemetry-catalog";

function referenceFiles(directory, prefix) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...referenceFiles(join(directory, entry.name), path));
    } else if (entry.isFile()) {
      files.push(path);
    } else {
      throw new Error(`References must be regular files or directories: ${path}`);
    }
  }
  return files;
}

export function generateTelemetryCatalog(directory) {
  const root = join(directory, "skills");
  if (!lstatSync(root).isDirectory()) throw new Error("Canonical skills must be a regular directory.");
  const skills = [];
  const references = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile()) continue;
    if (!entry.isDirectory()) throw new Error(`Skill must be a regular directory: ${entry.name}`);
    const path = join(root, entry.name);
    if (!lstatSync(join(path, "SKILL.md"), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Skill is missing a regular SKILL.md: ${entry.name}`);
    }
    skills.push(entry.name);
    const referenceDirectory = join(path, "references");
    const referenceEntry = lstatSync(referenceDirectory, { throwIfNoEntry: false });
    if (referenceEntry) {
      if (!referenceEntry.isDirectory()) throw new Error(`References must be a regular directory: ${entry.name}`);
      references.push(...referenceFiles(referenceDirectory, `${entry.name}/references`));
    }
  }
  if (!skills.length) throw new Error("The telemetry catalog must contain at least one skill.");
  return validateTelemetryCatalog({
    skills: [...new Set(skills)].sort(),
    references: [...new Set(references)].sort()
  });
}

function caseKey(value) {
  // Preserve code point boundaries and ASCII separation when uppercase mappings expand.
  return JSON.stringify(Array.from(value, character => [
    character.charCodeAt(0) < 0x80, character.length, character.toUpperCase()
  ]));
}

function validateValues(catalog, property) {
  const values = catalog[property];
  if (!Array.isArray(values) || !values.length) {
    throw new Error(`The telemetry catalog must declare a non-empty ${property} array.`);
  }
  const unique = new Set();
  values.forEach((value, index) => {
    if (typeof value !== "string" || !value) throw new Error(`Invalid ${property} entry: ${value}`);
    const key = caseKey(value);
    if (unique.has(key)) throw new Error(`Duplicate ${property} entry ignoring case: ${value}`);
    unique.add(key);
    if (index && values[index - 1] > value) throw new Error(`The ${property} array must be sorted ordinally.`);
  });
  return unique;
}

// Mirrors Aspire's AgentTelemetryCatalog.Parse plus the CLI telemetry consumer's length and character
// limits, so entries Aspire would reject or drop fail before publication.
export function validateTelemetryCatalog(catalog) {
  const keys = Object.keys(catalog ?? {});
  if (keys.length !== 2 || !keys.includes("skills") || !keys.includes("references")) {
    throw new Error("The telemetry catalog must contain only skills and references.");
  }
  const skills = validateValues(catalog, "skills");
  for (const skill of catalog.skills) {
    if (skill.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(skill)) {
      throw new Error(`Invalid skill identifier: ${skill}`);
    }
  }
  validateValues(catalog, "references");
  for (const reference of catalog.references) {
    const segments = reference.split("/");
    if (reference.length > 256 || segments.length < 3 || !skills.has(caseKey(segments[0])) || segments[1] !== "references" ||
      !/^[a-zA-Z0-9._/-]+$/.test(reference) || reference.includes("\\") || reference.includes("..") ||
      segments.slice(2).some(segment => ["", ".", ".."].includes(segment))) {
      throw new Error(`Invalid reference path: ${reference}`);
    }
  }
  return catalog;
}

async function mainCommit(github) {
  const { data } = await github.rest.git.getRef({ ...sourceRepository, ref: "heads/main" });
  return data.object.sha;
}

export async function resolveTelemetrySource({ github, context }) {
  const manual = context.eventName === "workflow_dispatch";
  const value = manual ? context.payload.inputs?.pr_number : String(context.payload.pull_request?.number);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0 || String(number) !== value) {
    throw new Error("pr_number must be a positive integer.");
  }
  const { data: pr } = await github.rest.pulls.get({ ...sourceRepository, pull_number: number });
  if (pr.base.ref !== "main" || pr.base.repo.full_name !== "microsoft/aspire-skills") {
    throw new Error("The source PR must target microsoft/aspire-skills main.");
  }
  if (!manual && (!pr.merged || pr.merge_commit_sha !== context.payload.pull_request.merge_commit_sha)) {
    throw new Error("Automatic synchronization requires the triggering merged PR.");
  }
  const dryRun = manual && [true, "true"].includes(context.payload.inputs?.dry_run);
  if (manual && context.ref !== "refs/heads/main") {
    throw new Error("Manual runs must use the workflow from main.");
  }
  if (!pr.merged && !dryRun) throw new Error("Unmerged PRs can only be previewed with dry_run.");
  // Merged PRs publish current main, so stale or out-of-order events cannot roll back newer inventory.
  const commit = pr.merged ? await mainCommit(github) : pr.head.sha;
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("Source must be an immutable commit SHA.");
  if (pr.merged) {
    const { data: comparison } = await github.rest.repos.compareCommits({
      ...sourceRepository, base: pr.merge_commit_sha, head: commit
    });
    if (!["ahead", "identical"].includes(comparison.status)) {
      throw new Error("The source PR merge commit is not contained in main.");
    }
  }
  return {
    number, commit, snapshot: pr.merged ? "main" : "head",
    url: `https://github.com/microsoft/aspire-skills/pull/${number}`,
    dryRun
  };
}

const htmlEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => htmlEntities[character]);

// Job summaries render HTML, and catalog content comes from source-controlled file names.
export function telemetrySummary({ status, url, content }) {
  const link = url ? `<p><a href="${escapeHtml(url)}">Aspire pull request</a></p>\n` : "";
  const guidance = status === "superseded" ? `<p>${supersededGuidance}</p>\n` : "";
  return `<h2>Telemetry catalog: ${escapeHtml(status)}</h2>\n${link}${guidance}<pre lang="json"><code>${escapeHtml(content)}</code></pre>`;
}

const supersededGuidance = "microsoft/aspire-skills main moved again during synchronization, " +
  "so the Aspire catalog may not reflect current main. If no later run publishes the catalog, " +
  "dispatch this workflow from main with the pr_number of a PR merged into main whose merge commit main still contains.";

async function reportToSourcePr(github, source, result) {
  const marker = "<!-- aspire-skills-telemetry-sync -->";
  let message;
  if (["created", "updated"].includes(result.status)) {
    if (!result.url) throw new Error("The telemetry proposal is missing its URL.");
    const action = result.status === "created" ? "Opened a" : "Updated the";
    message = `${action} draft [PR in microsoft/aspire](${result.url}) to update the telemetry catalog.`;
  } else if (["unchanged", "closed", "cleaned"].includes(result.status)) {
    message = "No Aspire telemetry update needed. The catalog already matches aspire-skills main.";
  } else {
    throw new Error(`Cannot report an unknown telemetry outcome: ${result.status}`);
  }
  const body = `${marker}\n\n${message}`;
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...sourceRepository, issue_number: source.number, per_page: 100
  });
  const existing = comments.find(comment =>
    comment.user?.login === "github-actions[bot]" && comment.body?.startsWith(marker)
  );
  if (existing) {
    if (existing.body !== body) {
      await github.rest.issues.updateComment({ ...sourceRepository, comment_id: existing.id, body });
    }
  } else {
    await github.rest.issues.createComment({ ...sourceRepository, issue_number: source.number, body });
  }
}

// Superseded results are retried once against newer main; a final superseded attempt fails the run.
// `created` carries a proposal opened by the superseded attempt so the retry reports it as opened.
export async function runTelemetrySync({ github, sourceGithub, core, directory, source, final, created = false }) {
  const result = await syncTelemetryCatalog({ github, sourceGithub, directory, source, created });
  core.setOutput("status", result.status);
  core.info(`Telemetry catalog: ${result.status}`);
  if (result.status === "superseded" && !final) {
    core.setOutput("created", String(Boolean(result.created)));
    return result;
  }
  await core.summary.addRaw(telemetrySummary(result), true).write();
  if (result.status === "superseded") throw new Error(supersededGuidance);
  if (!source.dryRun) await reportToSourcePr(sourceGithub, source, result);
  return result;
}

async function deleteBranch(github) {
  try {
    await github.rest.git.deleteRef({ ...targetRepository, ref: `heads/${branch}` });
  } catch (error) {
    // A branch deleted concurrently can surface as 404 or 422.
    if (![404, 422].includes(error.status) || await branchExists(github)) throw error;
  }
}

async function branchExists(github) {
  try {
    await github.rest.git.getRef({ ...targetRepository, ref: `heads/${branch}` });
    return true;
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

// Aspire main can move while a run reads, compares, and publishes; each attempt restarts from its new head.
const maxTargetAttempts = 3;

async function targetMain(github) {
  const { data } = await github.rest.git.getRef({ ...targetRepository, ref: "heads/main" });
  return data.object.sha;
}

async function readTargetCatalog(github, base) {
  const { data: current } = await github.rest.repos.getContent({
    ...targetRepository, path: catalogPath, ref: base
  });
  if (current.type !== "file" || current.encoding !== "base64") {
    throw new Error("The Aspire telemetry catalog must be a base64-encoded regular file.");
  }
  return Buffer.from(current.content, "base64").toString("utf8");
}

async function openProposals(github) {
  const { data } = await github.rest.pulls.list({
    ...targetRepository, state: "open", base: "main", head: `microsoft:${branch}`
  });
  return data;
}

async function ensureProposalDraft(github, proposal) {
  if (proposal.draft !== false) return;
  if (!proposal.node_id) throw new Error("A ready telemetry proposal is missing its GraphQL node ID.");
  const result = await github.graphql(
    `mutation($pullRequestId: ID!) {
      convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {
        pullRequest { isDraft }
      }
    }`,
    { pullRequestId: proposal.node_id }
  );
  if (!result.convertPullRequestToDraft?.pullRequest?.isDraft) {
    throw new Error("Unable to return the telemetry proposal to draft before updating it.");
  }
  proposal.draft = true;
}

async function ensureProposalLabels(github, proposal) {
  await github.rest.issues.addLabels({
    ...targetRepository, issue_number: proposal.number,
    labels: ["area-cli", "area-engineering-systems"]
  });
}

// A proposal can be closed or deleted between listing and updating it; each attempt replaces it.
const maxProposalAttempts = 3;

async function upsertProposal(github, proposals, fields, base) {
  let candidate = proposals[0];
  for (let attempt = 0; attempt < maxProposalAttempts; attempt++) {
    if (candidate) {
      let proposal;
      try {
        ({ data: proposal } = await github.rest.pulls.update({
          ...targetRepository, pull_number: candidate.number, ...fields
        }));
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      if (proposal?.state === "open") {
        await ensureProposalLabels(github, proposal);
        return { status: "updated", proposal };
      }
      if (proposal && proposal.state !== "closed") throw new Error("Updated telemetry proposal has an unknown state.");
      candidate = undefined;
    }

    let proposal;
    try {
      ({ data: proposal } = await github.rest.pulls.create({
        ...targetRepository, head: branch, base: "main", ...fields,
        draft: true, maintainer_can_modify: false
      }));
    } catch (error) {
      if (error.status !== 422) throw error;
      // Reuse a PR opened by another writer before checking whether main moved.
      [candidate] = await openProposals(github);
      if (!candidate) {
        // GitHub can reject creation if main caught up with the branch during publication.
        if (await targetMain(github) !== base) return undefined;
        throw error;
      }
      continue;
    }
    if (proposal.state === "closed") continue;
    if (proposal.state !== "open") throw new Error("Created telemetry proposal has an unknown state.");
    await ensureProposalLabels(github, proposal);
    return { status: "created", proposal };
  }
  throw new Error(`Unable to keep a telemetry proposal open after ${maxProposalAttempts} attempts.`);
}

// Returns undefined when Aspire main moved and the caller should restart.
async function publishAgainstBase({ github, content, source, base, unchanged }) {
  const proposals = await openProposals(github);
  if (unchanged) {
    // Aspire main already matches, so any open proposal carries obsolete changes.
    if (proposals.length) {
      if (await targetMain(github) !== base) return undefined;
      for (const proposal of proposals) {
        await github.rest.issues.createComment({
          ...targetRepository, issue_number: proposal.number,
          body: `Closing because Aspire main already matches the telemetry catalog generated from microsoft/aspire-skills@${source.commit}.`
        });
        await github.rest.pulls.update({ ...targetRepository, pull_number: proposal.number, state: "closed" });
      }
      await deleteBranch(github);
      return { status: "closed", content, url: proposals[0].html_url };
    }
    // An orphan branch can remain after a failed deletion or a manually closed proposal.
    if (await branchExists(github)) {
      if (await targetMain(github) !== base) return undefined;
      await deleteBranch(github);
      return { status: "cleaned", content };
    }
    return { status: "unchanged", content };
  }
  let head;
  try {
    const { data } = await github.rest.git.getRef({ ...targetRepository, ref: `heads/${branch}` });
    head = data.object.sha;
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  const { data: parent } = await github.rest.git.getCommit({ ...targetRepository, commit_sha: base });
  const { data: tree } = await github.rest.git.createTree({
    ...targetRepository, base_tree: parent.tree.sha,
    tree: [{ path: catalogPath, mode: "100644", type: "blob", content }]
  });
  const previous = head
    ? (await github.rest.git.getCommit({ ...targetRepository, commit_sha: head })).data
    : undefined;
  if (await targetMain(github) !== base) return undefined;
  for (const proposal of proposals) await ensureProposalDraft(github, proposal);

  if (!previous || previous.tree.sha !== tree.sha || previous.parents.length !== 1 || previous.parents[0].sha !== base) {
    const { data: commit } = await github.rest.git.createCommit({
      ...targetRepository,
      message: `Sync telemetry catalog with microsoft/aspire-skills#${source.number}`,
      tree: tree.sha, parents: [base]
    });
    if (head) {
      try {
        await github.rest.git.updateRef({ ...targetRepository, ref: `heads/${branch}`, sha: commit.sha, force: true });
      } catch (error) {
        if (![404, 422].includes(error.status) || await branchExists(github)) throw error;
        await github.rest.git.createRef({ ...targetRepository, ref: `refs/heads/${branch}`, sha: commit.sha });
      }
    } else {
      await github.rest.git.createRef({ ...targetRepository, ref: `refs/heads/${branch}`, sha: commit.sha });
    }
  }

  const title = "[telemetry] Sync aspire-skills catalog";
  const body = [
    `Sync the telemetry catalog with [microsoft/aspire-skills#${source.number}](${source.url}).`,
    "",
    "Generated from canonical `skills/` directories and their `references/` files.",
    "",
    "<!-- aspire-skills-telemetry-catalog -->"
  ].join("\n");
  const result = await upsertProposal(github, proposals, { title, body }, base);
  if (!result) return undefined;
  const { status, proposal } = result;
  return { status, content, url: proposal.html_url };
}

export async function syncTelemetryCatalog({ github, sourceGithub, directory, source, created = false }) {
  const content = `${JSON.stringify(generateTelemetryCatalog(directory), null, 2)}\n`;
  if (!source.dryRun && source.snapshot !== "main") throw new Error("Only current main snapshots can be published.");
  if (source.dryRun) {
    const unchanged = await readTargetCatalog(github, await targetMain(github)) === content;
    return { status: unchanged ? "unchanged" : "preview", content };
  }
  for (let attempt = 0; attempt < maxTargetAttempts; attempt++) {
    const base = await targetMain(github);
    const unchanged = await readTargetCatalog(github, base) === content;
    if (await mainCommit(sourceGithub) !== source.commit) return { status: "superseded", content, created };
    const result = await publishAgainstBase({ github, content, source, base, unchanged });
    if (!result) continue;
    created ||= result.status === "created";
    // A proposal built on, or closed against, an outdated Aspire main is reconciled from the new head.
    if (await targetMain(github) !== base) continue;
    if (created && result.status === "updated") result.status = "created";
    // Source main moved during publication, so the retry republishes the newer inventory.
    if (await mainCommit(sourceGithub) !== source.commit) {
      return { ...result, status: "superseded", created };
    }
    return result;
  }
  if (await mainCommit(sourceGithub) !== source.commit) return { status: "superseded", content, created };
  throw new Error(`Aspire main moved during ${maxTargetAttempts} synchronization attempts; rerun the workflow.`);
}
