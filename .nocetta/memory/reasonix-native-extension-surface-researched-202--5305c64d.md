---
id: 5305c64d-706f-452c-998f-4d64a656206b
summary: Reasonix native v2 has Stop/SubagentStop hooks inline in manifest; payloads reasonix-shaped; session_id unconfirmed
scope: global
anchors: []
edges:
  - type: superseded-by
    target: f291bd11-4bff-41ab-9c67-5c7e003ad8a2
validFrom: '2026-10-31T23:48:16.160Z'
validTo: '2026-11-01T00:00:05.124Z'
txnTime: '2026-10-31T23:48:16.160Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: lore-fact
---

Reasonix native extension surface (researched 2026-10-31 for making nocetta first-class there): reasonix-plugin.json native Manifest v2 declares hooks and mcpServers INLINE in the manifest (no .mcp.json file needed — inverts the Claude Code constraint in [[50a51f72]]); hooks/hooks.json is NOT implicitly imported for native v2. Native shell-command hook events (per docs/DESKTOP_HOOKS.zh-CN.md): PreToolUse, PostToolUse, UserPromptSubmit, Stop, PostLLMCall, SessionStart, SessionEnd, SubagentStop, Notification, PreCompact. So Stop and SubagentStop DO exist natively (non-blocking only) — the Claude-compat layer's Stop/SubagentStop skip is a blocking-semantics conservatism, not an upstream blocker for a native manifest. No SubagentStart event exists. PreToolUse/PostToolUse take an anchored-regex `match` on reasonix's own tool names. Payloads are reasonix-shaped, NOT Claude-shaped: `event`, `cwd`, `toolName`, `toolArgs`, `toolResult`, `prompt`, `turn`, `lastAssistantText`, `trigger`; no transcript path anywhere. The docs do not confirm a session identifier in the payload ("at least event and cwd") — THE gating unknown, since all nocetta hooks correlate by session_id. Mitigating fact: nocetta's hooks read only session_id/agent_id/agent_type/cwd/tool_name/tool_input/prompt slices — no hook reads the transcript (stop-hook attribution is purely structural via the recall log), so the port is a stdin field-rename normalizer plus the session-id question, not a transcript rework. Sidecar runtime (17 intercept points incl. provider.response, session.end, agent.before_start, compaction.prepare/complete) has only a Go SDK; protocol is JSON-RPC 2.0 NDJSON over stdio, hand-rollable in TS. No turn-end point exists in the sidecar list either.
