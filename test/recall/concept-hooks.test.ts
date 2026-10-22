import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { open } from "../../src/facade/open.js";
import { readRecallLog } from "../../src/recall/log.js";
import { enclosingSymbolNames, runPostToolUseHook } from "../../src/recall/post-tool-use-hook.js";
import { briefOf, runSubagentStartHook } from "../../src/recall/subagent-start-hook.js";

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

describe("SubagentStart hook", () => {
  it("injects a delegate-trigger rule for the files the brief names, keyed to the subagent", () => {
    const rule = makeRule(makeConcept().id);
    const { output } = runSubagentStartHook(root, {
      session_id: "s1",
      agent_id: "agent-1",
      agent_type: "general-purpose",
      cwd: root,
      prompt: "Please add a case to test/a.test.ts for the new flow.",
    });
    expect(output!.hookSpecificOutput.hookEventName).toBe("SubagentStart");
    expect(output!.hookSpecificOutput.additionalContext).toContain(`id ${rule.id.slice(0, 8)}`);
    expect(output!.hookSpecificOutput.additionalContext).toContain("matched test/a.test.ts");
    expect(readRecallLog(root).find((e) => e.kind === "inject")).toMatchObject({ agent: "agent-1", source: "concept" });
  });

  it("the main session having seen the rule does not suppress it for the subagent (the bug being fixed)", () => {
    makeRule(makeConcept().id);
    expect(runPostToolUseHook(root, edit("test/a.test.ts")).output).not.toBeNull();
    const sub = runSubagentStartHook(root, { session_id: "s1", agent_id: "agent-1", cwd: root, prompt: "edit test/a.test.ts" });
    expect(sub.output).not.toBeNull();
    // ...and a second start of the same agent id is deduped.
    expect(runSubagentStartHook(root, { session_id: "s1", agent_id: "agent-1", cwd: root, prompt: "edit test/a.test.ts" }).output).toBeNull();
  });

  it("only memories whose triggers include delegate speak", () => {
    const concept = makeConcept();
    open(root).remember({ kind: "value", body: "Edit-only rule.", concepts: [concept.id], triggers: ["edit"] });
    expect(runSubagentStartHook(root, { session_id: "s1", agent_id: "a", cwd: root, prompt: "see test/a.test.ts" }).output).toBeNull();
  });

  it("is silent without a brief, without paths in it, or without a session", () => {
    makeRule(makeConcept().id);
    expect(runSubagentStartHook(root, { session_id: "s1", agent_id: "a", cwd: root }).output).toBeNull();
    expect(runSubagentStartHook(root, { session_id: "s1", agent_id: "a", cwd: root, prompt: "refactor the tests" }).output).toBeNull();
    expect(runSubagentStartHook(root, { agent_id: "a", cwd: root, prompt: "edit test/a.test.ts" }).output).toBeNull();
  });

  it("reads the brief defensively from prompt, tool_input.prompt, or task", () => {
    expect(briefOf({ prompt: "p" })).toBe("p");
    expect(briefOf({ tool_input: { prompt: "t" } })).toBe("t");
    expect(briefOf({ task: "k" })).toBe("k");
    expect(briefOf({ prompt: "  ", task: "k" })).toBe("k");
    expect(briefOf({ prompt: 5 as unknown as string })).toBeNull();
    expect(briefOf({})).toBeNull();
  });
});
