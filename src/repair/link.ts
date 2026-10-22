import { resolveConcept } from "../concepts/concept-index.js";
import { walkToTip } from "../retrieval/pipeline.js";
import { isCurrent } from "../store/index-file.js";
import { writeNode } from "../store/store.js";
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
export function link(
  memoryDir: string,
  nodes: readonly MemoryNode[],
  nodeId: string,
  conceptRef: string,
  opts: LinkOptions = {},
): MemoryNode {
  const now = opts.now ?? new Date().toISOString();
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`link: unknown node "${nodeId}"`);
  if (node.kind === "entity") throw new Error(`link: "${nodeId}" is an entity — only a claim, value or lore-fact links to a concept`);
  if (!isCurrent(node, now)) {
    throw new Error(`link: "${nodeId}" is superseded or retired — link the live belief instead`);
  }

  let concept: MemoryNode;
  try {
    concept = resolveConcept(nodes, conceptRef, now);
  } catch (err) {
    throw new Error(`link: ${err instanceof Error ? err.message : String(err)}`);
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const existing = node.concepts ?? [];
  const already = existing.some((ref) => {
    const target = byId.get(ref);
    return (target ? walkToTip(target, byId).id : ref) === concept.id;
  });
  const linked: MemoryNode = {
    ...node,
    concepts: already ? existing : [...existing, concept.id],
    ...(opts.triggers !== undefined && opts.triggers.length > 0 ? { triggers: [...new Set(opts.triggers)] } : {}),
  };
  writeNode(memoryDir, linked);
  return linked;
}
