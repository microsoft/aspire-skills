import assert from "node:assert/strict";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const skill = new URL("../skills/aspire-monitoring/SKILL.md", import.meta.url);
const text = readFileSync(skill, "utf8").replace(/\r\n/g, "\n");
const standalone = text.slice(text.indexOf("## Standalone Dashboard"));
const block = (lang, marker) => {
  const found = [...standalone.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)```", "g"))]
    .map(match => match[1]).find(body => body.includes(marker));
  assert.ok(found, `Missing ${lang} block containing ${marker}`);
  return found;
};
const token = "SECRET123";
const loginUrl = `http://localhost:18888/login?t=${token}`;
const urlLine = `Dashboard:  ${loginUrl}`;

const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const bash = process.platform === "win32" && existsSync(gitBash) ? gitBash : "bash";
const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

function runBash(emitUrl) {
  const snippet = block("bash", "exec 3<");
  assert.match(snippet, /wait_seconds=60\n/);
  const stub = `aspire() {
    if [[ $# == 2 && $1 == dashboard && $2 == run ]]; then
      echo $BASHPID > "$pidfile"; echo "Starting dashboard"
      ${emitUrl ? `echo '${urlLine}'` : ""}
      for _ in {1..20}; do sleep 1; done
    elif [[ $# == 4 && $1 == otel && $2 == logs && $3 == --dashboard-url && $4 == '${loginUrl}' ]]; then
      echo 'destination: received login URL'
    else
      echo 'destination: unexpected arguments'; return 1
    fi
  }`;
  const script = [
    `pidfile=$(mktemp)`, stub, snippet.replace("wait_seconds=60", "wait_seconds=2"),
    `pid=$(cat "$pidfile"); kill -0 "$pid" 2>/dev/null && echo still-running; kill "$pid"; rm -f "$pidfile"`
  ].join("\n");
  // Write output to a file so a hung snippet's background readers cannot keep spawnSync waiting on pipes.
  const dir = mkdtempSync(join(tmpdir(), "dashboard-url-"));
  const out = join(dir, "out.txt");
  const fd = openSync(out, "w");
  try {
    const result = spawnSync(bash, ["-s"], {
      input: script, stdio: ["pipe", fd, fd], timeout: 15_000, env: { ...process.env, BASH_ENV: "" }
    });
    return { error: result.error, stdout: readFileSync(out, "utf8") };
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

function runPwsh(emitUrl, waitSeconds) {
  const snippet = block("powershell", "Register-ObjectEvent");
  const start = "[Diagnostics.ProcessStartInfo]::new('aspire', 'dashboard run')";
  assert.ok(snippet.includes(start) && snippet.includes("$waitSeconds = 60\n"));
  const dir = mkdtempSync(join(tmpdir(), "dashboard-url-"));
  try {
    const stub = join(dir, "aspire.ps1");
    writeFileSync(stub, `'Starting dashboard'\n${emitUrl ? `'${urlLine}'\n` : ""}Start-Sleep 30\n`);
    const destinationStub = `function aspire {
  if ($args.Count -eq 4 -and $args[0] -ceq 'otel' -and $args[1] -ceq 'logs' -and
      $args[2] -ceq '--dashboard-url' -and $args[3] -ceq '${loginUrl}') {
    'destination: received login URL'
  } else {
    throw 'destination: unexpected arguments'
  }
}\n`;
    const script = destinationStub + snippet
      .replace(start, `[Diagnostics.ProcessStartInfo]::new('pwsh', '-NoProfile -File "${stub}"')`)
      .replace("$waitSeconds = 60", `$waitSeconds = ${waitSeconds}`)
      + `\n"still-running=$(-not $dashboard.HasExited)"; $dashboard.Kill($true)\n`;
    const file = join(dir, "snippet.ps1");
    writeFileSync(file, script);
    return spawnSync("pwsh", ["-NoProfile", "-File", file], { encoding: "utf8", timeout: 60_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("bash standalone dashboard snippet stops waiting when no login URL appears", () => {
  const started = Date.now();
  const result = runBash(false);
  assert.equal(result.error, undefined, "snippet must not block until the test timeout");
  assert.ok(Date.now() - started < 15_000);
  assert.match(result.stdout, /Dashboard URL unavailable; the dashboard process was not stopped/);
  assert.match(result.stdout, /still-running/);
  assert.doesNotMatch(result.stdout, /localhost:18888|destination:/);
});

test("bash standalone dashboard snippet passes the URL to the destination without printing the token", () => {
  const result = runBash(true);
  assert.equal(result.error, undefined);
  assert.match(result.stdout, /Dashboard: http:\/\/localhost:18888\/login \(login token withheld\)/);
  assert.match(result.stdout, /destination: received login URL/);
  assert.match(result.stdout, /still-running/);
  assert.ok(!result.stdout.includes(token));
});

test("PowerShell standalone dashboard snippet stops waiting when no login URL appears", { skip: !hasPwsh && "pwsh not found" }, () => {
  const result = runPwsh(false, 2);
  assert.equal(result.error, undefined, "snippet must not block until the test timeout");
  assert.match(result.stdout, /Dashboard URL unavailable; the dashboard process was not stopped/);
  assert.match(result.stdout, /still-running=True/);
  assert.doesNotMatch(result.stdout + result.stderr, /destination:/);
});

test("PowerShell standalone dashboard snippet passes the URL to the destination without printing the token", { skip: !hasPwsh && "pwsh not found" }, () => {
  const result = runPwsh(true, 20);
  assert.equal(result.error, undefined);
  assert.match(result.stdout, /Dashboard: http:\/\/localhost:18888\/login \(login token withheld\)/);
  assert.match(result.stdout, /destination: received login URL/);
  assert.match(result.stdout, /still-running=True/);
  assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token));
});
