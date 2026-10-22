---
id: 90732fb4-cb2c-4da7-850c-d8193cd11aa2
summary: Concept-routed recall (db51625, subagent path fixed in its follow-up).
scope: global
anchors:
  - locator: src/concepts/concept-index.ts › function activeConcepts
    hash: 57d0121b3878ec3f0bf1efa8d476ea1f9c1787e4f5721523cf522b016c739e48
    artifactPath: src/concepts/concept-index.ts
edges:
  - type: supersedes
    target: 70e4b62a-7730-496e-b8b0-0ebfcc1ed374
  - type: superseded-by
    target: 8245e229-672c-47cd-a1b9-833ee4e6c20a
validFrom: '2026-10-22T21:06:25.650Z'
validTo: '2026-10-22T21:37:14.180Z'
txnTime: '2026-10-22T21:06:25.650Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: claim
---

Concept-routed recall (db51625, subagent path fixed in its follow-up). A concept is an `entity` node with `recognizers`: path globs, symbol names matched through the existing extractors, or tool events. Memories link to concepts with `concepts` and `triggers` (edit/delegate/run), and `activeConcepts` turns one hook event's signals into the concepts in play.

**Why:** an unanchored rule (a test policy) never surfaced through file-based recall. The UserPromptSubmit hook only reaches the main session, so in He's B42 dogfood a subagent edited test files without ever seeing the rule. Concepts carry routing that files can't: when a file moves, the concept's recognizer is repaired once. Tool hooks fire inside subagents.

**How to apply:**
- **Per-agent dedup:** keyed by session + `agent_id` (default "main"). A main-session injection must never suppress a subagent's.
- **Delegate path:** PreToolUse(`Agent`) logs a `brief` event with the repo files the prompt names, never the prompt text and never a permission decision. SubagentStart has no prompt, so it claims the oldest unclaimed brief in the session of the same agent type within `BRIEF_TTL_MS` (FIFO), then pushes `delegate` rules.
- **Citation:** Stop and SubagentStop credit a memory a search surfaced when the same context edited its anchored file afterwards. The edits come from PostToolUse `touch` events. One surfacing earns at most one ack. Push injects never self-credit, because that would be circular.
- **Ledger:** counts injects as surfaced. Before this fix it miscounted them as cited.
- **Out of scope by design:** containment/hierarchy, provisional auto-links, ledger-driven split/merge.
- **Watch for noise:**
  - read-only subagents (Explore) still receive delegate rules
  - PostToolUse pushes file-anchored memories on a file's first edit, even when a search just surfaced them

Relates to [[push-recall-dedup-is-source-aware]] and [[the-claude-code-hook-lifecycle-mapped-to-nocetta]].
