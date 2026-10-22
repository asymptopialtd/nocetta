import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseNode, readStore, serializeNode, validateNode, writeNode } from "../../src/store/index.js";
import type { MemoryNode } from "../../src/store/index.js";

/**
 * The concept fields (recognizers / concepts / triggers) ride the node like
 * aliases and commit did: optional, round-tripped through the markdown
 * frontmatter, validated on read — and a file written before they existed must
 * parse exactly as it always did.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nocetta-concept-fields-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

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
    version: 1,
    body: "test-suite",
    ...overrides,
  };
}

describe("round trip", () => {
  it("serializes and parses recognizers of every type", () => {
    const original = node({
      id: "c1",
      recognizers: [
        { type: "path", pattern: "test/**/*.test.ts" },
        { type: "symbol", name: "^Test", kind: "function" },
        { type: "event", tool: "Bash", command: "^go test" },
      ],
    });
    expect(parseNode(serializeNode(original))).toEqual(original);
  });

  it("serializes concepts and triggers on a memory", () => {
    const original = node({ id: "m1", kind: "value", body: "tests pin intended behavior", concepts: ["c1"], triggers: ["edit", "run"] });
    expect(parseNode(serializeNode(original))).toEqual(original);
  });

  it("a file written before the fields existed parses unchanged, with none of them present", () => {
    const legacy = ["---", "id: old", "kind: value", "scope: global", "anchors: []", "edges: []", "validFrom: 2026-01-01T00:00:00.000Z", "validTo: null", "txnTime: 2026-01-01T00:00:00.000Z", "authority: default", "overrideReason: null", "---", "", "an old belief", ""].join("\n");
    const parsed = parseNode(legacy);
    expect(validateNode(parsed)).toEqual([]);
    expect(parsed.recognizers).toBeUndefined();
    expect(parsed.concepts).toBeUndefined();
    expect(parsed.triggers).toBeUndefined();
  });

  it("writeNode persists and readStore returns a concept intact", () => {
    const c = node({ id: "c1", recognizers: [{ type: "path", pattern: "src/**" }] });
    writeNode(dir, c);
    expect(readStore(dir).nodes).toEqual([c]);
  });
});

describe("validateNode on the new fields", () => {
  const ok = (extra: Record<string, unknown>) => validateNode({ ...node({ id: "x" }), ...extra });

  it("accepts well-formed fields", () => {
    expect(ok({ concepts: ["a"], triggers: ["edit", "delegate", "run"], recognizers: [{ type: "path", pattern: "a/**" }] })).toEqual([]);
  });

  it("rejects malformed concepts and triggers with a readable reason", () => {
    expect(ok({ concepts: "a" }).join()).toMatch(/concepts must be an array/);
    expect(ok({ concepts: [1] }).join()).toMatch(/concepts must be an array/);
    expect(ok({ triggers: ["edit", "sometimes"] }).join()).toMatch(/unknown trigger: "sometimes"/);
    expect(ok({ triggers: "edit" }).join()).toMatch(/triggers must be an array/);
  });

  it("rejects malformed recognizers, naming the index and the problem", () => {
    expect(ok({ recognizers: "x" }).join()).toMatch(/recognizers must be an array/);
    expect(ok({ recognizers: [{ type: "fuzzy" }] }).join()).toMatch(/recognizer 0: unknown type: "fuzzy"/);
    expect(ok({ recognizers: [{ type: "path" }] }).join()).toMatch(/recognizer 0: path needs a non-empty pattern/);
    expect(ok({ recognizers: [{ type: "symbol", name: "(" }] }).join()).toMatch(/not a valid regex/);
    expect(ok({ recognizers: [{ type: "symbol", name: "a", kind: "module" }] }).join()).toMatch(/unknown symbol kind/);
    expect(ok({ recognizers: [{ type: "event", tool: "Bash", command: "(" }] }).join()).toMatch(/event command is not a valid regex/);
    expect(ok({ recognizers: [{ type: "event" }] }).join()).toMatch(/event needs a non-empty tool/);
  });

  it("a hand-broken concept file is quarantined with its reason, not thrown over", () => {
    writeNode(dir, node({ id: "good" }));
    writeFileSync(
      join(dir, "bad--abcdef12.md"),
      serializeNode(node({ id: "bad", recognizers: [{ type: "path", pattern: "a" }] })).replace("type: path", "type: bogus"),
    );
    const { nodes, issues } = readStore(dir);
    expect(nodes.map((n) => n.id)).toEqual(["good"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.reason).toMatch(/unknown type: "bogus"/);
  });
});
