import type { MemoryNode, Trigger } from "../store/types.js";
/** A candidate carries which of the queried files it matched via an anchor
 * (Slice 4), which in-play concepts it links to, and/or a keyword relevance
 * score (Slice 6), even after it's been resolved to a (possibly anchor-less)
 * tip node. */
export interface Candidate {
    node: MemoryNode;
    matchedFiles: Set<string>;
    /** Ids of the in-play concepts (supersession tips) this memory links to.
     * Optional so candidates built before concepts existed stay valid; absent
     * means none. */
    matchedConcepts?: Set<string>;
    keywordScore?: number;
}
export interface RankedCandidate extends Candidate {
    score: number;
}
export interface SearchResult {
    node: MemoryNode;
    score: number;
}
export interface SearchQuery {
    filesInPlay: string[];
    /** Free-text keyword query; feeds the BM25 candidate-gen alongside the
     * anchor reverse-index. */
    keyword?: string;
    /** Concept ids in play for this query (from the concept index, already
     * resolved to supersession tips); memories linking one become candidates,
     * on the same structural footing as an anchor match. */
    conceptsInPlay?: string[];
    /** Which moment this query serves; a concept-linked memory is a candidate
     * only when its triggers include it. Absent: no trigger filtering. */
    trigger?: Trigger;
    scope?: string;
    /** ISO timestamp; defaults to now. Exposed for deterministic tests. */
    now?: string;
    maxResults?: number;
    /** Token-budget proxy: total body characters admitted. */
    maxBodyChars?: number;
}
