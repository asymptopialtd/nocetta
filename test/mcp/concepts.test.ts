import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { open } from "../../src/facade/index.js";
import { createNocettaServer } from "../../src/mcp/index.js";
import { appendRecall } from "../../src/recall/log.js";

/**
 * Concepts through the MCP door: the six-tool surface is unchanged, but
 * remember/repair/worklist learn the concept vocabulary. Real server, real
 * fixture repo, real store.
 */

let root: string;
let client: Client;
let close: () => Promise<void>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "nocetta-mcp-concepts-"));
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "game"), { recursive: true });
  writeFileSync(join(root, "test", "a.test.ts"), "export function t() {}\n");
  writeFileSync(join(root, "game", "macro_test.go"), "package game\n");
  const server = createNocettaServer(root);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "nocetta-test", version: "0.0.1" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  close = async () => {
    await client.close();
    await server.close();
  };
});
afterEach(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string }> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = (result.content ?? []).map((b) => (b.type === "text" ? b.text : "")).join("\n");
  return { isError: result.isError === true, text };
}

const json = (r: { text: string }) => JSON.parse(r.text) as Record<string, any>;

async function makeConcept(body = "test-suite", pattern = "test/**/*.test.ts"): Promise<string> {
  const r = await call("memory_remember", { kind: "entity", body, recognizers: [{ type: "path", pattern }] });
  expect(r.isError).toBe(false);
  return json(r).id;
}

describe("MCP surface", () => {
  it("is still exactly six tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["memory_as_of", "memory_remember", "memory_repair", "memory_search", "memory_supersede", "memory_worklist"],
    );
  });

  it("the instructions tell agents concepts exist", async () => {
    expect(client.getInstructions()).toMatch(/concept/);
  });
});

describe("memory_remember with concepts", () => {
  it("creates a concept, then a linked memory; the result echoes the link", async () => {
    const conceptId = await makeConcept();
    const r = await call("memory_remember", { kind: "value", body: "Tests pin intended behavior.", concepts: [conceptId], triggers: ["edit"] });
    expect(r.isError).toBe(false);
    expect(json(r).concepts).toEqual([conceptId]);
    expect(open(root).nodes().find((n) => n.id === json(r).id)!.triggers).toEqual(["edit"]);
  });

  it("refuses a zero-match recognizer set with a message the agent can act on", async () => {
    const r = await call("memory_remember", { kind: "entity", body: "x", recognizers: [{ type: "path", pattern: "nowhere/**" }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/match zero files/);
  });

  it("refuses an identical path set: add as alias instead", async () => {
    await makeConcept("test-suite", "test/**/*.test.ts");
    const r = await call("memory_remember", { kind: "entity", body: "specs", recognizers: [{ type: "path", pattern: "test/*.test.ts" }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/add as alias of \[\[test-suite\]\] instead/);
  });

  it("rejects a recognizer of an unknown type at the schema door", async () => {
    const r = await call("memory_remember", { kind: "entity", body: "x", recognizers: [{ type: "vibes" }] });
    expect(r.isError).toBe(true);
  });
});

describe("concept suggestion in memory_remember's result", () => {
  it("lists live concepts matching recently touched files, and how to link; never links", async () => {
    const conceptId = await makeConcept();
    appendRecall(root, { t: new Date().toISOString(), kind: "touch", ids: [], paths: ["test/a.test.ts"], session: "s1" });

    const r = await call("memory_remember", { kind: "value", body: "Tests pin intended behavior, never current behavior." });
    const out = json(r);
    expect(out.suggested_concepts).toEqual([{ id: conceptId, name: "test-suite", matched: "test/a.test.ts" }]);
    expect(out.notes.join("\n")).toMatch(/memory_repair .*"action":"link"/);
    expect(open(root).nodes().find((n) => n.id === out.id)!.concepts).toBeUndefined(); // suggestion only
  });

  it("is absent when nothing was touched recently, for entities, and when already linked", async () => {
    const conceptId = await makeConcept();
    expect(json(await call("memory_remember", { kind: "value", body: "No touches yet." })).suggested_concepts).toBeUndefined();

    appendRecall(root, { t: new Date().toISOString(), kind: "touch", ids: [], paths: ["test/a.test.ts"] });
    expect(json(await call("memory_remember", { kind: "value", body: "Linked already.", concepts: [conceptId] })).suggested_concepts).toBeUndefined();
    expect(json(await call("memory_remember", { kind: "entity", body: "go-tests", recognizers: [{ type: "path", pattern: "game/*_test.go" }] })).suggested_concepts).toBeUndefined();
  });

  it("ignores touches older than the 30-minute fallback window", async () => {
    await makeConcept();
    const old = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    appendRecall(root, { t: old, kind: "touch", ids: [], paths: ["test/a.test.ts"] });
    expect(json(await call("memory_remember", { kind: "value", body: "Stale touches." })).suggested_concepts).toBeUndefined();
  });

  it("offers at most two, smallest match set first", async () => {
    writeFileSync(join(root, "test", "b.test.ts"), "export function u() {}\n"); // keeps the three match sets distinct
    await makeConcept("everything", "**/*");
    const mid = await makeConcept("test-files", "test/**");
    const narrow = await makeConcept("a-test", "test/a.test.ts");
    appendRecall(root, { t: new Date().toISOString(), kind: "touch", ids: [], paths: ["test/a.test.ts"] });
    const out = json(await call("memory_remember", { kind: "value", body: "Something about tests." }));
    expect(out.suggested_concepts.map((s: { id: string }) => s.id)).toEqual([narrow, mid]);
  });
});

describe("memory_repair action link", () => {
  it("links an existing memory to a concept", async () => {
    const conceptId = await makeConcept();
    const rule = json(await call("memory_remember", { kind: "value", body: "Tests pin intended behavior." }));
    const r = await call("memory_repair", { node_id: rule.id, action: "link", concept: conceptId, triggers: ["edit", "run"] });
    expect(r.isError).toBe(false);
    expect(json(r)).toEqual({ id: rule.id, concepts: [conceptId], triggers: ["edit", "run"] });
  });

  it("needs a concept, and refuses a non-concept with the engine's message", async () => {
    const rule = json(await call("memory_remember", { kind: "value", body: "A rule." }));
    expect((await call("memory_repair", { node_id: rule.id, action: "link" })).text).toMatch(/needs concept/);
    const plain = json(await call("memory_remember", { kind: "entity", body: "billing" }));
    const r = await call("memory_repair", { node_id: rule.id, action: "link", concept: plain.id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/not a concept/);
  });
});

describe("memory_supersede keeps a rule's routing", () => {
  it("the corrected rule inherits concepts and triggers; a corrected concept keeps its recognizers", async () => {
    const conceptId = await makeConcept();
    const rule = json(await call("memory_remember", { kind: "value", body: "Old wording.", concepts: [conceptId], triggers: ["run"] }));
    const sup = json(await call("memory_supersede", { old_id: rule.id, body: "New wording." }));
    const tip = open(root).nodes().find((n) => n.id === sup.tip)!;
    expect(tip.concepts).toEqual([conceptId]);
    expect(tip.triggers).toEqual(["run"]);

    const supConcept = json(await call("memory_supersede", { old_id: conceptId, body: "test-suite (renamed)" }));
    expect(open(root).nodes().find((n) => n.id === supConcept.tip)!.recognizers).toEqual([{ type: "path", pattern: "test/**/*.test.ts" }]);
  });
});

describe("memory_worklist: recognizer drift", () => {
  it("lists a concept whose files moved away, with the fix", async () => {
    const goId = await makeConcept("go-tests", "game/*_test.go");
    expect(json(await call("memory_worklist")).recognizerDrift).toBeUndefined();

    rmSync(join(root, "game"), { recursive: true });
    const wl = json(await call("memory_worklist"));
    expect(wl.recognizerDrift).toEqual([{ id: goId, concept: "go-tests", reason: expect.stringContaining("game/*_test.go") }]);
    expect(wl.fixDrift).toMatch(/supersedes/);
  });
});

describe("memory_search shows concept routing", () => {
  it("a concept's recognizers and a memory's concepts/triggers are visible to the agent", async () => {
    const conceptId = await makeConcept("test-suite-concept");
    await call("memory_remember", { kind: "value", body: "Linked zebra rule.", concepts: [conceptId] });
    const hits = (await call("memory_search", { keyword: "test-suite-concept" })).text.split("\n").map((l) => JSON.parse(l));
    expect(hits.find((h) => h.id === conceptId).recognizers).toEqual([{ type: "path", pattern: "test/**/*.test.ts" }]);
    const rule = (await call("memory_search", { keyword: "zebra" })).text.split("\n").map((l) => JSON.parse(l))[0];
    expect(rule.concepts).toEqual([conceptId]);
  });
});
