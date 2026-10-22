import type { ToolEventHookOutput } from "./post-tool-use-hook.js";
/**
 * The slice of the Claude Code SubagentStart stdin payload this reads.
 *
 * UNVERIFIED: the hooks docs list only the common fields plus `agent_id` /
 * `agent_type` for this event — no prompt. The brief is therefore read
 * defensively from every plausible place (`prompt`, `tool_input.prompt`,
 * `task`); if none carries text the hook is silent. Set NOCETTA_HOOK_DEBUG=1
 * to capture real payloads in `.nocetta/hook-debug.jsonl` and settle it.
 */
export interface SubagentStartHookInput {
    session_id?: string;
    agent_id?: string;
    agent_type?: string;
    cwd?: string;
    prompt?: unknown;
    task?: unknown;
    tool_input?: Record<string, unknown>;
}
export interface SubagentStartHookResult {
    output: ToolEventHookOutput | null;
}
/** The subagent's brief, from the first plausible field holding text. */
export declare function briefOf(input: SubagentStartHookInput): string | null;
/**
 * SubagentStart: a subagent starts with a fresh context that never saw what
 * the main session was told, which is the whole reason a rule injected there
 * ("tests pin intended behavior") never reached a subagent that then edited
 * test files. Signals are the file paths named in the brief (extractFilePaths
 * — conservative, path-shaped tokens only); candidates are concept-linked
 * memories whose triggers include `delegate`. Dedup is per agent, so the
 * main session's earlier injection does not suppress this one. No brief or no
 * paths means no concept can be in play: silence.
 */
export declare function runSubagentStartHook(repoRoot: string, input: SubagentStartHookInput): SubagentStartHookResult;
