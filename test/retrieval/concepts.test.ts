import { describe, expect, it } from "vitest";
import { repoStateFromFiles } from "../../src/drift/repo-state.js";
import { candidatesFromConcepts, resolveToTip } from "../../src/retrieval/pipeline.js";
import { rankedSearch } from "../../src/retrieval/search.js";
import type { MemoryNode } from "../../src/store/types.js";

function node(overrides: Partial<MemoryNode> & { id: string }): MemoryNode {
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
    ...overrides,
  };
}

const NOW = "2026-06-01T00:00:00.000Z";
const NO_FILES = repoStateFromFiles({});

describe("candidatesFromConcepts", () => {
  it("a memory linking an in-play concept becomes a candidate carrying matchedConcepts", () => {
    const rule = node({ id: "rule", concepts: ["suite"] });
    const out = candidatesFromConcepts([rule, node({ id: "other", concepts: ["elsewhere"] }), node({ id: "bare" })], ["suite"]);
    expect(out.map((c) => c.node.id)).toEqual(["rule"]);
    expect([...out[0]!.matchedConcepts!]).toEqual(["suite"]);
    expect(out[0]!.matchedFiles.size).toBe(0);
  });

  it("a link to a since-superseded concept still matches the in-play tip", () => {
    const oldConcept = node({ id: "old-suite", kind: "entity", edges: [{ type: "superseded-by", target: "new-suite" }] });
    const newConcept = node({ id: "new-suite", kind: "entity" });
    const rule = node({ id: "rule", concepts: ["old-suite"] });
    const out = candidatesFromConcepts([oldConcept, newConcept, rule], ["new-suite"]);
    expect(out.map((c) => c.node.id)).toEqual(["rule"]);
    expect([...out[0]!.matchedConcepts!]).toEqual(["new-suite"]);
  });

  it("triggers gate by moment; absent triggers mean edit + delegate", () => {
    const dflt = node({ id: "dflt", concepts: ["c"] });
    const runOnly = node({ id: "run-only", concepts: ["c"], triggers: ["run"] });
    const ids = (t: "edit" | "delegate" | "run") => candidatesFromConcepts([dflt, runOnly], ["c"], t).map((c) => c.node.id);
    expect(ids("edit")).toEqual(["dflt"]);
    expect(ids("delegate")).toEqual(["dflt"]);
    expect(ids("run")).toEqual(["run-only"]);
  });

  it("no trigger given means no trigger filtering", () => {
    const runOnly = node({ id: "run-only", concepts: ["c"], triggers: ["run"] });
    expect(candidatesFromConcepts([runOnly], ["c"]).map((c) => c.node.id)).toEqual(["run-only"]);
  });

  it("a superseded memory's link is not resurrected (its tip is judged on its own links)", () => {
    const old = node({ id: "old", concepts: ["c"], edges: [{ type: "superseded-by", target: "tip" }] });
    const tip = node({ id: "tip" }); // the correction did not carry the link
    expect(candidatesFromConcepts([old, tip], ["c"])).toEqual([]);
  });

  it("nothing in play, nothing surfaced", () => {
    expect(candidatesFromConcepts([node({ id: "rule", concepts: ["c"] })], [])).toEqual([]);
  });
});

describe("resolveToTip keeps matchedConcepts", () => {
  it("unions them when candidates collapse onto one tip", () => {
    const old = node({ id: "old", edges: [{ type: "superseded-by", target: "tip" }] });
    const tip = node({ id: "tip" });
    const byId = new Map([old, tip].map((n) => [n.id, n]));
    const [merged] = resolveToTip(
      [
        { node: old, matchedFiles: new Set(), matchedConcepts: new Set(["a"]) },
        { node: tip, matchedFiles: new Set(), matchedConcepts: new Set(["b"]) },
      ],
      byId,
    );
    expect([...merged!.matchedConcepts!].sort()).toEqual(["a", "b"]);
  });
});

describe("rankedSearch with conceptsInPlay", () => {
  it("returns concept-linked memories with matchedConcepts, ranked like an anchor match", () => {
    const rule = node({ id: "rule", concepts: ["suite"], body: "tests pin intended behavior" });
    const ranked = rankedSearch([rule], NO_FILES, { filesInPlay: [], conceptsInPlay: ["suite"], trigger: "edit", now: NOW });
    expect(ranked).toHaveLength(1);
    expect([...ranked[0]!.matchedConcepts!]).toEqual(["suite"]);
    expect(ranked[0]!.score).toBeGreaterThanOrEqual(10); // structural weight, same as one anchor match
  });

  it("current-only: a dirty, retired, or superseded memory never comes back through a concept", () => {
    const dirty = node({
      id: "dirty",
      kind: "claim",
      concepts: ["suite"],
      anchors: [{ locator: "src/x.ts › function f", hash: "h", artifactPath: "src/x.ts" }],
    });
    const retired = node({ id: "retired", concepts: ["suite"], validTo: "2026-02-01T00:00:00.000Z", retiredReason: "gone" });
    const superseded = node({ id: "superseded", concepts: ["suite"], edges: [{ type: "superseded-by", target: "tip" }] });
    const tip = node({ id: "tip" });
    const ranked = rankedSearch([dirty, retired, superseded, tip], NO_FILES, { filesInPlay: [], conceptsInPlay: ["suite"], now: NOW });
    expect(ranked).toEqual([]);
  });

  it("without conceptsInPlay behavior is unchanged: a linked memory is not surfaced by nothing", () => {
    const rule = node({ id: "rule", concepts: ["suite"] });
    expect(rankedSearch([rule], NO_FILES, { filesInPlay: [], keyword: "unrelated", now: NOW })).toEqual([]);
  });
});
