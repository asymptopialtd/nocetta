import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listRepoFiles, matchesAnyFile, nearMisses, pathMatchSet } from "../../src/concepts/repo-files.js";
import { recentTouchedPaths, suggestConcepts } from "../../src/concepts/suggest.js";
import { loadRepoState, open } from "../../src/facade/open.js";
import type { RecallEvent } from "../../src/recall/log.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nocetta-concept-capture-"));
  for (const dir of ["test/unit", "game", "src", "node_modules/dep", ".git-not"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "test/unit/a.test.ts"), "export function t() {}\n");
  writeFileSync(join(root, "test/unit/b.test.ts"), "export function u() {}\n");
  writeFileSync(join(root, "game/macro_test.go"), "package game\nfunc TestMacro() {}\n");
  writeFileSync(join(root, "src/app.ts"), "export function app() {}\n");
  writeFileSync(join(root, "node_modules/dep/x.test.ts"), "ignored\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const TESTS = [{ type: "path" as const, pattern: "**/*.test.ts" }];

describe("remember: concept recognizers", () => {
  it("writes an entity with recognizers that round-trips through the store", () => {
    const { node } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    expect(open(root).nodes().find((n) => n.id === node.id)!.recognizers).toEqual(TESTS);
  });

  it("refuses a recognizer set matching zero files, naming the nearest files", () => {
    expect(() =>
      open(root).remember({ kind: "entity", body: "x", recognizers: [{ type: "path", pattern: "test/**/*.spec.ts" }] }),
    ).toThrow(/match zero files.*Nearest files: test\/unit\/a\.test\.ts/);
    expect(open(root).nodes()).toEqual([]); // nothing written
  });

  it("refuses a symbol recognizer that matches no symbol in any file", () => {
    expect(() => open(root).remember({ kind: "entity", body: "x", recognizers: [{ type: "symbol", name: "^NoSuchThing$" }] })).toThrow(/zero files/);
    const { node } = open(root).remember({ kind: "entity", body: "apps", recognizers: [{ type: "symbol", name: "^app$", kind: "function" }] });
    expect(node.recognizers).toHaveLength(1);
  });

  it("matching ignores node_modules (a concept is about the project's files)", () => {
    expect(() =>
      open(root).remember({ kind: "entity", body: "deps", recognizers: [{ type: "path", pattern: "node_modules/**" }] }),
    ).toThrow(/zero files/);
  });

  it("refuses a new concept whose path-match set equals a live concept's: add as alias instead", () => {
    open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    expect(() =>
      open(root).remember({ kind: "entity", body: "unit-tests", recognizers: [{ type: "path", pattern: "test/unit/*.test.ts" }] }),
    ).toThrow(/add as alias of \[\[test-suite\]\] instead/);
  });

  it("allows a distinct match set, and re-writing a concept over the one it supersedes", () => {
    const { node: suite } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    open(root).remember({ kind: "entity", body: "go-tests", recognizers: [{ type: "path", pattern: "game/*_test.go" }] });
    const next = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS, supersedes: suite.id });
    expect(next.superseded!.id).toBe(suite.id);
  });

  it("a retired concept's file set is free to claim again", () => {
    const { node } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    open(root).retire(node.id, "renamed");
    expect(() => open(root).remember({ kind: "entity", body: "tests", recognizers: TESTS })).not.toThrow();
  });

  it("refuses malformed recognizers with the validator's reasons", () => {
    expect(() => open(root).remember({ kind: "entity", body: "x", recognizers: [{ type: "symbol", name: "(" }] })).toThrow(/invalid recognizers.*not a valid regex/);
    expect(() => open(root).remember({ kind: "entity", body: "x", recognizers: [{ type: "path", pattern: "/etc/*" }] })).toThrow(/repo-relative/);
  });

  it("a bare Bash event recognizer is refused (it would fire on every command); a command on a non-Bash tool too", () => {
    expect(() => open(root).remember({ kind: "entity", body: "x", recognizers: [{ type: "event", tool: "Bash" }] })).toThrow(/needs a command regex/);
    expect(() => open(root).remember({ kind: "entity", body: "x", recognizers: [{ type: "event", tool: "Edit", command: "x" }] })).toThrow(/Bash only/);
    const ok = open(root).remember({ kind: "entity", body: "go-tests", recognizers: [{ type: "event", tool: "Bash", command: "^go test" }] });
    expect(ok.node.recognizers).toHaveLength(1); // event-only: no file universe to check
  });

  it("recognizers on a non-entity node are refused with the way out", () => {
    expect(() => open(root).remember({ kind: "value", body: "x", recognizers: TESTS })).toThrow(/entity node.*concepts/);
  });
});

describe("remember: linking memories to concepts", () => {
  it("stores the concept's tip id; an 8-char prefix works; triggers are kept", () => {
    const { node: concept } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    const { node } = open(root).remember({
      kind: "value",
      body: "Tests pin intended behavior.",
      concepts: [concept.id.slice(0, 8)],
      triggers: ["run", "run", "edit"],
    });
    expect(node.concepts).toEqual([concept.id]);
    expect(node.triggers).toEqual(["run", "edit"]);
  });

  it("refuses an unknown concept, a plain entity, a retired concept, and triggers without concepts", () => {
    expect(() => open(root).remember({ kind: "value", body: "x", concepts: ["nope"] })).toThrow(/unknown concept/);
    const { node: plain } = open(root).remember({ kind: "entity", body: "billing" });
    expect(() => open(root).remember({ kind: "value", body: "x", concepts: [plain.id] })).toThrow(/not a concept/);
    expect(() => open(root).remember({ kind: "value", body: "x", triggers: ["edit"] })).toThrow(/pass concepts too/);
    const { node: c } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    open(root).retire(c.id, "gone");
    expect(() => open(root).remember({ kind: "value", body: "x", concepts: [c.id] })).toThrow(/not current/);
  });

  it("an entity cannot link concepts", () => {
    const { node: c } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    expect(() => open(root).remember({ kind: "entity", body: "y", concepts: [c.id] })).toThrow(/entity node is a concept itself/);
  });

  it("memories written without the new fields carry none of them (old shape intact)", () => {
    const { node } = open(root).remember({ kind: "value", body: "plain" });
    expect(node).not.toHaveProperty("concepts");
    expect(node).not.toHaveProperty("triggers");
    expect(node).not.toHaveProperty("recognizers");
  });
});

describe("link (memory_repair action link, via the facade)", () => {
  it("links an existing memory in place, keeping its body and window; idempotent", () => {
    const { node: concept } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    const { node: rule } = open(root).remember({ kind: "value", body: "Tests pin intended behavior." });
    const linked = open(root).link(rule.id, concept.id);
    expect(linked.concepts).toEqual([concept.id]);
    expect(linked.body).toBe(rule.body);
    expect(linked.validFrom).toBe(rule.validFrom);
    expect(open(root).link(rule.id, concept.id.slice(0, 8), ["run"]).concepts).toEqual([concept.id]);
    expect(open(root).nodes().find((n) => n.id === rule.id)!.triggers).toEqual(["run"]);
  });

  it("refuses an entity, a dead memory, and a non-concept", () => {
    const { node: concept } = open(root).remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    const { node: plain } = open(root).remember({ kind: "entity", body: "billing" });
    const { node: rule } = open(root).remember({ kind: "value", body: "A rule." });
    expect(() => open(root).link(concept.id, concept.id)).toThrow(/is an entity/);
    expect(() => open(root).link(rule.id, plain.id)).toThrow(/not a concept/);
    open(root).retire(rule.id, "gone");
    expect(() => open(root).link(rule.id, concept.id)).toThrow(/superseded or retired/);
    expect(() => open(root).link("missing", concept.id)).toThrow(/unknown node/);
  });
});

describe("worklist: recognizer drift", () => {
  it("reports a live concept whose recognizers now match zero files, and only that", () => {
    const nc = open(root);
    const { node: tests } = nc.remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    const { node: game } = nc.remember({ kind: "entity", body: "go-tests", recognizers: [{ type: "path", pattern: "game/*_test.go" }] });
    nc.remember({ kind: "entity", body: "go-cmds", recognizers: [{ type: "event", tool: "Bash", command: "^go test" }] });
    expect(nc.worklist().recognizerDrift).toEqual([]);

    // the directory moves
    rmSync(join(root, "game"), { recursive: true });
    mkdirSync(join(root, "engine"));
    writeFileSync(join(root, "engine/macro_test.go"), "package engine\n");

    const drift = open(root).worklist().recognizerDrift;
    expect(drift.map((d) => d.node.id)).toEqual([game.id]);
    expect(drift[0]!.reason).toMatch(/match no files.*game\/\*_test\.go/);
    expect(drift.map((d) => d.node.id)).not.toContain(tests.id);
  });

  it("a retired or superseded concept is not drift (dead beliefs are not worklist items)", () => {
    const nc = open(root);
    const { node } = nc.remember({ kind: "entity", body: "go-tests", recognizers: [{ type: "path", pattern: "game/*_test.go" }] });
    rmSync(join(root, "game"), { recursive: true });
    expect(open(root).worklist().recognizerDrift).toHaveLength(1);
    open(root).retire(node.id, "moved");
    expect(open(root).worklist().recognizerDrift).toEqual([]);
  });

  it("is repaired by superseding the concept with working recognizers", () => {
    const nc = open(root);
    const { node } = nc.remember({ kind: "entity", body: "go-tests", recognizers: [{ type: "path", pattern: "game/*_test.go" }] });
    rmSync(join(root, "game"), { recursive: true });
    mkdirSync(join(root, "engine"));
    writeFileSync(join(root, "engine/macro_test.go"), "package engine\n");
    open(root).remember({ kind: "entity", body: "go-tests", recognizers: [{ type: "path", pattern: "engine/*_test.go" }], supersedes: node.id });
    expect(open(root).worklist().recognizerDrift).toEqual([]);
  });
});

describe("concept suggestion", () => {
  const ev = (t: string, paths: string[]): RecallEvent => ({ t, kind: "touch", ids: [], paths });

  it("recentTouchedPaths: only touch events within the window", () => {
    const now = "2026-01-01T01:00:00.000Z";
    const events: RecallEvent[] = [
      ev("2026-01-01T00:10:00.000Z", ["old.ts"]), // 50 min ago
      ev("2026-01-01T00:45:00.000Z", ["recent.ts"]),
      { t: "2026-01-01T00:50:00.000Z", kind: "recall", ids: ["x"] },
    ];
    expect(recentTouchedPaths(events, now)).toEqual(["recent.ts"]);
  });

  it("suggests live concepts matching touched files, smallest match set first, at most two", () => {
    const nc = open(root);
    const broad = nc.remember({ kind: "entity", body: "all-code", recognizers: [{ type: "path", pattern: "**/*.ts" }] }).node;
    const mid = nc.remember({ kind: "entity", body: "test-suite", recognizers: TESTS }).node;
    const narrow = nc.remember({ kind: "entity", body: "unit-a", recognizers: [{ type: "path", pattern: "test/unit/a.test.ts" }] }).node;
    const state = loadRepoState(root, nc.nodes());
    const suggestions = suggestConcepts(nc.nodes(), state, ["test/unit/a.test.ts"], listRepoFiles(root));
    expect(suggestions.map((s) => s.concept.id)).toEqual([narrow.id, mid.id]);
    expect(suggestions[0]!.evidence).toBe("test/unit/a.test.ts");
    expect(suggestions.map((s) => s.concept.id)).not.toContain(broad.id);
  });

  it("no touches, no suggestion", () => {
    const nc = open(root);
    nc.remember({ kind: "entity", body: "test-suite", recognizers: TESTS });
    expect(suggestConcepts(nc.nodes(), loadRepoState(root, nc.nodes()), [], listRepoFiles(root))).toEqual([]);
  });
});

describe("repo-files helpers", () => {
  it("listRepoFiles skips node_modules and .nocetta, posix-relative", () => {
    open(root).remember({ kind: "value", body: "creates .nocetta" });
    const files = listRepoFiles(root);
    expect(files).toContain("test/unit/a.test.ts");
    expect(files.some((f) => f.startsWith("node_modules") || f.startsWith(".nocetta"))).toBe(false);
  });

  it("pathMatchSet / matchesAnyFile / nearMisses", () => {
    const files = listRepoFiles(root);
    expect([...pathMatchSet(TESTS, files)].sort()).toEqual(["test/unit/a.test.ts", "test/unit/b.test.ts"]);
    expect(matchesAnyFile([{ type: "path", pattern: "nope" }], files, () => undefined)).toBe(false);
    expect(nearMisses("test/**/*.spec.ts", files)).toEqual(["test/unit/a.test.ts", "test/unit/b.test.ts"]);
    expect(nearMisses("zzz/**/*.ts", files).length).toBeGreaterThan(0); // shrinks to the root
  });
});
