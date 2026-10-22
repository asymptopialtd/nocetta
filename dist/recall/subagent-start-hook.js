import { recallForEvent } from "./event-recall.js";
import { extractFilePaths, isOff } from "./user-prompt-submit-hook.js";
/** The subagent's brief, from the first plausible field holding text. */
export function briefOf(input) {
    for (const candidate of [input.prompt, input.tool_input?.prompt, input.task]) {
        if (typeof candidate === "string" && candidate.trim().length > 0)
            return candidate;
    }
    return null;
}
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
export function runSubagentStartHook(repoRoot, input) {
    if (isOff())
        return { output: null };
    const brief = briefOf(input);
    if (brief === null)
        return { output: null };
    const paths = extractFilePaths(brief, repoRoot, input.cwd ?? repoRoot);
    if (paths.length === 0)
        return { output: null };
    const additionalContext = recallForEvent(repoRoot, {
        session: input.session_id,
        agent: input.agent_id,
        signals: { paths },
        anchorPaths: [],
        trigger: "delegate",
    });
    return {
        output: additionalContext === null ? null : { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } },
    };
}
