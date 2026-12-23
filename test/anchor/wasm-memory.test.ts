import { afterEach, describe, expect, it, vi } from "vitest";
import { Parser, Tree } from "web-tree-sitter";
import { extractSymbols } from "../../src/anchor/index.js";
import { withTree } from "../../src/anchor/wasm.js";

// Parse trees live in the wasm heap, out of the garbage collector's reach. The
// long-lived MCP server re-parses every anchored file per search, so one
// unfreed tree per parse grew it to the 2 GB wasm cap, after which every call
// failed with "Aborted()". The property under test: each parse frees its tree.
describe("wasm parse trees are freed", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["src/a.ts", "export function foo() { return 1; }", "foo"],
    ["src/a.py", "def foo():\n    return 1\n", "foo"],
    ["src/a.go", "package a\n\nfunc foo() int { return 1 }\n", "foo"],
  ])("%s", (path, source, name) => {
    const parse = vi.spyOn(Parser.prototype, "parse");
    const free = vi.spyOn(Tree.prototype, "delete");

    expect(extractSymbols(path, source).map((s) => s.name)).toEqual([name]);

    expect(parse).toHaveBeenCalledTimes(1);
    expect(free.mock.contexts).toEqual([parse.mock.results[0]!.value]);
  });

  it("frees the tree when the reader throws", () => {
    const free = vi.fn();
    const parser = { parse: () => ({ rootNode: {}, delete: free }) } as unknown as Parser;

    expect(() =>
      withTree(parser, "", () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");

    expect(free).toHaveBeenCalledTimes(1);
  });
});
