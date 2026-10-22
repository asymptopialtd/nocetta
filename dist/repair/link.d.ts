import type { MemoryNode, Trigger } from "../store/types.js";
export interface LinkOptions {
    /** Replaces the node's triggers when given; otherwise they are left as they
     * are (absent still means the default). */
    triggers?: Trigger[];
    /** Deterministic clock for the concept's currency check in tests. */
    now?: string;
}
/**
 * Link an existing memory to a concept, in place — the repair-side twin of
 * remember's `concepts`, for the memory that was captured before its concept
 * existed (or whose link a suggestion just surfaced). Like reAnchor it
 * changes how the belief is *routed*, not what it says: body, anchors and
 * valid-time window are untouched.
 *
 * Refuses, in the engine's single honest voice: an unknown node, an entity
 * (a concept does not link to concepts), a dead node (superseded/retired —
 * repair is for live beliefs), and anything the concept check refuses (not a
 * live concept, ambiguous prefix). The id is stored as the concept's
 * supersession tip; linking a concept the node already reaches (directly or
 * through a since-superseded id) is idempotent.
 */
export declare function link(memoryDir: string, nodes: readonly MemoryNode[], nodeId: string, conceptRef: string, opts?: LinkOptions): MemoryNode;
