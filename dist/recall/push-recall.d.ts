import type { MemoryNode } from "../store/types.js";
import type { RankedCandidate } from "../retrieval/types.js";
/**
 * Rung 4's push-recall guardrails, kept pure and separate from the CLI's I/O
 * (env vars, the recall log, stdin/stdout) — this is exactly the noise-risk
 * decision the UserPromptSubmit hook was held back until it could be proven,
 * so it needs to be exercised directly in tests, not only through a hook
 * fixture.
 *
 * Governed by the ratified invariant (memory 9e1f9c31 — [[the-claude-code-hook-lifecycle-mapped-to-nocetta]]):
 * push-recall is cooperative, never nagging or forcing. Default to silence;
 * inject at most one node; only once it clears an absolute floor; never
 * re-nag a node the agent already used, and only re-show an ignored one once
 * a materially better candidate turns up.
 */
export interface PriorInjection {
    /** Node id injected earlier this session. */
    id: string;
    /** The score it was injected at — the rising bar compares against this. */
    score: number;
    /** True when a later `ack` event in the log credited this id: it was
     * used, so it is suppressed permanently (for this session, until a
     * compaction marker resets the window — see user-prompt-submit-hook.ts). */
    acked: boolean;
    /** True when the prior injection came from structural evidence — an anchor
     * match or a concept match — not a keyword hit. (The name predates
     * concepts; a concept match is the same kind of evidence.) Structure
     * surfaced the memory precisely once already, so a repeat structural match
     * is suppressed — but a prior keyword injection (possibly a false positive
     * the agent ignored) never mutes a later structural match. */
    viaAnchor: boolean;
}
export interface PushRecallOptions {
    /** NOCETTA_PUSH_FLOOR: a keyword-only candidate at or below this score
     * never injects, no matter how it ranks against the others. Anchor-gated
     * candidates (rule 3) bypass it — see selectPushRecall. */
    floor: number;
    /** Override for RISING_BAR_MARGIN; tests use this, the CLI hook doesn't. */
    risingBarMargin?: number;
}
export interface PushRecallPick {
    node: MemoryNode;
    score: number;
    /** How this pick was found — recorded on the inject event so a later turn's
     * dedup knows whether structure already surfaced it (suppress) or only a
     * keyword did (structure may still override). True for anchor AND concept
     * picks. */
    viaAnchor: boolean;
    /** The finer-grained source, for the inject event's `source` field. A pick
     * that matched both an in-play concept and an anchor reports "concept" —
     * the concept is what the injection text cites. */
    source: "anchor" | "concept" | "keyword";
    /** The in-play concept ids the pick matched (concept picks only). */
    matchedConcepts?: string[];
    /** The queried files the pick's anchors matched (anchor picks only). */
    matchedFiles?: string[];
}
/** The most memories one hook event may inject. Two keeps a multi-rule event
 * (a test file that is both a test-suite and a migration concern) useful
 * while a third would start to read as a wall of reminders; whatever the cap
 * drops is never logged as injected, so it stays eligible on the next event. */
export declare const MAX_INJECTIONS_PER_EVENT = 2;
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
export declare const RISING_BAR_MARGIN = 4;
/**
 * Pick at most one node to push, or null — silence is the resting state.
 * `candidates` is expected to already be current-only (filterLive, inherited
 * from rankedSearch) and anything above it happens purely on score/anchor
 * shape; this function trusts, and never re-derives, that staleness filter.
 */
export declare function selectPushRecall(candidates: readonly RankedCandidate[], priorInjections: readonly PriorInjection[], opts: PushRecallOptions): PushRecallPick | null;
export interface StructuralRecallOptions {
    /** Cap on picks; defaults to MAX_INJECTIONS_PER_EVENT. */
    max?: number;
    /** Recognizer count per concept id — the narrowness proxy for ordering
     * (fewer recognizers = narrower concept). Concepts missing from the map
     * rank as broadest. */
    conceptBreadth?: ReadonlyMap<string, number>;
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
export declare function selectStructuralRecall(candidates: readonly RankedCandidate[], priorInjections: readonly PriorInjection[], opts?: StructuralRecallOptions): PushRecallPick[];
