/** The most memories one hook event may inject. Two keeps a multi-rule event
 * (a test file that is both a test-suite and a migration concern) useful
 * while a third would start to read as a wall of reminders; whatever the cap
 * drops is never logged as injected, so it stays eligible on the next event. */
export const MAX_INJECTIONS_PER_EVENT = 2;
/**
 * How much a previously-ignored candidate's score must climb before it is
 * allowed to re-fire. BM25 scores here aren't normalized (keyword.ts), so
 * this is an absolute margin calibrated against this project's own score
 * spread rather than a percentage: a same-strength repeat of the same query
 * scores within a point or two of itself, while a genuinely stronger match
 * (more shared terms, a rarer term) clears it by several points. See the
 * NOCETTA_PUSH_FLOOR calibration note in README for the sampled distribution
 * this and the default floor were both read off of.
 */
export const RISING_BAR_MARGIN = 4;
/**
 * Pick at most one node to push, or null — silence is the resting state.
 * `candidates` is expected to already be current-only (filterLive, inherited
 * from rankedSearch) and anything above it happens purely on score/anchor
 * shape; this function trusts, and never re-derives, that staleness filter.
 */
export function selectPushRecall(candidates, priorInjections, opts) {
    const margin = opts.risingBarMargin ?? RISING_BAR_MARGIN;
    const priorById = new Map(priorInjections.map((p) => [p.id, p]));
    // Rule 3: an anchor hit (a real anchor match on a file the prompt named, not
    // a shared keyword) bypasses the floor — it's direct evidence, not BM25's
    // "score > 0 on one common word" the floor guards against. It still respects
    // dedup, but only against a prior ANCHOR injection: an anchor surfaces a
    // memory precisely once per session, while a prior keyword injection (maybe
    // a false positive the agent ignored) never mutes a genuine anchor match.
    // A matched concept is the same structural evidence (it takes this same
    // branch): the recognizer matched the event itself, not a shared word.
    const anchorEligible = candidates.filter((c) => isStructural(c) && structuralEligible(c, priorById));
    if (anchorEligible.length > 0)
        return top(anchorEligible, true);
    // Keyword-only path: the floor plus the rising-bar dedup. (Anchored
    // candidates are excluded here — if the block above found none eligible,
    // a suppressed anchor still shouldn't block a keyword hit on another node.)
    const eligible = candidates.filter((c) => {
        if (isStructural(c))
            return false; // handled by the structural path
        if (c.score <= opts.floor)
            return false; // rule 1: default to silence
        const prior = priorById.get(c.node.id);
        if (!prior)
            return true; // never shown this session — free to fire
        if (prior.acked)
            return false; // used already — consumed, not repeated
        return c.score > prior.score + margin; // ignored before — needs the rising bar
    });
    return eligible.length > 0 ? top(eligible, false) : null;
}
function isStructural(c) {
    return c.matchedFiles.size > 0 || (c.matchedConcepts?.size ?? 0) > 0;
}
/** Structural dedup: a prior ack consumes the memory; a prior structural
 * injection suppresses a repeat; a prior keyword-only injection does not. */
function structuralEligible(c, priorById) {
    const prior = priorById.get(c.node.id);
    if (!prior)
        return true;
    if (prior.acked)
        return false; // used already — consumed
    return !prior.viaAnchor;
}
/**
 * The tool-event hooks' selector (PostToolUse, SubagentStart): every
 * structural candidate (anchor or concept match — there is no keyword path
 * here, an event has no prompt text to search) that dedup admits, ordered and
 * capped. Order: authority "invariant" first (a user-stated rule outranks a
 * default belief), then narrowest concept (fewest recognizers — a deliberate
 * proxy: a one-recognizer concept like "the migrations directory" is more
 * specific than a five-pattern "tests everywhere" concept; an anchor-only
 * match counts as narrowest, being tied to the exact file), then score, then
 * id for determinism. Same current-only trust as selectPushRecall:
 * `candidates` must already be filterLive'd.
 */
export function selectStructuralRecall(candidates, priorInjections, opts = {}) {
    const priorById = new Map(priorInjections.map((p) => [p.id, p]));
    const breadth = (c) => {
        const ids = [...(c.matchedConcepts ?? [])];
        if (ids.length === 0)
            return 0; // anchor-only
        return Math.min(...ids.map((id) => opts.conceptBreadth?.get(id) ?? Number.MAX_SAFE_INTEGER));
    };
    return candidates
        .filter((c) => isStructural(c) && structuralEligible(c, priorById))
        .sort((a, b) => Number(b.node.authority === "invariant") - Number(a.node.authority === "invariant") ||
        breadth(a) - breadth(b) ||
        b.score - a.score ||
        a.node.id.localeCompare(b.node.id))
        .slice(0, opts.max ?? MAX_INJECTIONS_PER_EVENT)
        .map((c) => {
        const concepts = [...(c.matchedConcepts ?? [])];
        return {
            node: c.node,
            score: c.score,
            viaAnchor: true,
            source: concepts.length > 0 ? "concept" : "anchor",
            ...(concepts.length > 0 ? { matchedConcepts: concepts } : {}),
            ...(c.matchedFiles.size > 0 ? { matchedFiles: [...c.matchedFiles] } : {}),
        };
    });
}
/** Highest-scoring candidate. A plain reduce rather than trusting the
 * caller's array to already be sorted (rankedSearch's output is, but this
 * function is unit-tested with hand-built arrays that needn't be). */
function top(candidates, viaAnchor) {
    let best = candidates[0];
    for (const c of candidates)
        if (c.score > best.score)
            best = c;
    const concepts = [...(best.matchedConcepts ?? [])];
    const source = !viaAnchor ? "keyword" : concepts.length > 0 ? "concept" : "anchor";
    return { node: best.node, score: best.score, viaAnchor, source, ...(concepts.length > 0 ? { matchedConcepts: concepts } : {}) };
}
