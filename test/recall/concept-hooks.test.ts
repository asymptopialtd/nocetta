import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { open } from "../../src/facade/open.js";
import { readRecallLog } from "../../src/recall/log.js";
import { enclosingSymbolNames, runPostToolUseHook } from "../../src/recall/post-tool-use-hook.js";
import { runPreToolUseHook } from "../../src/recall/pre-tool-use-hook.js";
import { BRIEF_TTL_MS, runSubagentStartHook } from "../../src/recall/subagent-start-hook.js";

/**
 * The tool-event hooks end to end against a real fixture repo and store (no
 * mocks): concepts route recall, files/symbols/commands are only the evidence,
 * and every guardrail the design names — dedup per agent, the cap, current-only,
 * silence without a session — is asserted from the spec, not from whatever the
 * implementation happens to print.
 */

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nocetta-concept-hooks-"));
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "test", "a.test.ts"), "export function t() { return 1; }\n");
  writeFileSync(join(root, "src", "billing.ts"), BILLING);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const BILLING = `export function charge(): number {
  return 1;
}

export class Ledger {
  post(): number {
    return 2;
  }
}
`;

const RULE_TEXT = "Tests pin intended behavior, never current behavior.";

function makeConcept(body = "test-suite", recognizers = [{ type: "path" as const, pattern: "test/**/*.test.ts" }]) {
  return open(root).remember({ kind: "entity", body, recognizers }).node;
}

function makeRule(conceptId: string, extra: Record<string, unknown> = {}) {
  return open(root).remember({ kind: "value", body: RULE_TEXT, concepts: [conceptId], authority: "invariant", ...extra }).node;
}

const edit = (file: string, extra: Record<string, unknown> = {}) => ({
  session_id: "s1",
  cwd: root,
  tool_name: "Edit",
  tool_input: { file_path: join(root, file), old_string: "x", new_string: "y", ...extra },
});

describe("PostToolUse hook", () => {
  it("injects a linked rule when an edit puts its concept in play, in the cooperative framing", () => {
    const concept = makeConcept();
    const rule = makeRule(concept.id);

    const { output } = runPostToolUseHook(root, edit("test/a.test.ts"));

    expect(output!.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    const text = output!.hookSpecificOutput.additionalContext;
    expect(text).toBe(
      `nocetta: a current rule for [[test-suite]] (matched test/a.test.ts) — "${RULE_TEXT}" (id ${rule.id.slice(0, 8)}); ignore if off-topic, or memory_search to pull the detail.`,
    );
    const injects = readRecallLog(root).filter((e) => e.kind === "inject");
    expect(injects).toHaveLength(1);
    expect(injects[0]).toMatchObject({ ids: [rule.id], session: "s1", source: "concept" });
    expect(injects[0]!.agent).toBeUndefined();
  });

  it("is silent on a file no concept recognizes — but still records the touch", () => {
    makeRule(makeConcept().id);
    const { output } = runPostToolUseHook(root, edit("src/billing.ts"));
    expect(output).toBeNull();
    const touches = readRecallLog(root).filter((e) => e.kind === "touch");
    expect(touches).toHaveLength(1);
    expect(touches[0]).toMatchObject({ paths: ["src/billing.ts"], session: "s1" });
  });

  it("dedups per agent: main's injection does not suppress a subagent's, and vice versa", () => {
    makeRule(makeConcept().id);
    const main = () => runPostToolUseHook(root, edit("test/a.test.ts")).output;
    const sub = () => runPostToolUseHook(root, { ...edit("test/a.test.ts"), agent_id: "agent-1", agent_type: "general-purpose" }).output;

    expect(main()).not.toBeNull();
    expect(main()).toBeNull(); // main already saw it
    expect(sub()).not.toBeNull(); // the subagent's fresh context never did
    expect(sub()).toBeNull();
    const injects = readRecallLog(root).filter((e) => e.kind === "inject");
    expect(injects.map((e) => e.agent)).toEqual([undefined, "agent-1"]);
  });

  it("without a session id there is no dedup, so it stays silent rather than nag", () => {
    makeRule(makeConcept().id);
    const { output } = runPostToolUseHook(root, { ...edit("test/a.test.ts"), session_id: undefined });
    expect(output).toBeNull();
  });

  it("injects at most two per event — invariant first — and the rest stay eligible next event", () => {
    const concept = makeConcept();
    const nc = open(root);
    const inv = nc.remember({ kind: "value", body: "Invariant rule one.", concepts: [concept.id], authority: "invariant" }).node;
    const d1 = nc.remember({ kind: "value", body: "Default belief alpha.", concepts: [concept.id] }).node;
    const d2 = nc.remember({ kind: "value", body: "Default belief beta.", concepts: [concept.id] }).node;

    const first = runPostToolUseHook(root, edit("test/a.test.ts")).output!.hookSpecificOutput.additionalContext;
    const lines = first.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(inv.id.slice(0, 8));
    expect(lines[0]).toContain("a current rule for");

    const second = runPostToolUseHook(root, edit("test/a.test.ts")).output!.hookSpecificOutput.additionalContext;
    expect(second.split("\n")).toHaveLength(1);
    const injectedIds = readRecallLog(root).filter((e) => e.kind === "inject").flatMap((e) => e.ids);
    expect(new Set(injectedIds)).toEqual(new Set([inv.id, d1.id, d2.id]));
    expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).toBeNull();
  });

  it("includes memories anchored to the edited file, cited by file", () => {
    const nc = open(root);
    const claim = nc.remember({ kind: "claim", body: "charge always returns one.", artifactPath: "src/billing.ts", symbolName: "charge" }).node;
    // The edit lands elsewhere in the file (Ledger.post), leaving charge's anchor clean.
    const { output } = runPostToolUseHook(root, edit("src/billing.ts", { new_string: "return 2;" }));
    const text = output!.hookSpecificOutput.additionalContext;
    expect(text).toContain("anchored to src/billing.ts");
    expect(text).toContain(claim.id.slice(0, 8));
    expect(readRecallLog(root).find((e) => e.kind === "inject")).toMatchObject({ source: "anchor" });
  });

  it("current-only: a linked memory that went dirty is never injected", () => {
    const concept = makeConcept();
    open(root).remember({
      kind: "claim",
      body: "charge returns one.",
      artifactPath: "src/billing.ts",
      symbolName: "charge",
      concepts: [concept.id],
    });
    writeFileSync(join(root, "src", "billing.ts"), BILLING.replace("return 1;", "return 41;")); // drifts the anchor
    expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).toBeNull();
  });

  it("a retired memory and a retired concept are never injected", () => {
    const concept = makeConcept();
    const rule = makeRule(concept.id);
    open(root).retire(rule.id, "no longer true");
    expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).toBeNull();

    const other = open(root).remember({ kind: "entity", body: "docs", recognizers: [{ type: "path", pattern: "src/**" }] }).node;
    open(root).remember({ kind: "value", body: "Docs rule.", concepts: [other.id] });
    open(root).retire(other.id, "gone");
    expect(runPostToolUseHook(root, edit("src/billing.ts")).output).toBeNull();
  });

  it("a rule linked to a since-superseded concept still surfaces via the concept's tip", () => {
    const oldConcept = makeConcept();
    const rule = makeRule(oldConcept.id);
    const tip = open(root).remember({
      kind: "entity",
      body: "test-suite",
      recognizers: [{ type: "path", pattern: "src/**" }],
      supersedes: oldConcept.id,
    }).node;

    expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).toBeNull(); // old recognizers no longer fire
    const { output } = runPostToolUseHook(root, edit("src/billing.ts"));
    expect(output!.hookSpecificOutput.additionalContext).toContain(rule.id.slice(0, 8));
    expect(tip.id).not.toBe(oldConcept.id);
  });

  it("Bash: an event recognizer puts the concept in play and only `run`-trigger memories speak", () => {
    const concept = open(root).remember({
      kind: "entity",
      body: "go-tests",
      recognizers: [{ type: "event", tool: "Bash", command: "^go test" }],
    }).node;
    const edits = open(root).remember({ kind: "value", body: "Default triggers rule.", concepts: [concept.id] }).node;
    const runs = open(root).remember({ kind: "value", body: "Run-time rule.", concepts: [concept.id], triggers: ["run"] }).node;
    const bash = (command: string) => ({ session_id: "s1", cwd: root, tool_name: "Bash", tool_input: { command } });

    expect(runPostToolUseHook(root, bash("ls -la")).output).toBeNull();
    const text = runPostToolUseHook(root, bash("go test ./game/...")).output!.hookSpecificOutput.additionalContext;
    expect(text).toContain(runs.id.slice(0, 8));
    expect(text).not.toContain(edits.id.slice(0, 8));
    expect(text).toContain("[[go-tests]] (matched Bash: go test ./game/...)");
  });

  it("symbol recognizers are scoped to the edit's own region", () => {
    const concept = open(root).remember({ kind: "entity", body: "ledger", recognizers: [{ type: "symbol", name: "^Ledger$", kind: "class" }] }).node;
    makeRule(concept.id);

    // Editing charge() — outside class Ledger — is not Ledger work.
    expect(runPostToolUseHook(root, edit("src/billing.ts", { old_string: "return 1;", new_string: "return 1;" })).output).toBeNull();
    // Editing inside Ledger.post is.
    const inside = runPostToolUseHook(root, { ...edit("src/billing.ts", { old_string: "return 9;", new_string: "return 2;" }), session_id: "s2" });
    expect(inside.output!.hookSpecificOutput.additionalContext).toContain("matched Ledger in src/billing.ts");
  });

  it("ignores an edit outside the repo and non-edit tools; honors NOCETTA_PUSH_OFF", () => {
    makeRule(makeConcept().id);
    expect(runPostToolUseHook(root, { ...edit("test/a.test.ts"), tool_input: { file_path: "/etc/passwd" } }).output).toBeNull();
    expect(runPostToolUseHook(root, { ...edit("test/a.test.ts"), tool_name: "Read" }).output).toBeNull();
    expect(readRecallLog(root).filter((e) => e.kind === "touch")).toEqual([]);

    process.env.NOCETTA_PUSH_OFF = "1";
    try {
      expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).toBeNull();
    } finally {
      delete process.env.NOCETTA_PUSH_OFF;
    }
  });

  it("reads NotebookEdit's notebook_path", () => {
    writeFileSync(join(root, "n.ipynb"), "{}"); // a concept must match a file at creation
    const concept = open(root).remember({ kind: "entity", body: "notebooks", recognizers: [{ type: "path", pattern: "**/*.ipynb" }] }).node;
    makeRule(concept.id);
    const nb = runPostToolUseHook(root, { session_id: "s1", cwd: root, tool_name: "NotebookEdit", tool_input: { notebook_path: join(root, "n.ipynb") } });
    expect(nb.output).not.toBeNull();
  });
});

describe("enclosingSymbolNames", () => {
  it("returns every symbol enclosing the edit's text — the method and its class", () => {
    expect(enclosingSymbolNames("src/billing.ts", BILLING, ["return 2;"]).sort()).toEqual(["Ledger", "post"]);
    expect(enclosingSymbolNames("src/billing.ts", BILLING, ["return 1;"])).toEqual(["charge"]);
  });

  it("best-effort: needle not found, non-code file, or unparseable input yields none", () => {
    expect(enclosingSymbolNames("src/billing.ts", BILLING, ["absent"])).toEqual([]);
    expect(enclosingSymbolNames("README.md", "# Hi\n", ["Hi"])).toEqual([]);
    expect(enclosingSymbolNames("src/billing.ts", BILLING, [])).toEqual([]);
  });
});

describe("SubagentStart hook (brief recorded by PreToolUse on Agent)", () => {
  // Hook times run after the memories' validFrom (written at real "now"), so
  // the spawn is stamped a few seconds into the future, never the past.
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const T0 = at(1000);
  const T1 = at(4000);
  // Each spawn is its own Agent call: the first is toolu_1, the next toolu_2, ...
  let calls = 0;
  beforeEach(() => {
    calls = 0;
  });
  const spawn = (prompt: string, extra: Record<string, unknown> = {}, at = T0) =>
    runPreToolUseHook(
      root,
      { session_id: "s1", cwd: root, tool_name: "Agent", tool_use_id: `toolu_${++calls}`, tool_input: { prompt, subagent_type: "general-purpose", ...extra } },
      at,
    );
  // Agent definitions are read from the fixture only, never the developer's ~/.claude/agents.
  const dirs = () => [join(root, ".claude", "agents")];
  const start = (agent_id = "agent-1", agent_type = "general-purpose", at = T1) =>
    runSubagentStartHook(root, { session_id: "s1", agent_id, agent_type, cwd: root }, at, dirs()).output;

  it("injects a delegate-trigger rule for the files the Agent call's brief named, keyed to the subagent", () => {
    const rule = makeRule(makeConcept().id);
    spawn("Please add a case to test/a.test.ts for the new flow.");
    const output = start();
    expect(output!.hookSpecificOutput.hookEventName).toBe("SubagentStart");
    expect(output!.hookSpecificOutput.additionalContext).toContain(`id ${rule.id.slice(0, 8)}`);
    expect(output!.hookSpecificOutput.additionalContext).toContain("matched test/a.test.ts");
    expect(readRecallLog(root).find((e) => e.kind === "inject")).toMatchObject({ agent: "agent-1", source: "concept" });
  });

  it("records only the files the brief names, never the prompt text", () => {
    spawn("secret plan: touch test/a.test.ts");
    const brief = readRecallLog(root).find((e) => e.kind === "brief")!;
    expect(brief).toMatchObject({ session: "s1", brief: "toolu_1", agentType: "general-purpose", paths: ["test/a.test.ts"] });
    expect(JSON.stringify(brief)).not.toContain("secret");
  });

  it("the main session having seen the rule does not suppress it for the subagent (the bug being fixed)", () => {
    makeRule(makeConcept().id);
    expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).not.toBeNull();
    spawn("edit test/a.test.ts");
    expect(start()).not.toBeNull();
  });

  it("a brief is claimed once: a resume or a sibling of the same type finds nothing", () => {
    makeRule(makeConcept().id);
    spawn("edit test/a.test.ts");
    expect(start("agent-1")).not.toBeNull();
    expect(start("agent-1")).toBeNull(); // resume
    expect(start("agent-2")).toBeNull(); // sibling, no brief of its own
  });

  it("parallel spawns of one type are claimed in spawn order", () => {
    const rule = makeRule(makeConcept().id);
    spawn("look at src/billing.ts");
    runPreToolUseHook(
      root,
      { session_id: "s1", cwd: root, tool_name: "Agent", tool_use_id: "toolu_2", tool_input: { prompt: "edit test/a.test.ts" } },
      at(2000),
    );
    expect(start("agent-1")).toBeNull(); // took the billing brief — no concept there
    expect(start("agent-2")!.hookSpecificOutput.additionalContext).toContain(rule.id.slice(0, 8));
  });

  it("matches on agent type: an Explore subagent never claims a general-purpose brief", () => {
    makeRule(makeConcept().id);
    spawn("edit test/a.test.ts");
    expect(start("agent-x", "Explore")).toBeNull();
    expect(start("agent-1", "general-purpose")).not.toBeNull();
  });

  it("a read-only subagent (Explore, Plan) gets no delegate rules, but still claims its brief", () => {
    makeRule(makeConcept().id);
    spawn("map how test/a.test.ts is structured", { subagent_type: "Explore" });
    spawn("edit test/a.test.ts", {}, at(2000));
    expect(start("agent-x", "Explore")).toBeNull();
    expect(readRecallLog(root).filter((e) => e.kind === "claim").map((e) => e.agent)).toEqual(["agent-x"]);
    expect(readRecallLog(root).filter((e) => e.kind === "inject")).toEqual([]);
    expect(start("agent-1", "general-purpose")).not.toBeNull(); // the editor's own brief still delivers
  });

  it("a custom agent defined without edit tools is read-only; one with them is not", () => {
    makeRule(makeConcept().id);
    mkdirSync(join(root, ".claude", "agents"), { recursive: true });
    writeFileSync(join(root, ".claude", "agents", "auditor.md"), "---\nname: auditor\ntools: Read, Grep, Bash(git:*)\n---\nAudit.\n");
    writeFileSync(join(root, ".claude", "agents", "fixer.md"), "---\nname: fixer\ntools: [Read, Edit]\n---\nFix.\n");
    spawn("audit test/a.test.ts", { subagent_type: "auditor" });
    spawn("fix test/a.test.ts", { subagent_type: "fixer" }, at(2000));
    expect(start("agent-a", "auditor")).toBeNull();
    expect(start("agent-f", "fixer")).not.toBeNull();
  });

  it("an Agent call that names no subagent_type is matched as general-purpose", () => {
    makeRule(makeConcept().id);
    runPreToolUseHook(root, { session_id: "s1", cwd: root, tool_name: "Agent", tool_use_id: "toolu_3", tool_input: { prompt: "edit test/a.test.ts" } }, T0);
    expect(start("agent-1", "general-purpose")).not.toBeNull();
  });

  it("a stale brief (its spawn never came) is not handed to a later subagent", () => {
    makeRule(makeConcept().id);
    spawn("edit test/a.test.ts");
    const late = new Date(new Date(T0).getTime() + BRIEF_TTL_MS + 1000).toISOString();
    expect(start("agent-1", "general-purpose", late)).toBeNull();
  });

  it("only memories whose triggers include delegate speak", () => {
    const concept = makeConcept();
    open(root).remember({ kind: "value", body: "Edit-only rule.", concepts: [concept.id], triggers: ["edit"] });
    spawn("see test/a.test.ts");
    expect(start()).toBeNull();
  });

  it("records nothing for non-Agent tools, a brief naming no files, or a call without session or tool_use_id", () => {
    runPreToolUseHook(root, { session_id: "s1", cwd: root, tool_name: "Bash", tool_use_id: "t", tool_input: { prompt: "test/a.test.ts" } });
    spawn("refactor the tests");
    runPreToolUseHook(root, { cwd: root, tool_name: "Agent", tool_use_id: "t", tool_input: { prompt: "edit test/a.test.ts" } });
    runPreToolUseHook(root, { session_id: "s1", cwd: root, tool_name: "Agent", tool_input: { prompt: "edit test/a.test.ts" } });
    expect(readRecallLog(root).filter((e) => e.kind === "brief")).toEqual([]);
  });

  it("is silent without a session or an agent id", () => {
    makeRule(makeConcept().id);
    spawn("edit test/a.test.ts");
    expect(runSubagentStartHook(root, { agent_id: "a", agent_type: "general-purpose", cwd: root }, T1).output).toBeNull();
    expect(runSubagentStartHook(root, { session_id: "s1", agent_type: "general-purpose", cwd: root }, T1).output).toBeNull();
  });
});
