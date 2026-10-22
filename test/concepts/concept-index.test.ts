import { describe, expect, it } from "vitest";
import { activeConcepts, resolveConcept } from "../../src/concepts/concept-index.js";
import { extractSymbols } from "../../src/anchor/symbols.js";
import { repoStateFromFiles } from "../../src/drift/repo-state.js";
import type { MemoryNode, Recognizer } from "../../src/store/types.js";

function node(overrides: Partial<MemoryNode> & { id: string }): MemoryNode {
  return {
    kind: "entity",
    scope: "global",
    anchors: [],
    edges: [],
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: null,
    txnTime: "2026-01-01T00:00:00.000Z",
    authority: "default",
    overrideReason: null,
    body: "concept",
    ...overrides,
  };
}

const concept = (id: string, recognizers: Recognizer[], extra: Partial<MemoryNode> = {}): MemoryNode =>
  node({ id, body: id, recognizers, ...extra });

const NO_FILES = repoStateFromFiles({});

describe("activeConcepts: path recognizers", () => {
  it("a path glob puts the concept in play and the evidence names the file", () => {
    const c = concept("test-suite", [{ type: "path", pattern: "test/**/*.test.ts" }]);
    const active = activeConcepts([c], NO_FILES, { paths: ["test/a/x.test.ts", "src/x.ts"] });
    expect([...active.keys()]).toEqual(["test-suite"]);
    expect(active.get("test-suite")!.evidence).toEqual(["test/a/x.test.ts"]);
  });

  it("is silent when no path matches", () => {
    const c = concept("test-suite", [{ type: "path", pattern: "test/**/*.test.ts" }]);
    expect(activeConcepts([c], NO_FILES, { paths: ["src/x.ts"] }).size).toBe(0);
    expect(activeConcepts([c], NO_FILES, {}).size).toBe(0);
  });

  it("an entity without recognizers is just a named thing, never a concept in play", () => {
    expect(activeConcepts([node({ id: "plain" })], NO_FILES, { paths: ["anything.ts"] }).size).toBe(0);
  });

  it("recognizers are alternatives: any one match is enough", () => {
    const c = concept("c", [
      { type: "path", pattern: "nope/**" },
      { type: "path", pattern: "src/**" },
    ]);
    expect(activeConcepts([c], NO_FILES, { paths: ["src/a.ts"] }).has("c")).toBe(true);
  });
});

describe("activeConcepts: symbol recognizers (existing extractors, only the signal files)", () => {
  const source = "export function testHelper() { return 1; }\nexport class Billing { charge() { return 2; } }\n";
  const state = repoStateFromFiles({ "src/a.ts": source, "src/other.ts": "export function testHelper() {}\n" });

  it("matches a symbol name regex in a signal file", () => {
    const c = concept("helpers", [{ type: "symbol", name: "^test" }]);
    const active = activeConcepts([c], state, { paths: ["src/a.ts"] });
    expect(active.get("helpers")!.evidence).toEqual(["testHelper in src/a.ts"]);
  });

  it("only parses files in the signal: the same symbol in a file not named stays silent", () => {
    const c = concept("helpers", [{ type: "symbol", name: "^testHelper$" }]);
    expect(activeConcepts([c], state, { paths: ["src/unrelated.ts"] }).size).toBe(0);
  });

  it("narrows by kind", () => {
    const asClass = concept("c1", [{ type: "symbol", name: "Billing", kind: "class" }]);
    const asFunction = concept("c2", [{ type: "symbol", name: "Billing", kind: "function" }]);
    const active = activeConcepts([asClass, asFunction], state, { paths: ["src/a.ts"] });
    expect([...active.keys()]).toEqual(["c1"]);
  });

  it("when edited symbols are given, only those symbols count (the edit's own scope)", () => {
    const c = concept("billing", [{ type: "symbol", name: "^Billing$" }]);
    const outside = activeConcepts([c], state, { paths: ["src/a.ts"], editedSymbols: { "src/a.ts": ["testHelper"] } });
    expect(outside.size).toBe(0);
    const inside = activeConcepts([c], state, { paths: ["src/a.ts"], editedSymbols: { "src/a.ts": ["Billing", "charge"] } });
    expect(inside.has("billing")).toBe(true);
  });

  it("an edit whose enclosing symbols are unknown (empty list) matches no symbol recognizer", () => {
    const c = concept("billing", [{ type: "symbol", name: "Billing" }]);
    expect(activeConcepts([c], state, { paths: ["src/a.ts"], editedSymbols: { "src/a.ts": [] } }).size).toBe(0);
  });

  it("a file with no source in repo state, or a non-code extension, recognizes nothing", () => {
    const c = concept("helpers", [{ type: "symbol", name: "." }]);
    expect(activeConcepts([c], NO_FILES, { paths: ["src/missing.ts"] }).size).toBe(0);
    expect(activeConcepts([c], repoStateFromFiles({ "README.md": "# Billing\n" }), { paths: ["README.md"] }).size).toBe(0);
  });

  it("uses the injected locator, not a private parser", () => {
    const c = concept("x", [{ type: "symbol", name: "^fake$" }]);
    const locator = {
      extractSymbols: (path: string) => [{ ...extractSymbols("a.ts", "function z(){}")[0]!, name: "fake", path }],
    };
    expect(activeConcepts([c], state, { paths: ["src/a.ts"] }, { locator }).has("x")).toBe(true);
  });
});

describe("activeConcepts: event recognizers", () => {
  const bash = concept("go-tests", [{ type: "event", tool: "Bash", command: "^go test" }]);

  it("matches the tool and the command regex", () => {
    const active = activeConcepts([bash], NO_FILES, { event: { tool: "Bash", command: "go test ./game/..." } });
    expect(active.get("go-tests")!.evidence).toEqual(["Bash: go test ./game/..."]);
  });

  it("is silent for another command or another tool", () => {
    expect(activeConcepts([bash], NO_FILES, { event: { tool: "Bash", command: "ls" } }).size).toBe(0);
    expect(activeConcepts([bash], NO_FILES, { event: { tool: "Edit", command: "go test" } }).size).toBe(0);
    expect(activeConcepts([bash], NO_FILES, { event: { tool: "Bash" } }).size).toBe(0);
  });

  it("a tool-only event recognizer matches on tool_name alone", () => {
    const c = concept("notebooks", [{ type: "event", tool: "NotebookEdit" }]);
    expect(activeConcepts([c], NO_FILES, { event: { tool: "NotebookEdit" } }).has("notebooks")).toBe(true);
  });

  it("a hand-broken regex never throws inside a hook", () => {
    const broken = concept("broken", [{ type: "event", tool: "Bash", command: "(" }]);
    expect(activeConcepts([broken], NO_FILES, { event: { tool: "Bash", command: "(" } }).size).toBe(0);
  });
});

describe("activeConcepts: currency and supersession", () => {
  const path: Recognizer[] = [{ type: "path", pattern: "src/**" }];
  const signals = { paths: ["src/a.ts"] };

  it("a superseded concept's own recognizers never fire; its tip's do", () => {
    const old = concept("old", path, { edges: [{ type: "superseded-by", target: "tip" }] });
    const tip = concept("tip", [{ type: "path", pattern: "lib/**" }]);
    expect(activeConcepts([old, tip], NO_FILES, signals).size).toBe(0);
    const active = activeConcepts([old, tip], NO_FILES, { paths: ["lib/a.ts"] });
    expect([...active.keys()]).toEqual(["tip"]);
  });

  it("a retired or expired concept is never served", () => {
    const retired = concept("retired", path, { validTo: "2026-02-01T00:00:00.000Z", retiredReason: "gone" });
    expect(activeConcepts([retired], NO_FILES, signals, { now: "2026-06-01T00:00:00.000Z" }).size).toBe(0);
  });

  it("a concept dirtied through an anchored-to edge is never served", () => {
    const dirtyAnchor = node({
      id: "claim",
      kind: "claim",
      anchors: [{ locator: "src/gone.ts › function f", hash: "h", artifactPath: "src/gone.ts" }],
    });
    const c = concept("c", path, { edges: [{ type: "anchored-to", target: "claim" }] });
    expect(activeConcepts([dirtyAnchor, c], NO_FILES, signals).size).toBe(0);
  });
});

describe("resolveConcept", () => {
  const live = concept("c0ffee00-aaaa", [{ type: "path", pattern: "src/**" }]);

  it("accepts a full id and a unique 8+ char prefix", () => {
    expect(resolveConcept([live], "c0ffee00-aaaa").id).toBe("c0ffee00-aaaa");
    expect(resolveConcept([live], "c0ffee00").id).toBe("c0ffee00-aaaa");
  });

  it("resolves a superseded concept to its live tip", () => {
    const old = concept("old-concept", [{ type: "path", pattern: "a/**" }], { edges: [{ type: "superseded-by", target: "new-concept" }] });
    const tip = concept("new-concept", [{ type: "path", pattern: "b/**" }]);
    expect(resolveConcept([old, tip], "old-concept").id).toBe("new-concept");
  });

  it("refuses an unknown id, a non-concept entity, a non-entity, and a retired concept", () => {
    expect(() => resolveConcept([live], "nope")).toThrow(/unknown concept/);
    expect(() => resolveConcept([node({ id: "plain-entity" })], "plain-entity")).toThrow(/not a concept/);
    expect(() => resolveConcept([node({ id: "a-claim", kind: "claim" })], "a-claim")).toThrow(/not a concept/);
    const retired = concept("retired-c", [{ type: "path", pattern: "x" }], { validTo: "2026-02-01T00:00:00.000Z" });
    expect(() => resolveConcept([retired], "retired-c", "2026-06-01T00:00:00.000Z")).toThrow(/not current/);
  });

  it("refuses an ambiguous prefix", () => {
    const a = concept("abcdef01-1", [{ type: "path", pattern: "x" }]);
    const b = concept("abcdef01-2", [{ type: "path", pattern: "y" }]);
    expect(() => resolveConcept([a, b], "abcdef01")).toThrow(/ambiguous/);
  });
});
