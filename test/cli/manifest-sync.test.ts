import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The two plugin manifests are one wiring expressed twice — Claude Code's
 * hooks/hooks.json and Reasonix's reasonix-plugin.json over the same CLI
 * subcommands. Nothing generates them (a generator would outgrow the five
 * shared events fast), so this file is the drift guard: the event →
 * subcommand table is declared here once, and both manifests must agree with
 * it, each in its host's own dialect. The per-host-only events (the
 * subagent-brief pair and the compact-resume SessionStart have no Reasonix
 * counterpart; Reasonix has no SessionStart workaround to match) are pinned
 * to the manifest that owns them.
 */

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const readJson = (path: string): unknown => JSON.parse(readFileSync(`${repoRoot}/${path}`, "utf8"));

const claudeHooks = (
  readJson("hooks/hooks.json") as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> }
).hooks;
const reasonix = readJson("reasonix-plugin.json") as {
  version: string;
  apiVersion: string;
  hooks: Record<string, Array<{ command: string; shell?: string; match?: string }>>;
  mcpServers: Record<string, { command: string; args: string[] }>;
};
const claudePlugin = readJson(".claude-plugin/plugin.json") as { version: string; mcpServers: string };
const pkg = readJson("package.json") as { version: string };

/** The wiring both hosts must agree on. */
const SHARED: Record<string, string> = {
  Stop: "stop",
  SubagentStop: "stop",
  UserPromptSubmit: "user-prompt-submit",
  PreCompact: "pre-compact",
  PostToolUse: "post-tool-use",
};

const CLAUDE_ONLY: Record<string, string> = {
  PreToolUse: "pre-tool-use",
  SubagentStart: "subagent-start",
  SessionStart: "pre-compact", // the compact-resume marker, matcher "compact"
};

const subcommandOf = (command: string): string => /cli\.js"\s+hook\s+([a-z-]+)/.exec(command)?.[1] ?? "";

describe("manifest sync", () => {
  it("both manifests wire every shared event to the same CLI subcommand", () => {
    for (const [event, sub] of Object.entries(SHARED)) {
      expect(claudeHooks[event], `Claude ${event}`).toBeDefined();
      expect(reasonix.hooks[event], `Reasonix ${event}`).toBeDefined();
      expect(subcommandOf(claudeHooks[event]![0]!.hooks[0]!.command), `Claude ${event}`).toBe(sub);
      expect(subcommandOf(reasonix.hooks[event]![0]!.command), `Reasonix ${event}`).toBe(sub);
    }
  });

  it("host-only events stay in their own manifest", () => {
    for (const [event, sub] of Object.entries(CLAUDE_ONLY)) {
      expect(subcommandOf(claudeHooks[event]![0]!.hooks[0]!.command), `Claude ${event}`).toBe(sub);
      expect(reasonix.hooks[event], `Reasonix must not declare ${event}`).toBeUndefined();
    }
    expect(claudeHooks.SessionStart![0]!.matcher).toBe("compact");
  });

  it("reasonix hooks are shell-form commands over the plugin root", () => {
    for (const [event, entries] of Object.entries(reasonix.hooks)) {
      for (const entry of entries) {
        expect(entry.shell, `${event} shell`).toBe("bash");
        expect(entry.command, `${event} command`).toContain("${REASONIX_PLUGIN_ROOT}/dist/cli/cli.js");
      }
    }
  });

  it("PostToolUse matches writer tools on both hosts, each in tool vocabulary", () => {
    expect(claudeHooks.PostToolUse![0]!.matcher).toContain("Edit");
    expect(reasonix.hooks.PostToolUse![0]!.match).toContain("edit_file");
  });

  it("both MCP wirings point at the same server entrypoint", () => {
    expect(claudePlugin.mcpServers).toBe("./nocetta.mcp.json");
    expect(reasonix.mcpServers.nocetta!.args).toEqual(["${REASONIX_PLUGIN_ROOT}/dist/mcp/server.js"]);
    expect(reasonix.apiVersion).toBe("reasonix.io/plugin/v2");
  });

  it("manifest versions do not drift from the package", () => {
    expect(claudePlugin.version).toBe(pkg.version);
    expect(reasonix.version).toBe(pkg.version);
  });
});
