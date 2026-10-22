import { appendRecall } from "./log.js";
import { extractFilePaths, isOff } from "./user-prompt-submit-hook.js";

/** The slice of the Claude Code PreToolUse stdin payload this reads. The hook
 * is wired with matcher "Agent" only; `tool_input` is the Agent call's
 * arguments (`prompt`, `subagent_type`, `description`, `model`). */
export interface PreToolUseHookInput {
  session_id?: string;
  agent_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: Record<string, unknown>;
}

/** The type Claude Code runs when an Agent call names none. */
export const DEFAULT_AGENT_TYPE = "general-purpose";

/**
 * PreToolUse on the Agent tool: record the brief, inject nothing.
 *
 * SubagentStart is the only moment context can enter a subagent before its
 * first prompt, but its payload carries no prompt — just `agent_id` and
 * `agent_type`. The brief exists only here, on the Agent call that spawns the
 * subagent. So this hook writes a `brief` event (the repo files the prompt
 * names, never the prompt text) and SubagentStart claims it by agent type.
 *
 * Deliberately a pure side effect: no permissionDecision (an "allow" would
 * skip the user's permission prompt for the spawn), no updatedInput (rewriting
 * the agent's own brief would turn background into instruction), and no
 * additionalContext (on PreToolUse it lands next to the Agent call's result —
 * in the parent, after the subagent has already finished).
 */
export function runPreToolUseHook(repoRoot: string, input: PreToolUseHookInput, now: string = new Date().toISOString()): void {
  if (isOff() || input.tool_name !== "Agent") return;
  if (!input.session_id || !input.tool_use_id) return;
  const prompt = input.tool_input?.prompt;
  if (typeof prompt !== "string" || prompt.trim().length === 0) return;
  const paths = extractFilePaths(prompt, repoRoot, input.cwd ?? repoRoot);
  if (paths.length === 0) return; // no file named, no concept can be in play
  const requested = input.tool_input?.subagent_type;
  appendRecall(repoRoot, {
    t: now,
    kind: "brief",
    ids: [],
    session: input.session_id,
    ...(input.agent_id ? { agent: input.agent_id } : {}),
    brief: input.tool_use_id,
    agentType: typeof requested === "string" && requested.length > 0 ? requested : DEFAULT_AGENT_TYPE,
    paths,
  });
}
