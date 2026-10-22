import type { SymbolLocator } from "../anchor/locator.js";
import type { RepoState } from "../drift/repo-state.js";
import type { RecallEvent } from "../recall/log.js";
import type { MemoryNode } from "../store/types.js";
import { activeConcepts } from "./concept-index.js";
import { pathMatchSet } from "./repo-files.js";

/**
 * Deterministic concept suggestion for a freshly written memory — no LLM, no
 * text similarity. The PostToolUse hook logs a `touch` event for every file
 * the session edited; the concepts whose recognizers match those files are
 * the ones the agent was just working inside, and so the likeliest home for
 * what it is now recording. A suggestion only: the result tells the agent how
 * to link, and nothing is ever linked automatically (a wrong auto-link would
 * inject a rule where it does not belong).
 */

export interface ConceptSuggestion {
  concept: MemoryNode;
  /** Why: the first touched file (or symbol) that put the concept in play. */
  evidence: string;
  /** How many repo files the concept's path recognizers match — the
   * tie-breaker: the narrower concept is the better suggestion. */
  matchSize: number;
}

/** Touches recent enough to describe "what this session was just doing". */
export const TOUCH_WINDOW_MS = 30 * 60 * 1000;

/**
 * Paths edited recently, from the recall log's `touch` events. The MCP server
 * cannot see Claude Code's session id (it is a hook-payload field, not part of
 * the MCP protocol), so touches cannot be filtered to "this session"; the
 * fallback is every touch in the last 30 minutes. In a repo with several
 * concurrent sessions that can borrow a neighbour's touches — acceptable for
 * a suggestion the agent can ignore, and the narrowest-match ordering keeps
 * the borrowed ones from dominating.
 */
export function recentTouchedPaths(events: readonly RecallEvent[], now: string, windowMs: number = TOUCH_WINDOW_MS): string[] {
  const cutoff = new Date(now).getTime() - windowMs;
  const paths = new Set<string>();
  for (const e of events) {
    if (e.kind !== "touch" || new Date(e.t).getTime() < cutoff) continue;
    for (const p of e.paths ?? []) paths.add(p);
  }
  return [...paths];
}

/**
 * Up to `limit` live concepts whose recognizers match the touched files,
 * smallest match set first. `repoState` must hold the touched files' sources
 * if symbol recognizers are to see them (path recognizers need none).
 * `repoFiles` is the file universe the match-set sizes are measured over.
 */
export function suggestConcepts(
  nodes: MemoryNode[],
  repoState: RepoState,
  touchedPaths: readonly string[],
  repoFiles: readonly string[],
  opts: { limit?: number; now?: string; locator?: SymbolLocator } = {},
): ConceptSuggestion[] {
  if (touchedPaths.length === 0) return [];
  const active = activeConcepts(nodes, repoState, { paths: touchedPaths }, { now: opts.now, locator: opts.locator });
  return [...active.values()]
    .map(({ concept, evidence }) => {
      const size = pathMatchSet(concept.recognizers ?? [], repoFiles).size;
      // A concept with no path recognizers (symbol-only) has no measurable
      // file set; rank it last rather than pretend it is narrow.
      return { concept, evidence: evidence[0]!, matchSize: size === 0 ? Number.MAX_SAFE_INTEGER : size };
    })
    .sort((a, b) => a.matchSize - b.matchSize || a.concept.id.localeCompare(b.concept.id))
    .slice(0, opts.limit ?? 2);
}
