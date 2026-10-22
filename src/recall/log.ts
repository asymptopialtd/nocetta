import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The recall log: local, per-machine telemetry — the byproduct both value
 * rungs (surfaced, and surfaced-and-cited) and the future prune report read.
 * It is a sibling of the committed memory store under the same `.nocetta/`
 * root (the layout MEMORY_DIR pins), but it is never itself committed:
 * appendRecall maintains a `.nocetta/.gitignore` that excludes it, so the
 * ignore rule travels with the repo while each machine keeps its own log.
 * Committing per-recall churn would fight the pristine store and make the
 * ledger a merge battleground; a personal usage record is honestly per-machine.
 */
const NOCETTA_DIRNAME = ".nocetta";
const LOG_BASENAME = "recall-log.jsonl";
/** Opt-in raw hook-input capture (NOCETTA_HOOK_DEBUG=1) — local, never committed. */
const HOOK_DEBUG_BASENAME = "hook-debug.jsonl";
/** Every file nocetta writes under `.nocetta/` that must stay per-machine. */
const LOCAL_ONLY = [LOG_BASENAME, HOOK_DEBUG_BASENAME];

export type RecallEventKind = "recall" | "ack" | "inject" | "compaction" | "touch" | "brief" | "claim";

export interface RecallEvent {
  /** ISO-8601 capture time. */
  t: string;
  kind: RecallEventKind;
  /** Node ids surfaced (recall), flagged as used by the next search (ack),
   * or pushed as context by the UserPromptSubmit hook (inject — always a
   * single id, the array shape is kept for symmetry with the other kinds).
   * Empty on `compaction`: that kind is a session marker, not an id event. */
  ids: string[];
  /** `inject`/`compaction` only: the Claude Code session this fired in — the
   * key the push-recall hook's per-session dedup (cooldown + rising bar) folds
   * the log over, and the scope a `compaction` marker resets. Absent on
   * `recall`/`ack`, and on any line written before this field existed —
   * readRecallLog must keep parsing those. */
  session?: string;
  /** `inject` only: the score the pick cleared the floor with — the rising
   * bar compares a later candidate's score against this. */
  score?: number;
  /** `inject` only: whether the pick came from an anchor match (a file the
   * prompt named) rather than a keyword hit. Dedup treats the two sources
   * differently — an anchor overrides a prior keyword suppression, so which
   * source injected a memory has to survive in the log. */
  source?: "anchor" | "keyword" | "concept";
  /** `inject`/`compaction`/`touch`: the subagent (Claude Code `agent_id`) this
   * fired in; absent means the main session. Together with `session` it keys
   * per-context dedup — a rule injected into the main session must not
   * suppress it for a subagent, which has a fresh context that never saw it.
   * Absent on every line written before subagent hooks existed, which is
   * exactly "main". */
  agent?: string;
  /** `touch`: repo-relative files an edit tool just changed — the evidence
   * memory_remember reads to suggest which concept a new memory belongs to,
   * and the Stop hooks read to credit use. `brief`: the repo files an Agent
   * call's prompt names. `ids` is empty on both (they name files, not
   * memories). */
  paths?: string[];
  /** `brief`/`claim` only: the Agent call's `tool_use_id`. A `brief` is
   * recorded by the PreToolUse hook before the subagent exists; the
   * SubagentStart hook writes a `claim` with the same id once a subagent
   * takes it, so no sibling takes the same brief twice. */
  brief?: string;
  /** `brief` only: the subagent type the Agent call asked for — what the
   * SubagentStart hook matches its `agent_type` against. */
  agentType?: string;
}

function nocettaDir(repoRoot: string): string {
  return join(repoRoot, NOCETTA_DIRNAME);
}

export function recallLogPath(repoRoot: string): string {
  return join(nocettaDir(repoRoot), LOG_BASENAME);
}

/**
 * Ensure `.nocetta/.gitignore` excludes the log — created or extended in
 * place, idempotently. nocetta owns `.nocetta/`, so this never touches the
 * user's root `.gitignore` (no surprise diff, no manual tax); the rule is
 * committed, so every clone ignores its own local log with zero setup.
 */
function ensureIgnored(dir: string): void {
  const gitignore = join(dir, ".gitignore");
  const current = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  const present = new Set(current.split("\n").map((line) => line.trim()));
  const missing = LOCAL_ONLY.filter((name) => !present.has(name));
  if (missing.length === 0) return;
  const prefix = current.length > 0 && !current.endsWith("\n") ? `${current}\n` : current;
  writeFileSync(gitignore, `${prefix}${missing.join("\n")}\n`);
}

/**
 * Append one event. Best-effort by contract: recall telemetry must never break
 * or slow the recall path, so every failure (read-only fs, a mkdir race) is
 * swallowed. An empty-id event is dropped — a search that surfaced nothing is
 * not a data point the ledger needs — except a `compaction` marker, which
 * carries no ids by design and is exactly the data point dedup-reset needs.
 */
export function appendRecall(repoRoot: string, event: RecallEvent): void {
  const idless =
    event.kind === "compaction" ||
    ((event.kind === "touch" || event.kind === "brief") && (event.paths?.length ?? 0) > 0) ||
    (event.kind === "claim" && event.brief !== undefined);
  if (event.ids.length === 0 && !idless) return;
  try {
    const dir = nocettaDir(repoRoot);
    mkdirSync(dir, { recursive: true });
    ensureIgnored(dir);
    appendFileSync(recallLogPath(repoRoot), `${JSON.stringify(event)}\n`);
  } catch {
    // telemetry is advisory; a write failure is never the agent's problem.
  }
}

export function hookDebugPath(repoRoot: string): string {
  return join(nocettaDir(repoRoot), HOOK_DEBUG_BASENAME);
}

/**
 * Opt-in capture of a hook's raw stdin (NOCETTA_HOOK_DEBUG=1), one JSON line
 * per invocation: `{t, hook, input}`, where `input` is the parsed payload (or
 * the raw text when it does not parse). It exists because the exact stdin
 * schema of some hook events is not verified — a few days of captures settle
 * it. Best-effort like the log, and covered by the same nocetta-owned
 * `.nocetta/.gitignore` so a capture can never be committed.
 */
export function appendHookDebug(repoRoot: string, hook: string, rawInput: string): void {
  try {
    let input: unknown = rawInput;
    try {
      input = JSON.parse(rawInput);
    } catch {
      // keep the raw text: a malformed payload is itself the finding
    }
    const dir = nocettaDir(repoRoot);
    mkdirSync(dir, { recursive: true });
    ensureIgnored(dir);
    appendFileSync(hookDebugPath(repoRoot), `${JSON.stringify({ t: new Date().toISOString(), hook, input })}\n`);
  } catch {
    // debug capture is advisory; never the agent's problem.
  }
}

/**
 * Read the whole log, skipping any unparseable line (a half-written tail, a
 * hand-edit) rather than throwing — the ledger is a report, not a gate.
 */
export function readRecallLog(repoRoot: string): RecallEvent[] {
  let raw: string;
  try {
    raw = readFileSync(recallLogPath(repoRoot), "utf8");
  } catch {
    return [];
  }
  const events: RecallEvent[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line) as RecallEvent;
      const known =
        parsed.kind === "recall" ||
        parsed.kind === "ack" ||
        parsed.kind === "inject" ||
        parsed.kind === "compaction" ||
        parsed.kind === "touch" ||
        parsed.kind === "brief" ||
        parsed.kind === "claim";
      if (known && Array.isArray(parsed.ids)) events.push(parsed);
    } catch {
      // one corrupt line never sinks the rest of the log.
    }
  }
  return events;
}
