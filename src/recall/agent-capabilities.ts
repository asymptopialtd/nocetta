import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

/** The tools that change files. Bash is deliberately not in the set: Explore
 * and Plan have it, and they are read-only by instruction, not by toolset —
 * "can it edit" here means "is it meant to", which is what decides whether
 * an edit-time rule is relevant to it. */
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/** Built-in subagent types whose toolset excludes every edit tool. Built-ins
 * have no definition file to read, so they are named here; a custom agent
 * defined under the same name takes precedence. */
const BUILT_IN_READ_ONLY = new Set(["Explore", "Plan"]);

/** Where custom subagent definitions live, highest precedence first. */
export function agentDirs(repoRoot: string): string[] {
  return [join(repoRoot, ".claude", "agents"), join(homedir(), ".claude", "agents")];
}

/** A frontmatter tool list as bare tool names: "Read, Grep" or a YAML list,
 * with permission patterns stripped ("Bash(git:*)" is Bash). */
function toolNames(value: unknown): string[] | undefined {
  const items = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : undefined;
  if (items === undefined) return undefined;
  return items.filter((t): t is string => typeof t === "string").map((t) => t.trim().replace(/\(.*$/, "")).filter((t) => t.length > 0);
}

interface AgentDefinition {
  tools?: string[];
  disallowedTools?: string[];
}

/** The definition whose `name` is `agentType`, from the first directory that
 * has one. Unreadable directories, files and frontmatter are skipped. */
function findDefinition(agentType: string, dirs: readonly string[]): AgentDefinition | undefined {
  for (const dir of dirs) {
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, file), "utf8"));
        if (!match) continue;
        const front = yaml.load(match[1]!) as Record<string, unknown> | null;
        if (front?.name !== agentType) continue;
        return { tools: toolNames(front.tools), disallowedTools: toolNames(front.disallowedTools) };
      } catch {
        // a malformed definition tells us nothing — keep looking
      }
    }
  }
  return undefined;
}

/**
 * Whether a subagent of this type is known to be read-only. Conservative by
 * design: only a definite "no edit tool is available" answers true, and
 * anything unknown (a plugin agent, a missing or malformed definition) answers
 * false. A wrong false costs one dismissible injection; a wrong true would
 * withhold a rule from an agent about to break it.
 */
export function isReadOnlyAgent(agentType: string, dirs: readonly string[]): boolean {
  const def = findDefinition(agentType, dirs);
  if (def === undefined) return BUILT_IN_READ_ONLY.has(agentType);
  // No `tools` list means every tool is inherited, minus any disallowed.
  const allowed = def.tools ?? EDIT_TOOLS;
  const denied = new Set(def.disallowedTools ?? []);
  return !allowed.some((t) => EDIT_TOOLS.includes(t) && !denied.has(t));
}
