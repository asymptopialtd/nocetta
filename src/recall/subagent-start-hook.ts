import { agentDirs, isReadOnlyAgent } from "./agent-capabilities.js";
import { recallForEvent } from "./event-recall.js";
import { appendRecall, readRecallLog } from "./log.js";
import type { RecallEvent } from "./log.js";
import type { ToolEventHookOutput } from "./post-tool-use-hook.js";
import { DEFAULT_AGENT_TYPE } from "./pre-tool-use-hook.js";
import { isOff } from "./user-prompt-submit-hook.js";

/** The slice of the Claude Code SubagentStart stdin payload this reads: the
 * documented common fields plus `agent_id` / `agent_type`. There is no prompt
 * — the brief is recovered from the `brief` event the PreToolUse hook wrote
 * on the Agent call that spawned this subagent. */
export interface SubagentStartHookInput {
  session_id?: string;
  agent_id?: string;
  agent_type?: string;
  cwd?: string;
}

export interface SubagentStartHookResult {
  output: ToolEventHookOutput | null;
}

/** How long a recorded brief waits for its subagent. The spawn follows the
 * Agent call within seconds; anything older belongs to a call that was
 * denied or failed, and must not be claimed by an unrelated later subagent. */
export const BRIEF_TTL_MS = 2 * 60 * 1000;

/**
 * The oldest unclaimed brief in this session for this agent type, within the
 * TTL — or undefined. The two hooks share no id (PreToolUse has the Agent
 * call's tool_use_id, SubagentStart only agent_id), so the join is by session
 * + agent type in spawn order. Parallel spawns of one type are claimed
 * first-in-first-out; if Claude Code ever starts them out of order, two
 * siblings swap briefs — the cost is one rule shown to the wrong sibling,
 * never a rule lost or a turn failed.
 */
export function pendingBrief(events: readonly RecallEvent[], session: string, agentType: string, now: string): RecallEvent | undefined {
  const claimed = new Set(events.filter((e) => e.kind === "claim" && e.session === session).map((e) => e.brief));
  const cutoff = new Date(new Date(now).getTime() - BRIEF_TTL_MS).toISOString();
  return events.find(
    (e) => e.kind === "brief" && e.session === session && e.agentType === agentType && e.t >= cutoff && !claimed.has(e.brief),
  );
}

/**
 * SubagentStart: a subagent starts with a fresh context that never saw what
 * the main session was told — the reason a test policy never reached the
 * subagent that then edited test files. Its additionalContext lands in the
 * subagent before its first prompt, so this is where `delegate` rules go:
 * concept-linked memories whose concepts match the files its brief named.
 *
 * Fires also on a subagent resume and on teammate messages; those find no
 * pending brief and stay silent, and per-agent dedup keeps a resumed subagent
 * from being shown the same rule twice. The claim is written even when
 * nothing injects, so the brief is never handed to a later sibling.
 */
export function runSubagentStartHook(
  repoRoot: string,
  input: SubagentStartHookInput,
  now: string = new Date().toISOString(),
  dirs: readonly string[] = agentDirs(repoRoot),
): SubagentStartHookResult {
  if (isOff() || !input.session_id || !input.agent_id) return { output: null };
  const agentType = input.agent_type ?? DEFAULT_AGENT_TYPE;
  const brief = pendingBrief(readRecallLog(repoRoot), input.session_id, agentType, now);
  if (!brief?.brief || !brief.paths?.length) return { output: null };
  appendRecall(repoRoot, { t: now, kind: "claim", ids: [], session: input.session_id, agent: input.agent_id, brief: brief.brief });
  // Claimed either way, so a sibling never inherits this brief. A read-only
  // agent (Explore, Plan, or a custom one with no edit tool) cannot commit the
  // edit-time violation delegate rules exist to prevent; whoever does make
  // the edit gets the rule then, via PostToolUse or its own SubagentStart.
  if (isReadOnlyAgent(agentType, dirs)) return { output: null };

  const additionalContext = recallForEvent(
    repoRoot,
    { session: input.session_id, agent: input.agent_id, signals: { paths: brief.paths }, anchorPaths: [], trigger: "delegate" },
    now,
  );
  return {
    output: additionalContext === null ? null : { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } },
  };
}
