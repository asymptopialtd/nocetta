---
id: e0d6b826-aae2-4469-a075-a1be69440818
summary: 'Reasonix integration shipped: native manifest + stdin rename adapter, live-verified'
scope: global
anchors:
  - locator: src/cli/hook-input.ts › function normalizeHookPayload
    hash: 5ab963a9c35704e2065e7b71440ec7635dfe04edd97ae79f71aff13ca8929015
    artifactPath: src/cli/hook-input.ts
edges: []
validFrom: '2026-11-01T00:18:46.982Z'
validTo: null
txnTime: '2026-11-01T00:18:46.982Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: claim
---

The Reasonix integration shipped 2026-11-01: `reasonix-plugin.json` (native Manifest v2, shell-form hooks, inline mcpServers) wraps the same dist as the Claude plugin, and `src/cli/hook-input.ts` (`normalizeHookPayload`) renames Reasonix stdin (camelCase `sessionId`/`toolName`/`toolArgs`) into the Claude spellings — including tool vocabulary (`edit_file`→`Edit`, `path`→`file_path`) — inside the CLI's hook door, so hooks stay harness-agnostic. Live-verified end-to-end on Reasonix CLI 2.56.0 in this repo: user-prompt-submit logged an inject (score 320), write_file logged a touch under the Reasonix session, Stop fired clean. **Why:** the plugin stays a thin wrapper (the per-host delta is one mapping table + one manifest), per the original portability bet. **How to apply:** the drift guard `test/cli/manifest-sync.test.ts` declares the shared event→subcommand table — update IT first when wiring changes, then both manifests. Reasonix-only gaps live in README "### Reasonix": SubagentStop registered but not delivered by the CLI for task delegation (subagent citation best-effort), no SubagentStart (brief pair is Claude-only), push injection beyond SessionStart is host-dependent. PreToolUse is deliberately NOT wired on Reasonix: its only output (the brief) feeds SubagentStart, which has no counterpart. Relates to [[the-claude-code-hook-lifecycle-mapped-to-nocetta]].
