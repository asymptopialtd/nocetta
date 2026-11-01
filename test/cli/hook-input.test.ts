import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { normalizeHookPayload } from "../../src/cli/hook-input.js";
import { open } from "../../src/facade/open.js";
import { appendRecall, readRecallLog } from "../../src/recall/index.js";

/**
 * The Reasonix stdin adapter: unit tests pin the rename table against the
 * payload shapes captured live from Reasonix CLI v2.56.0 (see
 * reasonix-plugin.json), and the spawned half runs a Reasonix-shaped payload
 * through the real dist CLI to prove the chain — rename → hook — end to end,
 * the same way concept-hooks.test.ts drives the Claude shapes. dist must be
 * built; the spawned tests skip when it isn't.
 */

const distCli = fileURLToPath(new URL("../../dist/cli/cli.js", import.meta.url));

/** Verbatim Reasonix payload spellings (field order as delivered). */
const reasonixStop = {
  event: "Stop",
  sessionId: "20261031-235831.970265000-deepseek-flash",
  cwd: "/repo",
  lastAssistantText: "done",
  turn: 1,
};

const reasonixPostEdit = {
  event: "PostToolUse",
  sessionId: "20261031-235556.926134000-deepseek-flash",
  cwd: "/repo",
  toolName: "edit_file",
  // Reasonix delivers repo-relative paths (spike: {"path": "package.json"}).
  toolArgs: { path: "test/a.test.ts", old_string: "a", new_string: "b" },
};

describe("normalizeHookPayload", () => {
  it("passes a Claude payload through untouched (no camelCase sessionId)", () => {
    const claude = {
      session_id: "s1",
      hook_event_name: "Stop",
      tool_name: "Edit",
      tool_input: { file_path: "/repo/f.ts" },
    };
    expect(normalizeHookPayload(claude)).toBe(claude);
  });

  it("renames the Reasonix Stop payload into the Claude spellings", () => {
    expect(normalizeHookPayload({ ...reasonixStop })).toEqual({
      hook_event_name: "Stop",
      session_id: reasonixStop.sessionId,
      cwd: "/repo",
      lastAssistantText: "done",
      turn: 1,
    });
  });

  it("renames tool vocabulary and the file-tool argument name", () => {
    const out = normalizeHookPayload({ ...reasonixPostEdit });
    expect(out.tool_name).toBe("Edit");
    const args = out.tool_input as Record<string, unknown>;
    expect(args.file_path).toBe(reasonixPostEdit.toolArgs.path);
    expect(args.path).toBe(reasonixPostEdit.toolArgs.path); // kept; extra keys are inert
    expect(args.new_string).toBe("b");
  });

  it("maps bash and read_file, and leaves non-file tool args alone", () => {
    const bash = normalizeHookPayload({ sessionId: "s", toolName: "bash", toolArgs: { command: "ls" } });
    expect(bash.tool_name).toBe("Bash");
    expect(bash.tool_input).toEqual({ command: "ls" });
    const read = normalizeHookPayload({ sessionId: "s", toolName: "read_file", toolArgs: { path: "p" } });
    expect(read.tool_name).toBe("Read");
    expect((read.tool_input as Record<string, unknown>).file_path).toBeUndefined(); // Read is not a file tool
  });

  it("does not clobber an existing file_path, and passes unknown tools through", () => {
    const both = normalizeHookPayload({ sessionId: "s", toolName: "edit_file", toolArgs: { path: "a", file_path: "b" } });
    expect((both.tool_input as Record<string, unknown>).file_path).toBe("b");
    const unknown = normalizeHookPayload({ sessionId: "s", toolName: "exo_thing", toolArgs: { path: "p" } });
    expect(unknown.tool_name).toBe("exo_thing");
  });
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nocetta-reasonix-hooks-"));
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test", "a.test.ts"), "export function t() {}\n");
  const nc = open(root);
  const concept = nc
    .remember({ kind: "entity", body: "test-suite", recognizers: [{ type: "path", pattern: "test/**/*.test.ts" }] })
    .node;
  nc.remember({ kind: "value", body: "Tests pin intended behavior, never current behavior.", concepts: [concept.id], authority: "invariant" });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(sub: string, stdin: string): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [distCli, "hook", sub, "--root", root], { input: stdin, encoding: "utf8" });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string };
    return { code: e.status ?? 1, out: e.stdout ?? "" };
  }
}

const asReasonix = (payload: Record<string, unknown>): string => JSON.stringify({ ...payload, cwd: root, sessionId: "s-rx-1" });

describe("reasonix-shaped payloads through the real hook CLI", () => {
  it("post-tool-use edit_file pushes the concept and logs the touch under the reasonix session", () => {
    if (!existsSync(distCli)) return;
    const { code, out } = run("post-tool-use", asReasonix(reasonixPostEdit));
    expect(code).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(parsed.hookSpecificOutput.additionalContext).toMatch(/^nocetta: a current rule for \[\[test-suite\]\]/);
    const touches = readRecallLog(root).filter((e) => e.kind === "touch" && e.session === "s-rx-1");
    expect(touches).toHaveLength(1);
    expect(touches[0]!.paths).toEqual(["test/a.test.ts"]);
  });

  it("stop credits a surfaced-then-edited memory from reasonix payloads alone", () => {
    if (!existsSync(distCli)) return;
    const nc = open(root);
    const { node } = nc.remember({ kind: "claim", body: "The hook log is append-only.", artifactPath: "test/a.test.ts", symbolName: "t" });
    // A memory_search surfacing logs a recall event; the reasonix PostToolUse
    // payload logs the touch; Stop must connect them with zero text matching.
    appendRecall(root, { t: new Date(Date.now() - 1000).toISOString(), kind: "recall", ids: [node.id] });
    run("post-tool-use", asReasonix(reasonixPostEdit));
    run("stop", asReasonix(reasonixStop));
    const acks = readRecallLog(root).filter((e) => e.kind === "ack");
    expect(acks).toHaveLength(1);
    expect(acks[0]!.ids).toContain(node.id);
  });

  it("fails open on malformed and non-reasonix stdin", () => {
    if (!existsSync(distCli)) return;
    for (const stdin of ["{ not json", "", JSON.stringify({ hook_event_name: "Stop", session_id: "s1" })]) {
      expect(run("stop", stdin)).toEqual({ code: 0, out: "" });
      expect(run("post-tool-use", stdin)).toEqual({ code: 0, out: "" });
    }
  });
});
