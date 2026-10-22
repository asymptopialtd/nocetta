---
id: 70e4b62a-7730-496e-b8b0-0ebfcc1ed374
summary: 'Concept-routed recall (db51625): entity nodes with recognizers route linked memories via PostToolUse/SubagentStart hooks, deduped per session+agent_id.'
scope: global
anchors:
  - locator: src/concepts/concept-index.ts › function activeConcepts
    hash: 57d0121b3878ec3f0bf1efa8d476ea1f9c1787e4f5721523cf522b016c739e48
    artifactPath: src/concepts/concept-index.ts
edges:
  - type: superseded-by
    target: 90732fb4-cb2c-4da7-850c-d8193cd11aa2
validFrom: '2026-10-22T20:45:46.806Z'
validTo: '2026-10-22T21:06:25.650Z'
txnTime: '2026-10-22T20:45:46.806Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: claim
commit: db51625
---

Concept-routed recall shipped in db51625 as a dogfood MVP: a concept is an `entity` node with `recognizers` (path glob, symbol name via the existing extractors, tool event); memories link with `concepts` + `triggers` (edit/delegate/run), and `activeConcepts` turns one hook event's signals into the in-play concepts.

**Why:** an unanchored rule (a test policy) never surfaced through file-based recall, and the UserPromptSubmit hook only reaches the main session, so a subagent edited test files without seeing it (He's B42 dogfood). Concepts carry the routing that files can't (files move; the concept's recognizer is repaired once), and tool hooks fire inside subagents.

**How to apply:** dedup is keyed by session + `agent_id` (default "main") — a main-session injection must never suppress a subagent's. Out of scope by design: containment/hierarchy, provisional auto-links, ledger-driven split/merge. Open at ship time: SubagentStart's documented payload has no prompt field, so the `delegate` path is likely silent (capture real inputs with NOCETTA_HOOK_DEBUG=1); SubagentStop is wired to the stop hook but credits nothing because `turn_tool_calls` is not a documented Stop field. PostToolUse also pushes file-anchored memories on first edit — watch the ledger for noise. Relates to [[push-recall-dedup-is-source-aware]] and [[the-claude-code-hook-lifecycle-mapped-to-nocetta]].
