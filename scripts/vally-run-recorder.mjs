// Vally reporter plugin that records what `vally eval` planned, the codes of
// its plan diagnostics, and how many errors it logged, so
// scripts/check-eval-results.mjs can reconcile results with the exact filtered
// plan and decide whether a non-zero exit is explained by the trial results.
// Load it with:
//
//   ASPIRE_EVAL_RUN_RECORD=<file> vally eval --reporter-plugin <path to this file> ...
//
// Vally summarizes only trials it observed, and it exits 1 both for errored
// trials and for independent failures such as a rejected trial admission. Its
// `onRunStart` plan is computed before any trial is admitted, and in Vally
// 0.16.0 each failure that sets a non-zero exit after the run starts is logged
// through console.error from a Vally module, including failures logged after
// `onRunComplete` (JSONL flush, executor shutdown). The record therefore stays
// in memory and is written once, synchronously, when Node emits `beforeExit`,
// which happens only when the event loop drains naturally. Vally's hard-exit
// backstops and signal handlers call process.exit(), which skips `beforeExit`,
// so a forced exit leaves the incomplete sentinel written at load. The record
// holds names, counts and diagnostic codes only, never logged or diagnostic text.
import { writeFileSync } from "node:fs";

const RECORD_ENV = "ASPIRE_EVAL_RUN_RECORD";
const vallyModulePattern = /[\\/]node_modules[\\/]@microsoft[\\/]vally(?:-[^\\/]+)?[\\/]/;
const codePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const severities = new Set(["error", "warning", "info"]);

// Classifies the stack frame that called console.error. Only a frame proven to
// come from a non-Vally module is external; anything undeterminable counts as
// Vally so an unattributed failure is never ignored.
export function errorOrigin(frame) {
  if (typeof frame !== "string" || !/\bat\b|@/.test(frame)) return "unknown";
  if (vallyModulePattern.test(frame)) return "vally";
  return /\.(?:[cm]?js|ts)(?::\d+){0,2}\)?\s*$/.test(frame.trim()) ? "external" : "unknown";
}

function callerFrame(skip) {
  const holder = {};
  const previousLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = 2;
  try {
    Error.captureStackTrace(holder, skip);
  } finally {
    Error.stackTraceLimit = previousLimit;
  }
  return String(holder.stack ?? "").split("\n").slice(1).find(line => line.trim()) ?? "";
}

const code = value => (typeof value === "string" && codePattern.test(value) ? value : "other");
const names = value => (Array.isArray(value) ? value.map(String) : null);

export function createRunRecorder({ file, write = (path, text) => writeFileSync(path, text) }) {
  if (typeof file !== "string" || file === "") throw new Error(`${RECORD_ENV} must name the run record file`);
  const record = { version: 2, drain: null, producer: null, plan: null, diagnostics: [], vallyErrors: 0, completed: false };
  const serialize = value => `${JSON.stringify(value, null, 2)}\n`;
  const sentinel = serialize(record);
  let started = false;
  let revision = 0;
  let savedRevision;
  // Overwrites any earlier record at this path; a write failure propagates.
  write(file, sentinel);

  return {
    record,
    recordError(origin) {
      // Errors before the run starts abort Vally before a plan is recorded, so
      // the missing plan already fails the check; pre-run warnings are ignored.
      if (!started || origin === "external") return;
      record.vallyErrors++;
      revision++;
    },
    // Persists the final snapshot once, on Node's natural-drain `beforeExit`.
    persist(exitCode) {
      if (savedRevision !== undefined) return;
      record.drain = { event: "beforeExit", exitCode: Number.isInteger(exitCode) ? exitCode : null };
      write(file, serialize(record));
      savedRevision = revision;
    },
    // On `exit`, restores the sentinel if anything was recorded after the
    // snapshot, so the file never claims a clean drain the process did not have.
    invalidateIfChanged() {
      if (savedRevision === undefined || savedRevision === revision) return;
      write(file, sentinel);
    },
    reporter: {
      name: "aspire-run-recorder",
      onRunStart(ctx) {
        started = true;
        revision++;
        record.producer = { name: code(ctx?.source?.name), version: code(ctx?.source?.version) };
        record.plan = {
          totalItems: ctx?.totalItems ?? null,
          evals: (Array.isArray(ctx?.evals) ? ctx.evals : []).map(entry => ({
            evalName: entry?.evalName ?? null,
            evalFilePath: entry?.evalFilePath ?? null,
            variant: entry?.variant ?? null,
            model: entry?.model ?? null,
            runs: entry?.runs ?? null,
            plannedStimulusNames: names(entry?.plannedStimulusNames),
            skippedStimulusNames: names(entry?.skippedStimulusNames),
            failed: entry?.failure !== undefined
          }))
        };
      },
      onDiagnostics(diagnostics) {
        revision++;
        for (const diagnostic of Array.isArray(diagnostics) ? diagnostics : []) {
          const severity = diagnostic?.severity;
          record.diagnostics.push({ severity: severities.has(severity) ? severity : "other", code: code(diagnostic?.code) });
        }
      },
      onTrialResult() {},
      onRunComplete(_summary, _artifacts, status) {
        revision++;
        record.completed = (status ?? "completed") === "completed";
      }
    }
  };
}

export function registerReporters(registry) {
  const recorder = createRunRecorder({ file: process.env[RECORD_ENV] });
  const originalError = console.error;
  console.error = function recordedConsoleError(...args) {
    recorder.recordError(errorOrigin(callerFrame(recordedConsoleError)));
    return originalError.apply(this, args);
  };
  process.once("beforeExit", () => recorder.persist(process.exitCode ?? 0));
  process.on("exit", code => {
    try {
      recorder.invalidateIfChanged();
    } catch (error) {
      // The stale snapshot cannot be retracted, so make the exit code disagree
      // with the one it recorded; the check then fails.
      originalError(`Could not invalidate the Vally run record: ${error?.code ?? "write failed"}`);
      process.exitCode = code === 70 ? 71 : 70;
    }
  });
  registry.register(recorder.reporter);
}