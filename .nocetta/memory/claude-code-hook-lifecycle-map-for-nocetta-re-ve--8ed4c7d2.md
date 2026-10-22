---
id: 8ed4c7d2-e982-4b13-884b-3983ef723c0a
summary: Claude Code hook-lifecycle map for nocetta, re-verified verbatim against the hooks docs (code.claude.com/docs/en/hooks,…
scope: global
anchors: []
edges:
  - type: supersedes
    target: 5970a7bc-0989-400e-a710-5948897095e8
validFrom: '2026-10-22T21:06:10.355Z'
validTo: null
txnTime: '2026-10-22T21:06:10.355Z'
authority: invariant
overrideReason: null
retiredReason: null
version: 1
kind: value
---

Claude Code hook-lifecycle map for nocetta, re-verified verbatim against the hooks docs (code.claude.com/docs/en/hooks, 2026-10-22). It replaces the 2026-09-10 map, whose key finding, "PreToolUse cannot inject", is no longer true. The ratified ranking and the cooperative invariant still stand.

**Why:** the injection constraint decides which hook does what, and it changed:
- **PreToolUse** can return `additionalContext`, but it lands "next to the tool result", after the tool has run. For an Agent call that means in the parent, after the subagent finishes. `updatedInput` replaces the whole input, and `permissionDecision: "allow"` skips the user's permission prompt.
- **PostToolUse** `additionalContext` also lands next to the result.
- **SubagentStart** `additionalContext` goes "into the subagent's context at the start of its conversation, before its first prompt". Its input has only the common fields plus `agent_id`/`agent_type`, with no prompt.
- **Stop/SubagentStop** carry `last_assistant_message` and transcript paths, but no list of tool calls. The old Stop hook's `turn_tool_calls` never existed, so it credited nothing until db51625's follow-up.
- **Tool hooks fire inside subagents**, with `agent_id`/`agent_type` in their input.

**How to apply:** status of the ranked integrations:
1. Stop citation is built. It now reads PostToolUse `touch` events, and SubagentStop shares it.
2. PostToolUse concept/anchor push is built (db51625).
3. The delegate path is PreToolUse(matcher `Agent`), recording which files the brief names, as a pure side effect. SubagentStart then claims that brief by agent type and injects.
4. UserPromptSubmit keyword push is built.
5. SessionStart dirty-count injection is not built yet.

Rejected: a PreToolUse hard-block, and rewriting an Agent brief via `updatedInput`. Both force rather than inform, and "allow" would bypass permission prompts. All hooks ship as `nocetta hook <event>` CLI subcommands wired in hooks/hooks.json, off the six-tool cap. Relates to [[the-recall-value-ledger-2x2]] and [[the-mcp-tool-surface-is-capped-at-six-tools]].
