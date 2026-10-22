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
export function selectPushRecall(
  candidates: readonly RankedCandidate[],
  priorInjections: readonly PriorInjection[],
  opts: PushRecallOptions,
): PushRecallPick | null {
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
  if (anchorEligible.length > 0) return top(anchorEligible, true);

  // Keyword-only path: the floor plus the rising-bar dedup. (Anchored
  // candidates are excluded here — if the block above found none eligible,
  // a suppressed anchor still shouldn't block a keyword hit on another node.)
  const eligible = candidates.filter((c) => {
    if (isStructural(c)) return false; // handled by the structural path
    if (c.score <= opts.floor) return false; // rule 1: default to silence
    const prior = priorById.get(c.node.id);
    if (!prior) return true; // never shown this session — free to fire
    if (prior.acked) return false; // used already — consumed, not repeated
    return c.score > prior.score + margin; // ignored before — needs the rising bar
  });
  return eligible.length > 0 ? top(eligible, false) : null;
}

function isStructural(c: RankedCandidate): boolean {
  return c.matchedFiles.size > 0 || (c.matchedConcepts?.size ?? 0) > 0;
}

/** Structural dedup: a prior ack consumes the memory; a prior structural
 * injection suppresses a repeat; a prior keyword-only injection does not. */
function structuralEligible(c: RankedCandidate, priorById: ReadonlyMap<string, PriorInjection>): boolean {
  const prior = priorById.get(c.node.id);
  if (!prior) return true;
  if (prior.acked) return false; // used already — consumed
  return !prior.viaAnchor;
}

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
export function selectStructuralRecall(
  candidates: readonly RankedCandidate[],
  priorInjections: readonly PriorInjection[],
  opts: StructuralRecallOptions = {},
): PushRecallPick[] {
  const priorById = new Map(priorInjections.map((p) => [p.id, p]));
  const breadth = (c: RankedCandidate): number => {
    const ids = [...(c.matchedConcepts ?? [])];
    if (ids.length === 0) return 0; // anchor-only
    return Math.min(...ids.map((id) => opts.conceptBreadth?.get(id) ?? Number.MAX_SAFE_INTEGER));
  };
  return candidates
    .filter((c) => isStructural(c) && structuralEligible(c, priorById))
    .sort(
      (a, b) =>
        Number(b.node.authority === "invariant") - Number(a.node.authority === "invariant") ||
        breadth(a) - breadth(b) ||
        b.score - a.score ||
        a.node.id.localeCompare(b.node.id),
    )
    .slice(0, opts.max ?? MAX_INJECTIONS_PER_EVENT)
    .map((c): PushRecallPick => {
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
function top(candidates: readonly RankedCandidate[], viaAnchor: boolean): PushRecallPick {
  let best = candidates[0]!;
  for (const c of candidates) if (c.score > best.score) best = c;
  const concepts = [...(best.matchedConcepts ?? [])];
  const source = !viaAnchor ? "keyword" : concepts.length > 0 ? "concept" : "anchor";
  return { node: best.node, score: best.score, viaAnchor, source, ...(concepts.length > 0 ? { matchedConcepts: concepts } : {}) };
}
