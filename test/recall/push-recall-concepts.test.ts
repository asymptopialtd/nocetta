import { describe, expect, it } from "vitest";
import { MAX_INJECTIONS_PER_EVENT, selectPushRecall, selectStructuralRecall } from "../../src/recall/push-recall.js";
import type { PriorInjection } from "../../src/recall/push-recall.js";
import type { RankedCandidate } from "../../src/retrieval/types.js";
import type { MemoryNode } from "../../src/store/types.js";

function node(partial: Partial<MemoryNode> & Pick<MemoryNode, "id">): MemoryNode {
  return {
    kind: "value",
    scope: "global",
    anchors: [],
    edges: [],
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: null,
    txnTime: "2026-01-01T00:00:00.000Z",
    authority: "default",
    overrideReason: null,
    body: "a memory",
    ...partial,
  };
}

interface Opts {
  concepts?: string[];
  files?: string[];
  score?: number;
  authority?: "invariant" | "default";
}
function candidate(id: string, opts: Opts = {}): RankedCandidate {
  return {
    node: node({ id, authority: opts.authority ?? "default" }),
    matchedFiles: new Set(opts.files ?? []),
    ...(opts.concepts ? { matchedConcepts: new Set(opts.concepts) } : {}),
    score: opts.score ?? 10,
  };
}

const FLOOR = 9;

describe("selectPushRecall: a concept match is structural, like an anchor match", () => {
  it("bypasses the BM25 floor", () => {
    const pick = selectPushRecall([candidate("rule", { concepts: ["suite"], score: 0.1 })], [], { floor: FLOOR });
    expect(pick).not.toBeNull();
    expect(pick!.node.id).toBe("rule");
    expect(pick!.viaAnchor).toBe(true);
    expect(pick!.source).toBe("concept");
    expect(pick!.matchedConcepts).toEqual(["suite"]);
  });

  it("is still deduped: suppressed after a prior structural (anchor or concept) injection, or after an ack", () => {
    const c = candidate("rule", { concepts: ["suite"] });
    const structural: PriorInjection[] = [{ id: "rule", score: 10, acked: false, viaAnchor: true }];
    expect(selectPushRecall([c], structural, { floor: FLOOR })).toBeNull();
    const acked: PriorInjection[] = [{ id: "rule", score: 10, acked: true, viaAnchor: false }];
    expect(selectPushRecall([c], acked, { floor: FLOOR })).toBeNull();
  });

  it("a prior keyword-only injection does not mute a concept match", () => {
    const prior: PriorInjection[] = [{ id: "rule", score: 12, acked: false, viaAnchor: false }];
    expect(selectPushRecall([candidate("rule", { concepts: ["suite"] })], prior, { floor: FLOOR })?.node.id).toBe("rule");
  });

  it("a concept-gated candidate beats a higher-scoring keyword-only one", () => {
    const pick = selectPushRecall([candidate("kw", { score: 99 }), candidate("rule", { concepts: ["suite"], score: 1 })], [], { floor: FLOOR });
    expect(pick!.node.id).toBe("rule");
  });

  it("an anchor-only pick still reports source anchor; a keyword pick, keyword", () => {
    expect(selectPushRecall([candidate("a", { files: ["src/x.ts"] })], [], { floor: FLOOR })!.source).toBe("anchor");
    expect(selectPushRecall([candidate("k", { score: FLOOR + 1 })], [], { floor: FLOOR })!.source).toBe("keyword");
  });
});

describe("selectStructuralRecall (tool-event hooks)", () => {
  it("caps at two per event", () => {
    expect(MAX_INJECTIONS_PER_EVENT).toBe(2);
    const picks = selectStructuralRecall([1, 2, 3, 4].map((i) => candidate(`m${i}`, { concepts: ["c"] })), []);
    expect(picks).toHaveLength(2);
  });

  it("orders authority invariant first, whatever the score or concept", () => {
    const picks = selectStructuralRecall(
      [
        candidate("default-narrow", { concepts: ["narrow"], score: 50 }),
        candidate("invariant-broad", { concepts: ["broad"], authority: "invariant", score: 1 }),
      ],
      [],
      { conceptBreadth: new Map([["narrow", 1], ["broad", 5]]) },
    );
    expect(picks.map((p) => p.node.id)).toEqual(["invariant-broad", "default-narrow"]);
  });

  it("then narrowest concept: fewer recognizers first; an anchor-only match counts as narrowest", () => {
    const picks = selectStructuralRecall(
      [
        candidate("broad", { concepts: ["broad"], score: 99 }),
        candidate("narrow", { concepts: ["narrow"], score: 1 }),
        candidate("anchored", { files: ["src/a.ts"], score: 1 }),
      ],
      [],
      { conceptBreadth: new Map([["narrow", 1], ["broad", 4]]), max: 3 },
    );
    expect(picks.map((p) => p.node.id)).toEqual(["anchored", "narrow", "broad"]);
  });

  it("a memory matching several concepts is as narrow as its narrowest", () => {
    const picks = selectStructuralRecall(
      [candidate("multi", { concepts: ["broad", "narrow"] }), candidate("mid", { concepts: ["mid"] })],
      [],
      { conceptBreadth: new Map([["broad", 9], ["mid", 3], ["narrow", 1]]) },
    );
    expect(picks.map((p) => p.node.id)).toEqual(["multi", "mid"]);
  });

  it("dedup applies per candidate: suppressed ones are skipped and the cap fills from the rest", () => {
    const priors: PriorInjection[] = [{ id: "seen", score: 10, acked: false, viaAnchor: true }];
    const picks = selectStructuralRecall(
      [candidate("seen", { concepts: ["c"], authority: "invariant" }), candidate("a", { concepts: ["c"] }), candidate("b", { concepts: ["c"] })],
      priors,
    );
    expect(picks.map((p) => p.node.id).sort()).toEqual(["a", "b"]);
  });

  it("keyword-only candidates are never picked (an event has no prompt)", () => {
    expect(selectStructuralRecall([candidate("kw", { score: 100 })], [])).toEqual([]);
  });

  it("candidates dropped by the cap are not logged anywhere, so they stay eligible next event", () => {
    const all = [1, 2, 3].map((i) => candidate(`m${i}`, { concepts: ["c"], score: 10 - i }));
    const first = selectStructuralRecall(all, []);
    const priors: PriorInjection[] = first.map((p) => ({ id: p.node.id, score: p.score, acked: false, viaAnchor: true }));
    const second = selectStructuralRecall(all, priors);
    expect(first.map((p) => p.node.id)).toEqual(["m1", "m2"]);
    expect(second.map((p) => p.node.id)).toEqual(["m3"]);
  });
});
