import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendHookDebug, appendRecall, hookDebugPath, readRecallLog, recallLogPath } from "../../src/recall/log.js";
import { priorInjectionsFor } from "../../src/recall/user-prompt-submit-hook.js";

let repoRoot: string;
beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), "nocetta-agent-dedup-"));
});
afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

describe("priorInjectionsFor: dedup is keyed by session + agent", () => {
  it("a rule injected into the main session does not suppress it for a subagent", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["rule"], session: "s1", score: 10, source: "concept" });
    expect(priorInjectionsFor(repoRoot, "s1").map((p) => p.id)).toEqual(["rule"]);
    expect(priorInjectionsFor(repoRoot, "s1", "agent-1")).toEqual([]);
  });

  it("and the reverse: a subagent's injection does not count for the main session or a sibling", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["rule"], session: "s1", agent: "agent-1", score: 10, source: "concept" });
    expect(priorInjectionsFor(repoRoot, "s1", "agent-1").map((p) => p.id)).toEqual(["rule"]);
    expect(priorInjectionsFor(repoRoot, "s1")).toEqual([]);
    expect(priorInjectionsFor(repoRoot, "s1", "agent-2")).toEqual([]);
  });

  it("old log lines (no agent field) are the main session's", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["legacy"], session: "s1", score: 10, source: "keyword" });
    expect(priorInjectionsFor(repoRoot, "s1", undefined).map((p) => p.id)).toEqual(["legacy"]);
    expect(priorInjectionsFor(repoRoot, "s1", "main").map((p) => p.id)).toEqual(["legacy"]);
  });

  it("a concept-sourced injection is structural (viaAnchor) for dedup", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["rule"], session: "s1", score: 10, source: "concept" });
    expect(priorInjectionsFor(repoRoot, "s1")[0]).toMatchObject({ viaAnchor: true });
  });

  it("compaction resets only the context it names: main compaction leaves a subagent's window intact", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["m"], session: "s1", score: 10 });
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01.000Z", kind: "inject", ids: ["a"], session: "s1", agent: "agent-1", score: 10 });
    appendRecall(repoRoot, { t: "2026-01-01T00:00:02.000Z", kind: "compaction", ids: [], session: "s1" });
    expect(priorInjectionsFor(repoRoot, "s1")).toEqual([]);
    expect(priorInjectionsFor(repoRoot, "s1", "agent-1").map((p) => p.id)).toEqual(["a"]);
  });

  it("a subagent's own compaction marker resets that subagent", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["a"], session: "s1", agent: "agent-1", score: 10 });
    appendRecall(repoRoot, { t: "2026-01-01T00:00:01.000Z", kind: "compaction", ids: [], session: "s1", agent: "agent-1" });
    expect(priorInjectionsFor(repoRoot, "s1", "agent-1")).toEqual([]);
  });
});

describe("recall log: touch events and old-line compatibility", () => {
  it("a touch event is kept (it names paths, not ids) and parses back", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "touch", ids: [], paths: ["src/a.ts"], session: "s1", agent: "agent-1" });
    expect(readRecallLog(repoRoot)).toEqual([
      { t: "2026-01-01T00:00:00.000Z", kind: "touch", ids: [], paths: ["src/a.ts"], session: "s1", agent: "agent-1" },
    ]);
  });

  it("a touch with no paths is dropped like any empty event", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "touch", ids: [], paths: [] });
    expect(readRecallLog(repoRoot)).toEqual([]);
  });
});

describe("hook debug capture", () => {
  it("appends {t, hook, input} per call, parsed when JSON and raw when not", () => {
    appendHookDebug(repoRoot, "subagent-start", JSON.stringify({ agent_id: "a1", prompt: "hi" }));
    appendHookDebug(repoRoot, "post-tool-use", "{ not json");
    const lines = readFileSync(hookDebugPath(repoRoot), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ hook: "subagent-start", input: { agent_id: "a1", prompt: "hi" } });
    expect(lines[1]).toMatchObject({ hook: "post-tool-use", input: "{ not json" });
  });

  it("is covered by the nocetta-owned .nocetta/.gitignore, alongside the recall log, without duplicates", () => {
    appendRecall(repoRoot, { t: "2026-01-01T00:00:00.000Z", kind: "inject", ids: ["x"], session: "s1" });
    appendHookDebug(repoRoot, "stop", "{}");
    appendHookDebug(repoRoot, "stop", "{}");
    const lines = readFileSync(join(repoRoot, ".nocetta", ".gitignore"), "utf8").split("\n");
    expect(lines.filter((l) => l === "hook-debug.jsonl")).toHaveLength(1);
    expect(lines.filter((l) => l === "recall-log.jsonl")).toHaveLength(1);
    expect(recallLogPath(repoRoot)).toContain("recall-log.jsonl");
  });
});
