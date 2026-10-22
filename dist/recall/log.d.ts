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
export declare function recallLogPath(repoRoot: string): string;
/**
 * Append one event. Best-effort by contract: recall telemetry must never break
 * or slow the recall path, so every failure (read-only fs, a mkdir race) is
 * swallowed. An empty-id event is dropped — a search that surfaced nothing is
 * not a data point the ledger needs — except a `compaction` marker, which
 * carries no ids by design and is exactly the data point dedup-reset needs.
 */
export declare function appendRecall(repoRoot: string, event: RecallEvent): void;
export declare function hookDebugPath(repoRoot: string): string;
/**
 * Opt-in capture of a hook's raw stdin (NOCETTA_HOOK_DEBUG=1), one JSON line
 * per invocation: `{t, hook, input}`, where `input` is the parsed payload (or
 * the raw text when it does not parse). It exists because the exact stdin
 * schema of some hook events is not verified — a few days of captures settle
 * it. Best-effort like the log, and covered by the same nocetta-owned
 * `.nocetta/.gitignore` so a capture can never be committed.
 */
export declare function appendHookDebug(repoRoot: string, hook: string, rawInput: string): void;
/**
 * Read the whole log, skipping any unparseable line (a half-written tail, a
 * hand-edit) rather than throwing — the ledger is a report, not a gate.
 */
export declare function readRecallLog(repoRoot: string): RecallEvent[];
