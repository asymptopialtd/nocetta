import type { Worklist } from "../facade/open.js";
import type { SearchResult } from "../retrieval/types.js";
import type { StoreIssue } from "../store/store.js";
import type { MemoryNode } from "../store/types.js";

/**
 * The wire shape of a CURRENT memory (light 7): what an agent acts on —
 * identity, class, authority, anchor locators, body — and nothing else.
 * Validity windows are deliberately absent: currency is the pipeline's
 * decision, not the agent's to re-litigate (that judgment is why nocetta
 * exists), and a date in every result line is an invitation to second-guess
 * it. Window-bearing results are the as-of view's job (ShapedBelief). Anchor
 * hashes, edge lists and the rest of the frontmatter stay on disk; a tool
 * result that carries engine plumbing is a budget leak.
 */
export interface ShapedNode {
  id: string;
  kind: string;
  authority: string;
  scope: string;
  /** Anchor locators only ("src/foo.ts › function foo") — never hashes. */
  anchor: string[];
  /** Present only when retire() closed the node (then the reason matters). */
  retiredReason?: string;
  /** One-line preview. Absent only for a node written before the field
   * existed and never re-anchored/superseded since. */
  summary?: string;
  /** The git commit this fact ties to, when the caller supplied one. */
  commit?: string;
  /** `entity` concepts: what puts it in play. */
  recognizers?: MemoryNode["recognizers"];
  /** Memories: the concept ids they link to, and when they are pushed. */
  concepts?: string[];
  triggers?: string[];
  body: string;
}

/** The as-of view: superseded and retired beliefs, where the validity window
 * is not plumbing but the answer. */
export interface ShapedBelief extends ShapedNode {
  validFrom: string;
  validTo: string | null;
}

/** A ranked node: the same shape plus the ranking score, rounded — the order
 * is what matters to the caller, not the third decimal. */
export interface ShapedHit extends ShapedNode {
  score: number;
}

export function shapeNode(node: MemoryNode): ShapedNode {
  return {
    id: node.id,
    kind: node.kind,
    authority: node.authority,
    scope: node.scope,
    anchor: node.anchors.map((a) => a.locator),
    ...(node.retiredReason ? { retiredReason: node.retiredReason } : {}),
    ...(node.summary ? { summary: node.summary } : {}),
    ...(node.commit ? { commit: node.commit } : {}),
    // Concept routing, shown only when present: an agent linking a memory
    // needs the concept's id and what it recognizes, and a linked memory's
    // concepts say why it surfaced.
    ...(node.recognizers?.length ? { recognizers: node.recognizers } : {}),
    ...(node.concepts?.length ? { concepts: node.concepts } : {}),
    ...(node.triggers?.length ? { triggers: node.triggers } : {}),
    body: node.body,
  };
}

export function shapeBelief(node: MemoryNode): ShapedBelief {
  return { ...shapeNode(node), validFrom: node.validFrom, validTo: node.validTo };
}

export function shapeHit(result: SearchResult): ShapedHit {
  return { ...shapeNode(result.node), score: Number(result.score.toFixed(3)) };
}

/** One JSON object per line: an agent reads a result list without a parser
 * and can quote a single line back verbatim. */
export function shapeLines(shaped: readonly unknown[]): string {
  return shaped.map((item) => JSON.stringify(item)).join("\n");
}

/**
 * The worklist in one object. Dirty nodes carry their reason verbatim and the
 * artifactPath a repair request needs; the repair pointer travels with the
 * data (only when there is something to repair) so the worklist teaches its
 * own next action instead of dead-ending, which is how check() lost the loop.
 */
export function shapeWorklist(worklist: Worklist, issues: readonly StoreIssue[]): string {
  return JSON.stringify({
    dirty: worklist.dirty.map(({ node, reason }) => ({
      id: node.id,
      kind: node.kind,
      reason,
      artifactPath: node.anchors[0]?.artifactPath ?? null,
      anchor: node.anchors.map((a) => a.locator),
      body: node.body,
    })),
    conflicts: worklist.conflicts.map((c) => ({
      subject: c.subject,
      invariant: c.invariantNode.id,
      default: c.defaultNode.id,
    })),
    duplicates: worklist.duplicates.map((d) => ({
      a: d.a.id,
      b: d.b.id,
      score: Number(d.score.toFixed(2)),
      summaryA: d.a.summary,
      summaryB: d.b.summary,
    })),
    issues: issues.map((issue) => ({ file: issue.file, reason: issue.reason })),
    // Present only when non-empty (like the repair/converge pointers): a store
    // with no concepts sees no new key.
    ...(worklist.recognizerDrift.length > 0
      ? {
          recognizerDrift: worklist.recognizerDrift.map(({ node, reason }) => ({
            id: node.id,
            concept: node.body.trim().split("\n", 1)[0],
            reason,
          })),
          fixDrift:
            'a drifted concept can never fire, so its linked memories are unreachable — memory_remember kind "entity" with the same name, corrected recognizers and supersedes: <its id>; or memory_repair action "retire" if the concept is gone',
        }
      : {}),
    ...(worklist.dirty.length > 0
      ? {
          repair:
            're-anchor a dirty node with memory_repair (action: "reanchor", giving symbol or heading); retire it there (action: "retire") if the belief is simply gone',
        }
      : {}),
    ...(worklist.duplicates.length > 0
      ? {
          converge:
            "converge a duplicate pair with memory_supersede — write the better-anchored/worded belief as the tip over the weaker id; the superseded belief stays in history",
        }
      : {}),
  });
}
