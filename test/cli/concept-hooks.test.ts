import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { open } from "../../src/facade/open.js";

/**
 * The new hook subcommands as Claude Code invokes them: a real child process,
 * JSON piped to stdin, stdout read back. Spawned (not runCli in-process) for
 * the same reason as the user-prompt-submit tests — hookCommand reads fd 0.
 * dist must be built; skipped when it isn't.
 */

const distCli = fileURLToPath(new URL("../../dist/cli/cli.js", import.meta.url));
const hooksJson = fileURLToPath(new URL("../../hooks/hooks.json", import.meta.url));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nocetta-cli-concept-hooks-"));
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test", "a.test.ts"), "export function t() {}\n");
  const nc = open(root);
  const concept = nc.remember({ kind: "entity", body: "test-suite", recognizers: [{ type: "path", pattern: "test/**/*.test.ts" }] }).node;
  nc.remember({ kind: "value", body: "Tests pin intended behavior, never current behavior.", concepts: [concept.id], authority: "invariant" });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(sub: string, stdin: string, env: Record<string, string> = {}): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [distCli, "hook", sub, "--root", root], {
      input: stdin,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string };
    return { code: e.status ?? 1, out: e.stdout ?? "" };
  }
}

const editPayload = (file: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    session_id: "s1",
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: join(root, file), old_string: "a", new_string: "b" },
    ...extra,
  });

describe("nocetta hook post-tool-use", () => {
  it("prints PostToolUse additionalContext for an edit that puts a concept in play", () => {
    if (!existsSync(distCli)) return;
    const { code, out } = run("post-tool-use", editPayload("test/a.test.ts"));
    expect(code).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(parsed.hookSpecificOutput.additionalContext).toMatch(/^nocetta: a current rule for \[\[test-suite\]\] \(matched test\/a\.test\.ts\)/);
  });

  it("is silent (empty stdout, exit 0) when no concept matches, and for the repeat", () => {
    if (!existsSync(distCli)) return;
    mkdirSync(join(root, "src"));
    expect(run("post-tool-use", editPayload("src/x.ts")).out).toBe("");
    expect(run("post-tool-use", editPayload("test/a.test.ts")).out).not.toBe("");
    expect(run("post-tool-use", editPayload("test/a.test.ts")).out).toBe(""); // deduped
    // ...but the same file inside a subagent is a fresh context
    expect(run("post-tool-use", editPayload("test/a.test.ts", { agent_id: "agent-1", agent_type: "general-purpose" })).out).not.toBe("");
  });

  it("fails open on bad, empty, or non-object stdin", () => {
    if (!existsSync(distCli)) return;
    for (const stdin of ["{ not json", "", "null", "[1,2]", '"text"']) {
      expect(run("post-tool-use", stdin)).toEqual({ code: 0, out: "" });
      expect(run("subagent-start", stdin)).toEqual({ code: 0, out: "" });
    }
  });

  it("fails open when the store is unreadable as a directory", () => {
    if (!existsSync(distCli)) return;
    writeFileSync(join(root, "blocked"), "a file, not a repo");
    const { code, out } = (() => {
      try {
        const o = execFileSync(process.execPath, [distCli, "hook", "post-tool-use", "--root", join(root, "blocked")], { input: editPayload("test/a.test.ts"), encoding: "utf8" });
        return { code: 0, out: o };
      } catch (err) {
        return { code: (err as { status?: number }).status ?? 1, out: "" };
      }
    })();
    expect(code).toBe(0);
    expect(out).toBe("");
  });
});

describe("nocetta hook pre-tool-use + subagent-start", () => {
  it("records the Agent call's brief silently, then SubagentStart injects for the files it named", () => {
    if (!existsSync(distCli)) return;
    const pre = run(
      "pre-tool-use",
      JSON.stringify({
        session_id: "s1",
        cwd: root,
        hook_event_name: "PreToolUse",
        tool_name: "Agent",
        tool_use_id: "toolu_1",
        tool_input: { prompt: "Add coverage in test/a.test.ts", description: "add coverage", subagent_type: "general-purpose" },
      }),
    );
    expect(pre).toEqual({ code: 0, out: "" }); // never a permission decision or context
    const stdin = JSON.stringify({ session_id: "s1", cwd: root, hook_event_name: "SubagentStart", agent_id: "agent-1", agent_type: "general-purpose" });
    const { code, out } = run("subagent-start", stdin);
    expect(code).toBe(0);
    expect(JSON.parse(out).hookSpecificOutput).toMatchObject({ hookEventName: "SubagentStart" });
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain("[[test-suite]]");
  });
});

describe("NOCETTA_HOOK_DEBUG", () => {
  const debugFile = () => join(root, ".nocetta", "hook-debug.jsonl");

  it("captures every hook's raw stdin when set, git-ignored; writes nothing when unset", () => {
    if (!existsSync(distCli)) return;
    run("post-tool-use", editPayload("test/a.test.ts"));
    run("stop", "{}");
    expect(existsSync(debugFile())).toBe(false);

    run("subagent-start", JSON.stringify({ agent_id: "a", cwd: root, prompt: "x" }), { NOCETTA_HOOK_DEBUG: "1" });
    run("stop", "{ torn", { NOCETTA_HOOK_DEBUG: "1" });
    const lines = readFileSync(debugFile(), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.hook)).toEqual(["subagent-start", "stop"]);
    expect(lines[0].input).toMatchObject({ agent_id: "a", prompt: "x" });
    expect(lines[1].input).toBe("{ torn");
    expect(readFileSync(join(root, ".nocetta", ".gitignore"), "utf8").split("\n")).toContain("hook-debug.jsonl");
  });
});

describe("hook CLI", () => {
  it("lists the new hooks in the unknown-hook error", () => {
    if (!existsSync(distCli)) return;
    const { code, out } = run("nonsense", "{}");
    expect(code).toBe(1);
    expect(out).toContain("supported: stop, user-prompt-submit, pre-compact, post-tool-use, pre-tool-use, subagent-start");
  });
});

describe("worklist/check: recognizer drift", () => {
  it("renders a drifted concept and trips the --strict gate, but not the plain check", async () => {
    const { runCli } = await import("../../src/cli/cli.js");
    rmSync(join(root, "test"), { recursive: true });
    mkdirSync(join(root, "elsewhere"));
    writeFileSync(join(root, "elsewhere", "x.ts"), "export {};\n");

    const wl = await runCli(["worklist", "--root", root]);
    expect(wl.code).toBe(0);
    expect(wl.out).toMatch(/recognizer drift \(1\):\n  [0-9a-f]{8}  test-suite  recognizers match no files: path "test\/\*\*\/\*\.test\.ts"/);
    expect((await runCli(["check", "--root", root])).code).toBe(0);
    expect((await runCli(["check", "--strict", "--root", root])).code).toBe(1);
  });
});

describe("hooks/hooks.json wiring", () => {
  const hooks = JSON.parse(readFileSync(hooksJson, "utf8")).hooks as Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
  const commandOf = (event: string) => hooks[event]![0]!.hooks[0]!.command;

  it("PostToolUse fires on the edit tools and Bash", () => {
    expect(hooks.PostToolUse![0]!.matcher).toBe("Edit|Write|MultiEdit|NotebookEdit|Bash");
    expect(commandOf("PostToolUse")).toMatch(/cli\.js" hook post-tool-use$/);
  });

  it("PreToolUse records Agent briefs; SubagentStart pushes; SubagentStop reuses the stop hook", () => {
    expect(hooks.PreToolUse![0]!.matcher).toBe("Agent");
    expect(commandOf("PreToolUse")).toMatch(/hook pre-tool-use$/);
    expect(commandOf("SubagentStart")).toMatch(/hook subagent-start$/);
    expect(commandOf("SubagentStop")).toMatch(/hook stop$/);
  });

  it("the existing hooks are untouched", () => {
    expect(commandOf("Stop")).toMatch(/hook stop$/);
    expect(commandOf("UserPromptSubmit")).toMatch(/hook user-prompt-submit$/);
    expect(commandOf("PreCompact")).toMatch(/hook pre-compact$/);
    expect(hooks.SessionStart![0]!.matcher).toBe("compact");
  });
});
