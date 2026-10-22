/** The slice of the Claude Code Stop / SubagentStop stdin payload this uses.
 * Neither event lists the turn's tool calls, so what the agent edited comes
 * from the `touch` events the PostToolUse hook logged for this context
 * (session + agent); `agent_id` is present on SubagentStop only. */
export interface StopHookInput {
    session_id?: string;
    agent_id?: string;
}
export interface StopHookResult {
    /** Memory ids credited as used — the ack event's ids, [] if none. */
    acked: string[];
}
/**
 * The citation half of rung 2, as a Stop (and SubagentStop) hook: attribute
 * *use* structurally, never by fuzzy text. A memory a search surfaced, whose
 * anchored file this same context then edited, was by nocetta's own anchor
 * semantics load-bearing for that edit — so record an `ack`.
 *
 * Why structural, not text-matching: an answer that merely shares vocabulary
 * with a memory is not evidence it was used, and a false "cited" is exactly the
 * noise that kills trust (noise is a product killer). The surfaced-then-edited
 * signal needs no text inference, no agent burden, and it closes the
 * last-recall gap used_ids leaves (the final recall of a turn has no next
 * search to acknowledge it). Citation-only by design: it records, it never
 * injects a nudge — so a hook that fires every turn adds no noise.
 *
 * Order matters: the edit must come after the surfacing, and one surfacing
 * earns at most one ack (a later ack for the id closes it until a new search
 * surfaces it again). Only `recall` events count as surfacing here, not push
 * `inject`s — the tool-event hooks inject *because* the agent touched the
 * file, so crediting the same touch back would be circular. Pushed memories
 * earn credit the explicit way, via used_ids on a later memory_search.
 */
export declare function runStopHook(repoRoot: string, input: StopHookInput): StopHookResult;
