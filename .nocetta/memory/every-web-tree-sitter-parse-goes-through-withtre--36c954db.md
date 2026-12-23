---
id: 36c954db-c780-47ec-8df1-69672c82fa5e
summary: Every wasm parse goes through withTree, which frees the tree; unfreed trees grew the MCP server to 2 GB and then aborted it.
scope: global
anchors:
  - locator: src/anchor/wasm.ts › function withTree
    hash: 913d9c8021abae4f671763f883bf71bcdf9464fdcbf49134e58fda0161d33a11
    artifactPath: src/anchor/wasm.ts
edges: []
validFrom: '2026-12-23T22:43:42.818Z'
validTo: null
txnTime: '2026-12-23T22:43:42.818Z'
authority: default
overrideReason: null
retiredReason: null
version: 1
kind: claim
---

Every web-tree-sitter parse goes through `withTree` (src/anchor/wasm.ts), which frees the tree after reading it.

**Why:** wasm-heap memory is invisible to the JS garbage collector. The MCP server is long-lived and re-parses every anchored file on each search, so unfreed trees leaked about 140 MB per search on a large store; at the 2 GB wasm cap every later call failed with "Aborted()" until restart (found 2026-12-23).

**How to apply:** a new wasm-backed extractor must call `withTree`, never `parser.parse` directly, and return plain data rather than `Node`s, which dangle once the tree is freed. test/anchor/wasm-memory.test.ts pins this per language; add a row for each new one. GDScript uses the native binding and is not affected by the wasm heap. Relates to [[gdscript-native-binding-exception]].
