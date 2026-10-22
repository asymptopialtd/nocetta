import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractSymbols } from "../../src/anchor/index.js";
import type { Anchor } from "../../src/anchor/index.js";
import { open } from "../../src/facade/index.js";
import { appendRecall, readRecallLog, recallLogPath } from "../../src/recall/log.js";
import { classify } from "../../src/recall/residual.js";
import { buildLedger } from "../../src/recall/ledger.js";
import { runStopHook } from "../../src/recall/stop-hook.js";
import type { RecallEvent } from "../../src/recall/log.js";
import type { MemoryClass } from "../../src/recall/residual.js";
import type { MemoryNode } from "../../src/store/types.js";

function node(partial: Partial<MemoryNode> & Pick<MemoryNode, "id">): MemoryNode {
  return {
    kind: "claim",
    scope: "global",
    anchors: [],
    edges: [],
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: null,
    txnTime: "2026-01-01T00:00:00.000Z",
    authority: "default",
    overrideReason: null,
    body: "",
    ...partial,
  };
}

describe("recall log", () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), "nocetta-recall-log-"));
  });
  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it("writes an event and reads it back", () => {
    appendRecall(repoRoot, { t: "2026-09-10T00:00:00.000Z", kind: "recall", ids: ["a", "b"] });
    expect(readRecallLog(repoRoot)).toEqual([{ t: "2026-09-10T00:00:00.000Z", kind: "recall", ids: ["a", "b"] }]);
  });

  it("self-owns .nocetta/.gitignore so the log is never committed", () => {
    appendRecall(repoRoot, { t: "t", kind: "recall", ids: ["a"] });
    const gitignore = readFileSync(join(repoRoot, ".nocetta", ".gitignore"), "utf8");
    expect(gitignore.split("\n")).toContain("recall-log.jsonl");
  });

  it("adds the ignore line once across repeated writes", () => {
    appendRecall(repoRoot, { t: "t", kind: "recall", ids: ["a"] });
    appendRecall(repoRoot, { t: "t", kind: "recall", ids: ["b"] });
    const gitignore = readFileSync(join(repoRoot, ".nocetta", ".gitignore"), "utf8");
    expect(gitignore.match(/recall-log\.jsonl/g)).toHaveLength(1);
  });

  it("drops empty-id events — a null recall is not a data point", () => {
    appendRecall(repoRoot, { t: "t", kind: "recall", ids: [] });
    expect(existsSync(recallLogPath(repoRoot))).toBe(false);
  });

  it("records ack distinctly from recall, and skips a corrupt line", () => {
    appendRecall(repoRoot, { t: "t1", kind: "recall", ids: ["a", "b"] });
    appendRecall(repoRoot, { t: "t2", kind: "ack", ids: ["a"] });
    writeFileSync(recallLogPath(repoRoot), `${readFileSync(recallLogPath(repoRoot), "utf8")}{ not json\n`, "utf8");
    expect(readRecallLog(repoRoot).map((e) => e.kind)).toEqual(["recall", "ack"]);
  });

  it("returns an empty log when none exists", () => {
    expect(readRecallLog(repoRoot)).toEqual([]);
  });
});

describe("residual classify", () => {
  const PATH = "src/util.ts";
  const SOURCE = "export function retryWithBackoff(maxAttempts: number) {\n  return maxAttempts;\n}\n";
  const read = (p: string): string | undefined => (p === PATH ? SOURCE : undefined);

  function codeAnchor(): Anchor {
    const sym = extractSymbols(PATH, SOURCE).find((s) => s.name === "retryWithBackoff")!;
    return { locator: sym.path, hash: sym.hash, artifactPath: PATH };
  }

  it("a decision with no code anchor is a complement", () => {
    expect(classify(node({ id: "1", kind: "value", body: "Ship on Fridays because Monday deploys burn the on-call." }), read)).toBe(
      "complement",
    );
  });

  it("a code-anchored claim that just restates the source is covered", () => {
    const n = node({ id: "2", anchors: [codeAnchor()], body: "retryWithBackoff will return maxAttempts." });
    expect(classify(n, read)).toBe("covered");
  });

  it("a code-anchored claim that adds rationale is a complement", () => {
    const n = node({
      id: "3",
      anchors: [codeAnchor()],
      body: "retryWithBackoff caps attempts at three because the upstream gateway blocks the fifth request and we saw cascading failures in the July incident.",
    });
    expect(classify(n, read)).toBe("complement");
  });

  it("an unreadable anchor falls through to complement rather than throwing", () => {
    const n = node({ id: "4", anchors: [{ locator: "gone.ts › function gone", hash: "x", artifactPath: "gone.ts" }], body: "anything" });
    expect(classify(n, () => undefined)).toBe("complement");
  });
});

describe("buildLedger", () => {
  const nodes = [
    node({ id: "w1", summary: "working complement" }),
    node({ id: "r1", summary: "redundant covered" }),
    node({ id: "d1", summary: "dormant complement" }),
    node({ id: "p1", summary: "prunable covered" }),
  ];
  const klass: Record<string, MemoryClass> = { w1: "complement", r1: "covered", d1: "complement", p1: "covered" };
  const events: RecallEvent[] = [
    { t: "t1", kind: "recall", ids: ["w1", "r1"] },
    { t: "t2", kind: "recall", ids: ["w1"] },
    { t: "t3", kind: "ack", ids: ["w1"] },
  ];

  it("places each node in the surfaced × complement quadrant", () => {
    const ledger = buildLedger(nodes, events, (n) => klass[n.id]!);
    expect(ledger.working.map((e) => e.id)).toEqual(["w1"]);
    expect(ledger.redundant.map((e) => e.id)).toEqual(["r1"]);
    expect(ledger.dormant.map((e) => e.id)).toEqual(["d1"]);
    expect(ledger.prunable.map((e) => e.id)).toEqual(["p1"]);
  });

  it("counts surfaced and cited from the log", () => {
    const ledger = buildLedger(nodes, events, (n) => klass[n.id]!);
    expect(ledger.working[0]).toMatchObject({ surfaced: 2, cited: 1 });
    expect(ledger.redundant[0]).toMatchObject({ surfaced: 1, cited: 0 });
    expect(ledger.dormant[0]).toMatchObject({ surfaced: 0, cited: 0 });
  });

  it("counts a push inject as surfaced, never as cited, and ignores marker events", () => {
    const withPush: RecallEvent[] = [
      ...events,
      { t: "t4", kind: "inject", ids: ["d1"], session: "s1", source: "concept" },
      { t: "t5", kind: "touch", ids: [], paths: ["src/x.ts"], session: "s1" },
      { t: "t6", kind: "compaction", ids: [], session: "s1" },
    ];
    const ledger = buildLedger(nodes, withPush, (n) => klass[n.id]!);
    // d1 was pushed once: it moves from dormant to working, with no citation
    expect(ledger.working.find((e) => e.id === "d1")).toMatchObject({ surfaced: 1, cited: 0 });
  });
});

describe("runStopHook", () => {
  const FOO = "src/foo.ts";
  let repoRoot: string;
  let fooId: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), "nocetta-stop-hook-"));
    mkdirSync(join(repoRoot, "src"), { recursive: true });
    writeFileSync(join(repoRoot, FOO), "export function foo(): number {\n  return 1;\n}\n", "utf8");
    const { node } = open(repoRoot).remember({
      body: "foo returns one but the reason it exists is a July incident the code cannot show.",
      kind: "claim",
      artifactPath: FOO,
      symbolName: "foo",
    });
    fooId = node.id;
  });
  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const touch = (t: string, path: string, agent?: string) =>
    appendRecall(repoRoot, { t, kind: "touch", ids: [], paths: [path], session: "s1", ...(agent ? { agent } : {}) });

  it("acks a searched memory whose anchored file this context then edited", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01Z", kind: "recall", ids: [fooId] });
    touch("2026-01-01T00:00:02Z", FOO);
    const res = runStopHook(repoRoot, { session_id: "s1" });
    expect(res.acked).toEqual([fooId]);
    const ack = readRecallLog(repoRoot).find((e) => e.kind === "ack");
    expect(ack).toMatchObject({ ids: [fooId], session: "s1" });
  });

  it("credits one surfacing once: a second Stop with no new search acks nothing", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01Z", kind: "recall", ids: [fooId] });
    touch("2026-01-01T00:00:02Z", FOO);
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([fooId]);
    touch("2099-01-01T00:00:00Z", FOO);
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([]);
  });

  it("credits nothing when the edit came before the search surfaced it", () => {
    touch("2026-01-01T00:00:01Z", FOO);
    appendRecall(repoRoot, { t: "2026-01-01T00:00:02Z", kind: "recall", ids: [fooId] });
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([]);
  });

  it("credits nothing when the edited file has no surfaced memory", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01Z", kind: "recall", ids: [fooId] });
    touch("2026-01-01T00:00:02Z", "src/other.ts");
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([]);
  });

  it("credits nothing when the memory was never searched — a push inject is not surfacing here", () => {
    // the tool-event hooks inject because of the touch; crediting it back would be circular
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01Z", kind: "inject", ids: [fooId], session: "s1", source: "anchor" });
    touch("2026-01-01T00:00:02Z", FOO);
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([]);
  });

  it("reads only this context's touches: SubagentStop credits the subagent's edits, not main's", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01Z", kind: "recall", ids: [fooId] });
    touch("2026-01-01T00:00:02Z", FOO, "agent-1");
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([]); // main touched nothing
    expect(runStopHook(repoRoot, { session_id: "s1", agent_id: "agent-1" }).acked).toEqual([fooId]);
  });

  it("no-ops without a session or without any touch", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01Z", kind: "recall", ids: [fooId] });
    expect(runStopHook(repoRoot, { session_id: "s1" }).acked).toEqual([]);
    touch("2026-01-01T00:00:02Z", FOO);
    expect(runStopHook(repoRoot, {}).acked).toEqual([]);
  });
});
