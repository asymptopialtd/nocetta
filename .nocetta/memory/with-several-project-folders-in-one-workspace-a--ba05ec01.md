---
id: ba05ec01-aed1-496e-b5e9-81df2a1f62b1
summary: Multi-root workspaces route path-less calls by a per-call `project` arg, and node-id tools by which store holds the id — not NOCETTA_ROOT
scope: global
anchors:
  - locator: src/mcp/router.ts › class StoreRouter › method resolveProject
    hash: 4440e5a2ee28ed1859f95f1f6b5ebac1d7bd79e17ffdf30c1ccb66990e646ef5
    artifactPath: src/mcp/router.ts
edges: []
validFrom: '2026-11-05T14:58:45.344Z'
validTo: null
txnTime: '2026-11-05T14:58:45.344Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: claim
---

With several project folders in one workspace, a path-less call (worklist, keyword search, as_of, unanchored remember) is routed by an explicit per-call `project` argument (a workspace root's folder name or a path inside the project); supersede/repair are routed by which project store holds the node id.

**Why:** a session with two git roots (adaptive-learning + learnharness, added read-only for comparison) could not run the worklist or update its broad rules — every path-less call refused as ambiguous, and the only escape was NOCETTA_ROOT, which pins every workspace to one project when set in the global MCP config.

**How to apply:** keep refusing rather than guessing when no hint is given; the refusal must name the candidates and the `project` argument. A `project` hint that names nothing, or disagrees with NOCETTA_ROOT, is refused — never silently written elsewhere. Relative artifact_path / files_in_play resolve against the named project.
