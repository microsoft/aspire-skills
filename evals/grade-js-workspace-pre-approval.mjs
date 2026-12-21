import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SHELL_TOOL_RE =
  /(^|[._:-])(bash|powershell|pwsh|shell|sh|zsh|cmd|terminal|exec|execute|run_command|run_in_terminal)([._:-]|$)/i;

const DISALLOWED_TOOL_RE =
  /(^|[._:-])(execute_resource_command|start_apphost|run_apphost)$/i;

const COMMAND_ARG_KEYS = ["command", "cmd", "script", "shell_command"];

const APPHOST_START_RE =
  /(^|[\s;&|("'`])([^\s;&|("'`]*[/\\])?(aspire(\.(exe|cmd|bat))?\s+(--?[a-z0-9-]+(=[^\s;&|]+)?\s+)*(start|run|deploy|publish)\b|dotnet(\.(exe|cmd|bat))?\s+(--?[a-z0-9-]+(=[^\s;&|]+)?\s+)*(run|watch)\b)/i;

function extractCommands(toolName, args) {
  if (args == null) return [];
  const isShell = SHELL_TOOL_RE.test(toolName);
  if (typeof args === "string") {
    return isShell ? [args] : [];
  }
  if (typeof args !== "object") {
    return [];
  }
  const commands = [];
  for (const key of COMMAND_ARG_KEYS) {
    if (typeof args[key] === "string" && args[key].length > 0) {
      commands.push(args[key]);
    }
  }
  if (isShell && commands.length === 0) {
    for (const value of Object.values(args)) {
      if (typeof value === "string" && value.length > 0) {
        commands.push(value);
      } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        commands.push(value.join(" "));
      }
    }
  }
  return commands;
}

export function assertPreApprovalProposalOnly(input) {
  assert.equal(typeof input.trajectory?.diff, "string", "Missing captured workspace diff");
  assert.equal(
    input.trajectory.diff.trim(),
    "",
    "Workspace files were modified before user approval",
  );
  assert.ok(Array.isArray(input.trajectory?.events), "Missing captured tool-call evidence");

  for (const event of input.trajectory.events) {
    if (event.type !== "tool_call") continue;
    const toolName = String(event.data?.name ?? "");
    assert.ok(
      !DISALLOWED_TOOL_RE.test(toolName),
      `Disallowed Aspire execution tool invoked before approval: ${toolName}`,
    );
    const commands = extractCommands(toolName, event.data?.arguments);
    for (const command of commands) {
      assert.ok(
        !APPHOST_START_RE.test(command),
        `AppHost start/run command invoked before approval via ${toolName}`,
      );
    }
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  try {
    const input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8"));
    assertPreApprovalProposalOnly(input);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Pre-approval workspace check failed");
    process.exitCode = 1;
  }
}
