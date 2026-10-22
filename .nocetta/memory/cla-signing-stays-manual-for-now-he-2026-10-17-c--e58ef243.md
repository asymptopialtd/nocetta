---
id: e58ef243-328b-44c8-86d5-8c1ff4ef57b8
summary: CLA signing stays manual (PR statement) for now; contributor-assistant Action is archived, so don't re-recommend it.
scope: global
anchors: []
edges: []
validFrom: '2026-10-17T16:37:54.467Z'
validTo: null
txnTime: '2026-10-17T16:37:54.467Z'
authority: invariant
overrideReason: null
retiredReason: null
version: 1
kind: value
---

CLA signing stays manual for now (He, 2026-10-17): contributors sign by stating "I have read and agree to the terms of the CLA (CLA.md, version 1.0)." in their PR description or a comment, as CLA.md's Signing section already says. No CLA automation is wired.

**Why:** the contributor-assistant GitHub Action that CLA.md names was archived in March 2026 (README: no longer maintained; last release v2.6.1, Sept 2024) and targets the node20 runtime. It would run with write permissions via pull_request_target on every fork PR, which is a poor fit for unpatched code. The alternatives — cla-assistant.io (hosted, maintained, needs an OAuth grant and a Gist copy of the CLA) or a small in-repo workflow on actions/github-script — were offered and deferred. External PR volume (one so far) doesn't justify either yet.

**How to apply:** before merging an external PR, check its description and comments for the signing statement and ask the contributor for it if it's missing. Don't recommend the contributor-assistant Action. If automation is revisited, pick between cla-assistant.io and an in-repo github-script workflow, and update CLA.md's Signing paragraph, which mentions the archived Action by name. Relates to [[license-posture-mit-cla]] (0132a2f8) and the go-public follow-ups in d62832c1.
