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
function nocettaDir(repoRoot) {
    return join(repoRoot, NOCETTA_DIRNAME);
}
export function recallLogPath(repoRoot) {
    return join(nocettaDir(repoRoot), LOG_BASENAME);
}
/**
 * Ensure `.nocetta/.gitignore` excludes the log — created or extended in
 * place, idempotently. nocetta owns `.nocetta/`, so this never touches the
 * user's root `.gitignore` (no surprise diff, no manual tax); the rule is
 * committed, so every clone ignores its own local log with zero setup.
 */
function ensureIgnored(dir) {
    const gitignore = join(dir, ".gitignore");
    const current = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
    const present = new Set(current.split("\n").map((line) => line.trim()));
    const missing = LOCAL_ONLY.filter((name) => !present.has(name));
    if (missing.length === 0)
        return;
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
export function appendRecall(repoRoot, event) {
    const idless = event.kind === "compaction" ||
        ((event.kind === "touch" || event.kind === "brief") && (event.paths?.length ?? 0) > 0) ||
        (event.kind === "claim" && event.brief !== undefined);
    if (event.ids.length === 0 && !idless)
        return;
    try {
        const dir = nocettaDir(repoRoot);
        mkdirSync(dir, { recursive: true });
        ensureIgnored(dir);
        appendFileSync(recallLogPath(repoRoot), `${JSON.stringify(event)}\n`);
    }
    catch {
        // telemetry is advisory; a write failure is never the agent's problem.
    }
}
export function hookDebugPath(repoRoot) {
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
export function appendHookDebug(repoRoot, hook, rawInput) {
    try {
        let input = rawInput;
        try {
            input = JSON.parse(rawInput);
        }
        catch {
            // keep the raw text: a malformed payload is itself the finding
        }
        const dir = nocettaDir(repoRoot);
        mkdirSync(dir, { recursive: true });
        ensureIgnored(dir);
        appendFileSync(hookDebugPath(repoRoot), `${JSON.stringify({ t: new Date().toISOString(), hook, input })}\n`);
    }
    catch {
        // debug capture is advisory; never the agent's problem.
    }
}
/**
 * Read the whole log, skipping any unparseable line (a half-written tail, a
 * hand-edit) rather than throwing — the ledger is a report, not a gate.
 */
export function readRecallLog(repoRoot) {
    let raw;
    try {
        raw = readFileSync(recallLogPath(repoRoot), "utf8");
    }
    catch {
        return [];
    }
    const events = [];
    for (const line of raw.split("\n")) {
        if (line.trim().length === 0)
            continue;
        try {
            const parsed = JSON.parse(line);
            const known = parsed.kind === "recall" ||
                parsed.kind === "ack" ||
                parsed.kind === "inject" ||
                parsed.kind === "compaction" ||
                parsed.kind === "touch" ||
                parsed.kind === "brief" ||
                parsed.kind === "claim";
            if (known && Array.isArray(parsed.ids))
                events.push(parsed);
        }
        catch {
            // one corrupt line never sinks the rest of the log.
        }
    }
    return events;
}
