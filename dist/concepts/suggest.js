import { activeConcepts } from "./concept-index.js";
import { pathMatchSet } from "./repo-files.js";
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
export function recentTouchedPaths(events, now, windowMs = TOUCH_WINDOW_MS) {
    const cutoff = new Date(now).getTime() - windowMs;
    const paths = new Set();
    for (const e of events) {
        if (e.kind !== "touch" || new Date(e.t).getTime() < cutoff)
            continue;
        for (const p of e.paths ?? [])
            paths.add(p);
    }
    return [...paths];
}
/**
 * Up to `limit` live concepts whose recognizers match the touched files,
 * smallest match set first. `repoState` must hold the touched files' sources
 * if symbol recognizers are to see them (path recognizers need none).
 * `repoFiles` is the file universe the match-set sizes are measured over.
 */
export function suggestConcepts(nodes, repoState, touchedPaths, repoFiles, opts = {}) {
    if (touchedPaths.length === 0)
        return [];
    const active = activeConcepts(nodes, repoState, { paths: touchedPaths }, { now: opts.now, locator: opts.locator });
    return [...active.values()]
        .map(({ concept, evidence }) => {
        const size = pathMatchSet(concept.recognizers ?? [], repoFiles).size;
        // A concept with no path recognizers (symbol-only) has no measurable
        // file set; rank it last rather than pretend it is narrow.
        return { concept, evidence: evidence[0], matchSize: size === 0 ? Number.MAX_SAFE_INTEGER : size };
    })
        .sort((a, b) => a.matchSize - b.matchSize || a.concept.id.localeCompare(b.concept.id))
        .slice(0, opts.limit ?? 2);
}
