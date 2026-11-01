/**
 * The stdin adapter between host harnesses and the hook door. Every hook reads
 * the Claude Code payload spellings; a Reasonix payload (camelCase, `event`,
 * `sessionId`) is renamed into them here — including tool vocabulary
 * (`edit_file` → `Edit`) and the file-tool argument name (`path` →
 * `file_path`) — so the hooks stay harness-agnostic and a new host costs one
 * mapping table, not a hook rewrite. Detection is the camelCase `sessionId`:
 * no Claude payload carries it, and anything unrecognized passes through to
 * the hooks' own defensive no-ops.
 */

const FIELD_ALIASES: Record<string, string> = {
  event: "hook_event_name",
  sessionId: "session_id",
  agentId: "agent_id",
  agentType: "agent_type",
  toolName: "tool_name",
  toolArgs: "tool_input",
};

/** Reasonix tool names → the Claude Code names the hooks branch on. */
const TOOL_ALIASES: Record<string, string> = {
  bash: "Bash",
  edit_file: "Edit",
  write_file: "Write",
  multi_edit: "MultiEdit",
  read_file: "Read",
  task: "Agent",
};

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** Renames a Reasonix hook payload into the Claude spellings, or returns the
 * payload untouched when it is not one. Never throws, never drops fields the
 * hooks did not declare — unknown keys pass through for the casts to ignore. */
export function normalizeHookPayload(payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof payload.sessionId !== "string") return payload;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    out[FIELD_ALIASES[key] ?? key] = value;
  }
  const tool = out.tool_name;
  if (typeof tool === "string") {
    const mapped = TOOL_ALIASES[tool] ?? tool;
    out.tool_name = mapped;
    if (FILE_TOOLS.has(mapped)) {
      const args = out.tool_input;
      if (typeof args === "object" && args !== null && !Array.isArray(args)) {
        const record = args as Record<string, unknown>;
        // Reasonix names the file `path`; the hooks read `file_path` (and
        // `notebook_path`). Both are kept — extra keys are inert.
        if (typeof record.path === "string" && record.file_path === undefined) {
          out.tool_input = { ...record, file_path: record.path };
        }
      }
    }
  }
  return out;
}
