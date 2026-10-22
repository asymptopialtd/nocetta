import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isReadOnlyAgent } from "../../src/recall/agent-capabilities.js";

/**
 * Read-only detection decides whether a subagent gets delegate rules at all,
 * so its one hard requirement is conservatism: only a definite "no edit tool"
 * is read-only, and every unknown is treated as an agent that can edit.
 */

let base: string;
let project: string;
let user: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "nocetta-agents-"));
  project = join(base, "project");
  user = join(base, "user");
  mkdirSync(project);
  mkdirSync(user);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const define = (dir: string, file: string, front: string) => writeFileSync(join(dir, file), `---\n${front}\n---\nBody.\n`);

describe("isReadOnlyAgent", () => {
  it("knows the read-only built-ins and nothing else by name", () => {
    expect(isReadOnlyAgent("Explore", [project, user])).toBe(true);
    expect(isReadOnlyAgent("Plan", [project, user])).toBe(true);
    expect(isReadOnlyAgent("general-purpose", [project, user])).toBe(false);
    expect(isReadOnlyAgent("some-plugin:agent", [project, user])).toBe(false);
  });

  it("reads a custom agent's tools list, comma string or YAML list, ignoring permission patterns", () => {
    define(project, "a.md", "name: reader\ntools: Read, Grep, Glob, Bash(git:*)");
    define(project, "b.md", "name: writer\ntools:\n  - Read\n  - Write");
    define(project, "c.md", "name: notebooker\ntools: NotebookEdit");
    expect(isReadOnlyAgent("reader", [project])).toBe(true);
    expect(isReadOnlyAgent("writer", [project])).toBe(false);
    expect(isReadOnlyAgent("notebooker", [project])).toBe(false);
  });

  it("an agent with no tools list inherits everything, minus disallowedTools", () => {
    define(project, "a.md", "name: inherits");
    define(project, "b.md", "name: denied\ndisallowedTools: Edit, Write, MultiEdit, NotebookEdit");
    define(project, "c.md", "name: half-denied\ndisallowedTools: Write");
    expect(isReadOnlyAgent("inherits", [project])).toBe(false);
    expect(isReadOnlyAgent("denied", [project])).toBe(true);
    expect(isReadOnlyAgent("half-denied", [project])).toBe(false);
  });

  it("matches on the frontmatter name, not the file name, and the first directory wins", () => {
    define(project, "whatever.md", "name: scout\ntools: Read");
    define(user, "scout.md", "name: scout\ntools: Edit");
    expect(isReadOnlyAgent("scout", [project, user])).toBe(true);
    expect(isReadOnlyAgent("scout", [user, project])).toBe(false);
  });

  it("a custom definition overrides a built-in of the same name", () => {
    define(project, "explore.md", "name: Explore\ntools: Read, Edit");
    expect(isReadOnlyAgent("Explore", [project])).toBe(false);
  });

  it("treats missing directories and malformed definitions as unknown, never read-only", () => {
    writeFileSync(join(project, "broken.md"), "---\nname: [unclosed\n---\n");
    writeFileSync(join(project, "nofront.md"), "name: nofront\ntools: Read\n");
    expect(isReadOnlyAgent("broken", [project, join(base, "missing")])).toBe(false);
    expect(isReadOnlyAgent("nofront", [project])).toBe(false);
  });
});
