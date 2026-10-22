/** Where custom subagent definitions live, highest precedence first. */
export declare function agentDirs(repoRoot: string): string[];
/**
 * Whether a subagent of this type is known to be read-only. Conservative by
 * design: only a definite "no edit tool is available" answers true, and
 * anything unknown (a plugin agent, a missing or malformed definition) answers
 * false. A wrong false costs one dismissible injection; a wrong true would
 * withhold a rule from an agent about to break it.
 */
export declare function isReadOnlyAgent(agentType: string, dirs: readonly string[]): boolean;
