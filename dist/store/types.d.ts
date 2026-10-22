import type { Anchor, SymbolKind } from "../anchor/types.js";
export type NodeKind = "claim" | "value" | "entity" | "lore-fact";
export type Authority = "invariant" | "default";
export type EdgeType = "anchored-to" | "superseded-by" | "supersedes" | "restates";
export interface EdgeRef {
    type: EdgeType;
    /** Node id, or (for `anchored-to`) an artifact path. */
    target: string;
}
/**
 * What makes a concept "in play" — evidence read off a hook event, never a
 * guess. A concept (an `entity` node) carries a set of these; any one
 * matching puts the concept in play (they are alternatives, not a
 * conjunction). All three are deliberately mechanical: no fuzzy text, no
 * embeddings — a recognizer that fires wrongly is the noise that gets agents
 * to ignore nocetta wholesale.
 */
export type Recognizer = 
/** Glob over repo-relative posix paths (`**`, `*`, `?`). */
{
    type: "path";
    pattern: string;
}
/** Regex (unanchored, like grep) on a symbol name in a file the event
 * touched, optionally narrowed to one symbol kind. Evaluated with the same
 * extractors anchors use — see src/concepts/concept-index.ts. */
 | {
    type: "symbol";
    name: string;
    kind?: SymbolKind;
}
/** A hook event: `tool` equals the event's tool_name exactly; `command`
 * (Bash only) is a regex on tool_input.command. */
 | {
    type: "event";
    tool: string;
    command?: string;
};
/** The moments a concept-linked memory may be pushed: an edit of a file the
 * concept recognizes, delegating work to a subagent, or running a command. */
export type Trigger = "edit" | "delegate" | "run";
/** Trigger default for a memory that links `concepts` but names none. */
export declare const DEFAULT_TRIGGERS: readonly Trigger[];
/** A memory node: the complete on-disk representation (frontmatter + body). */
export interface MemoryNode {
    id: string;
    /** One-line human-readable preview: what recall previews before spending
     * body budget on the full text, and what the generated INDEX.md prints per
     * node. Optional with a derived-fallback default (same reasoning as
     * `version`): files written before the field existed must still parse
     * as-is; createNode fills a fallback from the body whenever a caller omits
     * one, so every new write carries one regardless. */
    summary?: string;
    kind: NodeKind;
    scope: string;
    anchors: Anchor[];
    edges: EdgeRef[];
    validFrom: string;
    validTo: string | null;
    txnTime: string;
    authority: Authority;
    overrideReason: string | null;
    /** Why the node was retired — set only by retire(), alongside closing
     * validTo. Optional with a null default (same reasoning as `version`):
     * files written before the field existed must still parse as-is. */
    retiredReason?: string | null;
    body: string;
    /** Frontmatter format version (createNode stamps 1). Optional: files
     * written before the field existed must still parse as-is. */
    version?: number;
    /** `entity` nodes only: alternate names resolved to this canonical node
     * (the canonical name itself is the node's `body`). Slice 8. */
    aliases?: string[];
    /** The git commit (short or full SHA, agent-supplied) this fact is tied
     * to — e.g. the commit that landed the behavior a claim describes. Stored
     * and surfaced only; nocetta never interprets or verifies it. Optional:
     * files written before the field existed must still parse as-is. */
    commit?: string;
    /** `entity` nodes only: how this concept is recognized as "in play" from
     * hook evidence (paths, symbols, tool events). An entity with recognizers
     * is a *concept*; without, it is just a named thing. Optional: files
     * written before the field existed must still parse as-is. */
    recognizers?: Recognizer[];
    /** Non-entity nodes: the concept (entity node) ids this memory is about.
     * A concept may since have been superseded — readers resolve each id to
     * its supersession tip. Optional, same reasoning as `recognizers`. */
    concepts?: string[];
    /** Which moments push this memory when one of its `concepts` is in play.
     * Absent means DEFAULT_TRIGGERS. Meaningless without `concepts`. */
    triggers?: Trigger[];
}
