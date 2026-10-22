import { describe, expect, it } from "vitest";
import { globToRegExp, matchesGlob } from "../../src/concepts/glob.js";

describe("path recognizer globs", () => {
  it("** crosses directories, including none (a root-level file matches **/x)", () => {
    expect(matchesGlob("test/**/*.test.ts", "test/a/b/c.test.ts")).toBe(true);
    expect(matchesGlob("test/**/*.test.ts", "test/c.test.ts")).toBe(true);
    expect(matchesGlob("**/*.test.ts", "c.test.ts")).toBe(true);
    expect(matchesGlob("src/**", "src/a/b.ts")).toBe(true);
  });

  it("* stays inside one path segment", () => {
    expect(matchesGlob("game/*_test.go", "game/macro_test.go")).toBe(true);
    expect(matchesGlob("game/*_test.go", "game/sub/macro_test.go")).toBe(false);
  });

  it("? matches exactly one non-separator character", () => {
    expect(matchesGlob("a/?.ts", "a/b.ts")).toBe(true);
    expect(matchesGlob("a/?.ts", "a/bb.ts")).toBe(false);
    expect(matchesGlob("a/?.ts", "a//.ts")).toBe(false);
  });

  it("is anchored at both ends and case-sensitive", () => {
    expect(matchesGlob("src/*.ts", "xsrc/a.ts")).toBe(false);
    expect(matchesGlob("src/*.ts", "src/a.tsx")).toBe(false);
    expect(matchesGlob("src/*.ts", "src/A.TS")).toBe(false);
  });

  it("treats regex metacharacters in the pattern literally", () => {
    expect(matchesGlob("a.b/(c)+[d].ts", "a.b/(c)+[d].ts")).toBe(true);
    expect(matchesGlob("a.b/c.ts", "aXb/c.ts")).toBe(false);
  });

  it("ignores a leading ./", () => {
    expect(globToRegExp("./src/*.ts").test("src/a.ts")).toBe(true);
  });
});
