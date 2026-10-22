import { z } from "zod";
import { ANCHOR_STRATEGY_BY_EXTENSION, extensionOf } from "../anchor/locate-any.js";
import { createNode } from "../capture/create.js";
import { conceptLabel } from "../concepts/concept-index.js";
import { diskReader, listRepoFiles } from "../concepts/repo-files.js";
import { recentTouchedPaths, suggestConcepts } from "../concepts/suggest.js";
import type { ConceptSuggestion } from "../concepts/suggest.js";
import { loadRepoState } from "../facade/open.js";
import type { Nocetta } from "../facade/open.js";
import { appendRecall, readRecallLog } from "../recall/index.js";
import type { MemoryNode } from "../store/types.js";
import { shapeBelief, shapeHit, shapeLines, shapeWorklist } from "./shape.js";

const KIND = z.enum(["claim", "value", "entity", "lore-fact"]);
const AUTHORITY = z.enum(["invariant", "default"]);
const TRIGGER = z.enum(["edit", "delegate", "run"]);
/** The recognizer vocabulary an entity (a concept) is written with. */
const RECOGNIZER = z.discriminatedUnion("type", [
  z.object({ type: z.literal("path"), pattern: z.string().min(1).describe('Glob over repo-relative paths: ** (any depth), * (within a segment), ? — e.g. "test/**/*.test.ts"') }),
  z.object({
    type: z.literal("symbol"),
    name: z.string().min(1).describe("Regex on a symbol name in a file the event touched (unanchored, like grep)"),
    kind: z.enum(["function", "class", "method", "const"]).optional().describe("Narrow to one symbol kind"),
  }),
  z.object({
    type: z.literal("event"),
    tool: z.string().min(1).describe('The hook event\'s tool_name, exactly — e.g. "Bash"'),
    command: z.string().optional().describe('Bash only (and required for it): regex on the command, e.g. "^go test"'),
  }),
]);

/** Cap on touched files whose sources are read to evaluate symbol recognizers
 * for a concept suggestion — a result-building nicety must stay cheap. */
const SUGGEST_MAX_FILES = 20;

/** A body well past this is a candidate for the soft length nudge (decision
 * 81b95760) — not a limit, just the line where the shape suggestion fires. */
const VERBOSE_BODY_CHARS = 1200;

export interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodRawShape;
  /** Synchronous by discipline: every tool is a pure function of files + repo
   * state (light 1). A thrown error reaches the agent as isError text with the
   * message verbatim — the SDK's tool handler owns that conversion. */
  run(nc: Nocetta, raw: unknown): string;
}

/**
 * The registered args are already validated against this same shape by the
 * SDK; the parse here only restores the typed view (and normalizes a client
 * that omits `arguments` entirely).
 */
function defineTool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: S,
  run: (nc: Nocetta, args: z.infer<z.ZodObject<S>>) => string,
): ToolDef {
  return {
    name,
    description,
    inputSchema,
    run: (nc, raw) => run(nc, z.object(inputSchema).parse(raw ?? {})),
  };
}

/**
 * The six-tool cap (Seam 5) lives here as data: new capability folds into an
 * existing entry before a seventh is added. Descriptions are the intuitive UX
 * — each is self-sufficient, with one example, for an agent deciding when to
 * call. Field names are snake_case, the MCP convention agents see everywhere.
 */
export const TOOLS: readonly ToolDef[] = [
  defineTool(
    "memory_search",
    "The recall surface: call it BEFORE editing code to pull up what memory knows about the files you are about to touch, or to answer a question from stored facts. " +
      "files_in_play are repo-relative paths; they match memories by their code/doc anchors. keyword is a free-text query over memory bodies. Give at least one of the two — a call with neither refuses. " +
      "Results are ranked and current-only (superseded and retired facts are never served), one JSON object per line: id, kind, authority, score, anchor locators, body. " +
      "After you act on a result, your next call can pass used_ids — the ids from a prior result you actually used — so nocetta learns which memories earn their keep; it never changes what this search returns. " +
      'Example: {"files_in_play":["src/auth/login.ts"]} or {"keyword":"why is retry capped at 3"}.',
    {
      files_in_play: z
        .array(z.string())
        .optional()
        .describe("Repo-relative paths you are about to edit; memories anchored to them come back first"),
      keyword: z.string().optional().describe("Free-text query over memory bodies"),
      scope: z.string().optional().describe("Restrict to one scope (a repo-relative directory, or \"global\")"),
      max_results: z.number().int().positive().optional().describe("Cap on results (default: the engine's budget)"),
      used_ids: z
        .array(z.string())
        .optional()
        .describe("Ids from a prior result you actually used; recorded to the local value ledger. Does not affect these results"),
    },
    (nc, { files_in_play, keyword, scope, max_results, used_ids }) => {
      const now = new Date().toISOString();
      // Ack-on-next-search (rung 2): the citation signal rides the search the
      // agent was going to make anyway — no seventh tool, no new moment to
      // remember. A trailing ack-only call (no query) is honoured too, so the
      // last recall of a task can still be acknowledged.
      if (used_ids && used_ids.length > 0) appendRecall(nc.repoRoot, { t: now, kind: "ack", ids: used_ids });
      if ((files_in_play?.length ?? 0) === 0 && (keyword?.trim().length ?? 0) === 0) {
        if (used_ids && used_ids.length > 0) {
          return `noted ${used_ids.length} recalled ${used_ids.length === 1 ? "memory" : "memories"} as used`;
        }
        throw new Error(
          "memory_search: give files_in_play (repo-relative paths you are about to edit) or keyword — with neither the only honest answer is an empty one, so the call refuses",
        );
      }
      const results = nc.search({ filesInPlay: files_in_play ?? [], keyword, scope, maxResults: max_results });
      // Rung 1's byproduct: what was surfaced. Best-effort and empty-dropped in
      // appendRecall, so a null result logs nothing and a write failure never
      // touches recall.
      appendRecall(nc.repoRoot, { t: now, kind: "recall", ids: results.map((r) => r.node.id) });
      if (results.length === 0) {
        // The teachable moment: memory was just asked and didn't know —
        // whatever the agent learns next is exactly what capture exists for.
        return "no matching memories — if you learn the answer, it is a memory_remember candidate";
      }
      return shapeLines(results.map(shapeHit));
    },
  ),

  defineTool(
    "memory_remember",
    "Capture a durable fact so a future session recalls it here. kind is \"claim\" (a fact about code), \"value\" (a decision or convention), \"entity\" (a thing and its aliases) or \"lore-fact\" (a fact about docs/plans). " +
      "A fact about code or a doc should be anchored so it detects its own staleness: pass artifact_path plus symbol_name (the exact symbol name in that file, e.g. \"foo\") or heading (the exact markdown heading). " +
      "Only claim and lore-fact anchor; value and entity are always unanchored — an anchor passed with them is refused. " +
      "Give a one-line summary when the fact isn't already one line; body should read as a lead sentence then **Why:**/**How to apply:** for anything with rationale, with [[wikilinks]] to related nodes. " +
      "Unknown or ambiguous anchor names are refused with the candidates — fix the name and retry; a body containing secrets is refused outright and nothing is written. " +
      "A rule that applies wherever some kind of work happens (\"tests pin intended behavior\") has no single anchor: link it to a concept instead — concepts: [<concept id>] (optional triggers: edit, delegate, run; default edit+delegate) — and it is surfaced when that concept is in play, including inside subagents. " +
      "A concept is an entity node written with recognizers (what puts it in play): [{type:\"path\",pattern:\"test/**/*.test.ts\"},{type:\"symbol\",name:\"^Test\",kind:\"function\"},{type:\"event\",tool:\"Bash\",command:\"^go test\"}]; a recognizer set matching zero repo files, or exactly an existing concept's files, is refused. " +
      "Conflict and duplicate advisories come back as warnings: they are advice, the write still happened. A duplicate advisory means the store already holds this belief — supersede the named node instead of keeping both, or drop the write. " +
      'Example: {"body":"foo returns the number one","kind":"claim","artifact_path":"src/foo.ts","symbol":"foo"}.',
    {
      body: z.string().min(1).describe("The fact itself, in prose. Well past a line or two: shape it as a lead sentence, then **Why:** / **How to apply:**, with [[wikilinks]] to related nodes"),
      kind: KIND.describe("claim = fact about code, value = decision/convention, entity = thing + aliases, lore-fact = doc/plan fact"),
      summary: z.string().optional().describe("One-line human-readable preview; recall previews on this before spending body budget. Derived from the body's first sentence when omitted"),
      artifact_path: z.string().optional().describe("Repo-relative path of the file to anchor to (required with symbol or heading)"),
      symbol_name: z.string().optional().describe("Exact symbol name in artifact_path to anchor to (code files)"),
      heading: z.string().optional().describe("Exact markdown heading in artifact_path to anchor to"),
      scope: z.string().optional().describe("Scope, e.g. a repo-relative directory (default: \"global\")"),
      authority: AUTHORITY.optional().describe('"invariant" = a directive the user stated or a convention that must outrank contradicting defaults; your own conclusions stay "default" (default: "default")'),
      supersedes: z.string().optional().describe("Node id this fact replaces, in one call (capture-as-supersession)"),
      commit: z.string().optional().describe("The git commit (short or full SHA) this fact ties to — stored and surfaced only, never interpreted"),
      concepts: z.array(z.string()).optional().describe("Concept ids (entity nodes with recognizers) this memory is about; it is pushed when one is in play. Not for entity nodes"),
      triggers: z.array(TRIGGER).optional().describe('When a concept-linked memory is pushed: "edit" (a matching file is edited), "delegate" (a subagent is briefed on matching files), "run" (a matching command runs). Default edit + delegate; needs concepts'),
      recognizers: z.array(RECOGNIZER).optional().describe("entity nodes only: what puts this concept in play (any one match suffices)"),
    },
    (nc, { body, kind, summary, artifact_path, symbol_name, heading, scope, authority, supersedes, commit, concepts, triggers, recognizers }) => {
      const { node, superseded, warnings, file } = nc.remember({
        body,
        kind,
        summary,
        artifactPath: artifact_path,
        symbolName: symbol_name,
        heading,
        scope,
        authority,
        supersedes,
        commit,
        concepts,
        triggers,
        recognizers,
      });
      const notes = [
        // Post-write staging hint (decision 5d24cc83): a nudge the agent acts
        // on, never an auto `git add` — the tool result is the highest-
        // leverage always-present channel for it.
        `${file} is uncommitted — stage it with the change it documents if it belongs there`,
      ];
      if (body.length > VERBOSE_BODY_CHARS) {
        // Soft length nudge (decision 81b95760): structure beats a hard cap
        // — suggest the shape rather than truncate or refuse.
        notes.push(
          `body is ${body.length} chars — consider a lead sentence then **Why:**/**How to apply:** sections (with [[wikilinks]] to related nodes), or supersede this node with a tighter one`,
        );
      }
      // Concept suggestion (deterministic, never an auto-link): a memory that
      // is about a kind of work, written with no concept, may belong to one
      // the session was just editing inside.
      const suggested = node.kind === "entity" || (node.concepts?.length ?? 0) > 0 ? [] : suggestConceptsFor(nc, node);
      if (suggested.length > 0) {
        notes.push(
          `if this applies wherever that concept is in play, link it: memory_repair {"node_id":"${node.id}","action":"link","concept":"<suggested id>"} — suggestions are never applied automatically`,
        );
      }
      return JSON.stringify({
        id: node.id,
        anchor: node.anchors.map((a) => a.locator),
        scope: node.scope,
        ...(node.concepts ? { concepts: node.concepts } : {}),
        ...(superseded ? { superseded: superseded.id } : {}),
        ...(suggested.length > 0
          ? {
              suggested_concepts: suggested.map((s) => ({
                id: s.concept.id,
                name: conceptLabel(s.concept),
                matched: s.evidence,
              })),
            }
          : {}),
        warnings,
        file,
        notes,
      });
    },
  ),

  defineTool(
    "memory_supersede",
    "Correct a belief: writes a new node that supersedes old_id — the old node is never deleted, it stays in history, and recall resolves to the new one. " +
      "Find the id with memory_search first. kind defaults to the old node's kind. " +
      'Example: {"old_id":"<id from memory_search>","body":"foo now returns 42"}.',
    {
      old_id: z.string().describe("The node being corrected"),
      body: z.string().min(1).describe("The corrected fact, in prose"),
      kind: KIND.optional().describe("Defaults to the old node's kind"),
      restates: z.string().optional().describe("Node id this correction returns to (walk-back provenance, when the new belief revives an older one)"),
    },
    (nc, { old_id, body, kind, restates }) => {
      const old = nc.nodes().find((n) => n.id === old_id);
      if (old === undefined) {
        throw new Error(`memory_supersede: unknown node "${old_id}" — find ids with memory_search first`);
      }
      // The tip inherits the old belief's anchors, scope and authority: a
      // correction is about the same subject — only the body moved.
      const next = createNode({
        body,
        kind: kind ?? old.kind,
        scope: old.scope,
        authority: old.authority,
        anchors: old.anchors,
        // Routing is part of the subject, like anchors: a corrected rule must
        // keep reaching the work it was written for, and a corrected concept
        // keeps recognizing what it recognized.
        ...(old.concepts ? { concepts: old.concepts } : {}),
        ...(old.triggers ? { triggers: old.triggers } : {}),
        ...(old.recognizers ? { recognizers: old.recognizers } : {}),
      });
      const result = nc.supersede(old_id, next, { restates });
      return JSON.stringify({ superseded: result.old.id, validTo: result.old.validTo, tip: result.next.id });
    },
  ),

  defineTool(
    "memory_worklist",
    "What needs attention: dirty nodes (the code each is anchored to changed since capture — listed with the reason verbatim and the artifactPath to repair against), cross-authority conflicts that need a supersede, duplicate pairs (two live beliefs saying the same thing — converge them by superseding the weaker copy), recognizer drift (a concept whose recognizers now match zero files, so its linked memories can never surface), and quarantined store files. " +
      "Run it after edits or refactors, and before trusting recall. Dirty nodes are repaired via memory_repair (action \"reanchor\"), or retired there if the belief is simply gone. Example: {}.",
    {},
    (nc) => shapeWorklist(nc.worklist(), nc.issues()),
  ),

  defineTool(
    "memory_repair",
    "Close an item from memory_worklist. action \"reanchor\": the dirty node's anchor is re-resolved against the artifact's current source and its locator+hash rewritten — the belief itself is untouched; give symbol_name (the exact symbol name) or heading (the exact heading), the same names memory_remember accepts. " +
      "action \"retire\": the belief's subject is gone; closes the node's validity window and requires reason. " +
      "action \"link\": attach a live memory to a concept (concept = its id, e.g. from a remember suggestion) so it surfaces whenever that concept is in play; optional triggers. " +
      'Example: {"node_id":"<id from memory_worklist>","action":"reanchor","symbol":"foo"}.',
    {
      node_id: z.string().describe("The node to repair"),
      action: z.enum(["reanchor", "retire", "link"]).describe('"reanchor" fixes a drifted anchor in place; "retire" closes a belief whose subject is gone; "link" attaches the memory to a concept'),
      symbol_name: z.string().optional().describe("Exact symbol name to re-resolve the anchor against (reanchor on code)"),
      heading: z.string().optional().describe("Exact markdown heading to re-resolve the anchor against (reanchor on docs)"),
      reason: z.string().optional().describe("Why the belief is gone (required for retire)"),
      concept: z.string().optional().describe("Concept id to link the memory to (required for link)"),
      triggers: z.array(TRIGGER).optional().describe("link only: replace when the memory is pushed (edit, delegate, run)"),
    },
    (nc, { node_id, action, symbol_name, heading, reason, concept, triggers }) => {
      if (action === "link") {
        if (concept === undefined) throw new Error('memory_repair: action "link" needs concept — the id of a live concept (an entity with recognizers)');
        const linked = nc.link(node_id, concept, triggers);
        return JSON.stringify({ id: linked.id, concepts: linked.concepts, ...(linked.triggers ? { triggers: linked.triggers } : {}) });
      }
      if (action === "reanchor") {
        // Validation is the engine's single voice: reAnchor refuses a request
        // that names nothing with the same message capture would give.
        const repaired = nc.reAnchor(node_id, { symbolName: symbol_name, heading });
        return JSON.stringify({ id: repaired.id, anchor: repaired.anchors.map((a) => a.locator) });
      }
      // An absent reason trips retire's own refusal, verbatim.
      const retired = nc.retire(node_id, reason ?? "");
      return JSON.stringify({ id: retired.id, validTo: retired.validTo, retiredReason: retired.retiredReason });
    },
  ),

  defineTool(
    "memory_as_of",
    "Time travel: the beliefs the store held at transaction time at (ISO 8601) — including facts that have since been superseded or retired. " +
      'Use it to answer "what did we believe back then?": reproducing an old bug, auditing how a decision evolved. One JSON object per line, shaped like memory_search results but unranked and carrying the validity window. ' +
      'Example: {"at":"2026-06-01T00:00:00Z"}.',
    {
      at: z.string().describe("ISO 8601 transaction time to query the store at"),
    },
    (nc, { at }) => {
      const nodes = nc.asOf(at);
      return nodes.length === 0 ? `the store held no beliefs at ${at}` : shapeLines(nodes.map(shapeBelief));
    },
  ),
];

/**
 * Up to two live concepts the session was just working inside, for a memory
 * written without one. Evidence is the recall log's `touch` events (files the
 * PostToolUse hook saw edited). Best-effort: any failure is "no suggestion" —
 * the result is advice riding a write that already succeeded.
 */
function suggestConceptsFor(nc: Nocetta, node: MemoryNode): ConceptSuggestion[] {
  try {
    const now = new Date().toISOString();
    const nodes = nc.nodes();
    if (!nodes.some((n) => n.kind === "entity" && (n.recognizers?.length ?? 0) > 0)) return [];
    // The MCP server cannot see Claude Code's session id, so this is the
    // fallback described on recentTouchedPaths: touches from the last 30 minutes.
    const touched = recentTouchedPaths(readRecallLog(nc.repoRoot), now).slice(0, SUGGEST_MAX_FILES);
    if (touched.length === 0) return [];
    const state = new Map(loadRepoState(nc.repoRoot, nodes));
    const read = diskReader(nc.repoRoot);
    for (const path of touched) {
      if (state.has(path) || ANCHOR_STRATEGY_BY_EXTENSION[extensionOf(path)] !== "code") continue;
      const source = read(path);
      if (source !== undefined) state.set(path, source);
    }
    return suggestConcepts(nodes.filter((n) => n.id !== node.id), state, touched, listRepoFiles(nc.repoRoot), { now });
  } catch {
    return [];
  }
}
