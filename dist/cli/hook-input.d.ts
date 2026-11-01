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
/** Renames a Reasonix hook payload into the Claude spellings, or returns the
 * payload untouched when it is not one. Never throws, never drops fields the
 * hooks did not declare — unknown keys pass through for the casts to ignore. */
export declare function normalizeHookPayload(payload: Record<string, unknown>): Record<string, unknown>;
