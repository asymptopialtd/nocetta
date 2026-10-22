import type { SymbolLocator } from "../anchor/locator.js";
/** The slice of the Claude Code PostToolUse stdin payload this uses. Inside a
 * subagent the payload also carries `agent_id`/`agent_type`; their absence is
 * the main session. */
export interface PostToolUseHookInput {
    session_id?: string;
    agent_id?: string;
    agent_type?: string;
    cwd?: string;
    tool_name?: string;
    tool_input?: Record<string, unknown>;
}
export type ToolEventHookOutput = {
    hookSpecificOutput: {
        hookEventName: "PostToolUse" | "SubagentStart";
        additionalContext: string;
    };
};
export interface PostToolUseHookResult {
    /** The JSON to print, or null — silence is the resting state. */
    output: ToolEventHookOutput | null;
}
/**
 * Names of the symbols whose span encloses any occurrence of `needles` in the
 * post-edit `source` — class AND method when the edit is inside a method.
 * Best-effort by design: an unparseable file, an extension with no code
 * extractor, or a needle that cannot be found yields no names, and "no names"
 * means symbol recognizers stay silent for that edit (when in doubt, silence).
 */
export declare function enclosingSymbolNames(path: string, source: string, needles: readonly string[], locator?: SymbolLocator): string[];
/**
 * PostToolUse: after an edit tool or a Bash command, push at most two current
 * memories — concept-linked ones whose triggers admit this moment (`edit` for
 * a file tool, `run` for Bash) plus those anchored to the edited file — as
 * dismissible background. Also records a `touch` event (session, agent, file)
 * for edits: the evidence memory_remember later reads to suggest which concept
 * a new memory belongs to.
 *
 * Signals: the edited file (+ best-effort enclosing symbols of the edit,
 * Edit/MultiEdit only — a Write names no region, so symbol recognizers see
 * every symbol of the new file) or the Bash command. Anything unreadable,
 * outside the repo, or without a session is a silent no-op.
 */
export declare function runPostToolUseHook(repoRoot: string, input: PostToolUseHookInput): PostToolUseHookResult;
