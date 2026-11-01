---
id: f291bd11-4bff-41ab-9c67-5c7e003ad8a2
summary: Reasonix native extension surface — now EMPIRICALLY VERIFIED on the local CLI v2.56.0 (2026-10-31 spike, linked install…
scope: global
anchors: []
edges:
  - type: supersedes
    target: 5305c64d-706f-452c-998f-4d64a656206b
validFrom: '2026-11-01T00:00:05.124Z'
validTo: null
txnTime: '2026-11-01T00:00:05.124Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: lore-fact
---

Reasonix native extension surface — now EMPIRICALLY VERIFIED on the local CLI v2.56.0 (2026-10-31 spike, linked install of the nocetta repo): a native `reasonix-plugin.json` (`apiVersion: "reasonix.io/plugin/v2"`) with hooks and inline mcpServers parses with compatibility "full"; Stop and SubagentStop register as active with no partial-compat warnings (the Claude-compat layer's Stop skip is import-layer conservatism only). **`sessionId` IS present on every hook payload** (camelCase; the docs only promise "at least event and cwd") — the session-correlation risk is closed. Payloads: SessionStart `{event, sessionId, cwd, source}`, UserPromptSubmit adds `prompt`, PreToolUse/PostToolUse add `toolName`+`toolArgs` (+`toolResult` string on Post), Stop `{event, sessionId, cwd, lastAssistantText, turn}`, SessionEnd bare. Tool vocabulary is reasonix-native snake_case (`bash`, `read_file`, `edit_file`, `write_file`, `task`) and toolArgs use reasonix arg names (`path`, NOT Claude's `file_path`) — matchers and the normalizer must use these. Shell-form hooks (`command` string + `"shell": "bash"`) launch fine and `${REASONIX_PLUGIN_ROOT}` expands inside them; exec form (command+args) with bare `node` FAILED to launch. Reasonix fails CLOSED: a blocking-event hook (UserPromptSubmit/PreToolUse) that cannot launch stops the whole turn. Inline manifest mcpServers works (`source: plugin_package`, effective) and reasonix injects REASONIX_PLUGIN_ROOT/NAME/VERSION, REASONIX_WORKSPACE_ROOT, CLAUDE_PLUGIN_ROOT, CLAUDE_PROJECT_DIR as env vars into the server process; same-name MCP entries dedupe against claude_user imports (He's ~/.claude.json already registers a nocetta server, which shadows the plugin's). `command: "node"` in mcpServers draws a doctor warning (not on static PATH for GUI launches). **Two real gaps: SubagentStop registers but does NOT fire on CLI v2.56.0 for `task` delegation (subagent completed, hook never ran), and there is no SubagentStart event** — subagent-scoped citation acks and concept-routed subagent recall are best-effort/lost on reasonix; main-line Stop citation is intact. Sidecar runtime (Go SDK only) unchanged.
