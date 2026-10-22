import { ANCHOR_STRATEGY_BY_EXTENSION, extensionOf } from "../anchor/locate-any.js";
import type { SymbolLocator } from "../anchor/locator.js";
import { defaultLocator } from "../anchor/symbols.js";
import type { SymbolInfo } from "../anchor/types.js";
import type { RepoState } from "../drift/repo-state.js";
import { filterLive, walkToTip } from "../retrieval/pipeline.js";
import { isCurrent } from "../store/index-file.js";
import type { MemoryNode, Recognizer } from "../store/types.js";
import { globToRegExp } from "./glob.js";

/**
 * The concept index: which concepts (entity nodes carrying recognizers) are
 * "in play" given the evidence one hook event carries. Concepts route recall;
 * files, symbols and actions are only the *evidence* a concept is in play —
 * which is what lets a rule with no anchor ("tests pin intended behavior")
 * surface when an agent edits any test file, anywhere.
 *
 * Pure: a function of (nodes, repoState, signals). The hook path calls it on
 * every PostToolUse, so it never scans the repo — path and event recognizers
 * are string tests, and symbol recognizers parse only the files the signals
 * name, from the sources repoState already holds.
 */

export interface ConceptSignals {
  /** Repo-relative posix paths the event touched or named. */
  paths?: readonly string[];
  /** Best-effort names of the symbols enclosing an edit, per path. When a
   * path is listed here, symbol recognizers consider only these symbols in
   * that file (the edit's own scope); when a path is absent they consider
   * every symbol the file defines (e.g. a path merely named in a brief). */
  editedSymbols?: Readonly<Record<string, readonly string[]>>;
  /** The tool event itself, for `event` recognizers. */
  event?: { tool: string; command?: string };
}

export interface ConceptMatch {
  /** The live concept node — always the supersession tip. */
  concept: MemoryNode;
  /** Human-readable evidence, one per matching recognizer hit (a path, a
   * `symbol in path`, a command) — what the injection text cites. */
  evidence: string[];
}

export interface ConceptIndexOptions {
  locator?: SymbolLocator;
  /** ISO timestamp for the validity window; defaults to now. */
  now?: string;
}

function safeRegExp(source: string): RegExp | null {
  try {
    return new RegExp(source);
  } catch {
    return null; // a hand-edited bad regex never throws inside a hook
  }
}

function isCode(path: string): boolean {
  return ANCHOR_STRATEGY_BY_EXTENSION[extensionOf(path)] === "code";
}

function isSuperseded(node: MemoryNode): boolean {
  return node.edges.some((e) => e.type === "superseded-by");
}

/** Short label for a concept in injection text: the first line of its body
 * (an entity's canonical name), capped so a long body can't bloat a hook line. */
export function conceptLabel(concept: MemoryNode): string {
  const first = (concept.body.trim().split("\n", 1)[0] ?? "").trim() || "concept";
  return first.length > 40 ? `${first.slice(0, 39).trimEnd()}…` : first;
}

/**
 * Active concept ids for one event, mapped to the concept and its evidence.
 *
 * Only live concept *tips* are evaluated: a superseded concept's recognizers
 * were replaced by its successor's, so they must not fire (resolve-to-tip on
 * the memory side — see candidatesFromConcepts — then finds the successor).
 * Currency is filterLive's, run only when something matched so the common
 * miss costs no drift check: dirty/superseded/retired/out-of-window concepts
 * are never served.
 */
export function activeConcepts(
  nodes: MemoryNode[],
  repoState: RepoState,
  signals: ConceptSignals,
  opts: ConceptIndexOptions = {},
): Map<string, ConceptMatch> {
  const locator = opts.locator ?? defaultLocator;
  const paths = signals.paths ?? [];
  const symbolCache = new Map<string, SymbolInfo[]>();
  const symbolsOf = (path: string): SymbolInfo[] => {
    let cached = symbolCache.get(path);
    if (cached === undefined) {
      cached = [];
      const source = repoState.get(path);
      if (source !== undefined && isCode(path)) {
        try {
          cached = locator.extractSymbols(path, source);
        } catch {
          // an unparseable file recognizes nothing
        }
      }
      symbolCache.set(path, cached);
    }
    return cached;
  };

  const evidenceFor = (recognizer: Recognizer): string[] => {
    if (recognizer.type === "path") {
      const re = globToRegExp(recognizer.pattern);
      return paths.filter((p) => re.test(p));
    }
    if (recognizer.type === "symbol") {
      const re = safeRegExp(recognizer.name);
      if (!re) return [];
      const out: string[] = [];
      for (const path of paths) {
        const scope = signals.editedSymbols?.[path];
        for (const s of symbolsOf(path)) {
          if (scope !== undefined && !scope.includes(s.name)) continue;
          if (recognizer.kind !== undefined && s.kind !== recognizer.kind) continue;
          if (re.test(s.name)) out.push(`${s.name} in ${path}`);
        }
      }
      return out;
    }
    const event = signals.event;
    if (!event || event.tool !== recognizer.tool) return [];
    if (recognizer.command === undefined) return [event.tool];
    const re = safeRegExp(recognizer.command);
    if (!re || typeof event.command !== "string" || !re.test(event.command)) return [];
    const oneLine = event.command.replace(/\s+/g, " ").trim();
    return [`${event.tool}: ${oneLine.length > 50 ? `${oneLine.slice(0, 49)}…` : oneLine}`];
  };

  const hits: { concept: MemoryNode; evidence: string[] }[] = [];
  for (const node of nodes) {
    if (node.kind !== "entity" || !node.recognizers || node.recognizers.length === 0 || isSuperseded(node)) continue;
    const evidence = [...new Set(node.recognizers.flatMap(evidenceFor))];
    if (evidence.length > 0) hits.push({ concept: node, evidence });
  }
  if (hits.length === 0) return new Map();

  const live = new Set(
    filterLive(
      hits.map((h) => ({ node: h.concept, matchedFiles: new Set<string>() })),
      { nodes, repoState, now: opts.now, locator: opts.locator },
    ).map((c) => c.node.id),
  );
  return new Map(hits.filter((h) => live.has(h.concept.id)).map((h) => [h.concept.id, h]));
}

/**
 * A concept reference an agent (or a stored memory) holds — a full id, or a
 * unique id prefix of 8+ chars (the form injections print) — resolved to the
 * live concept tip. Throws with a message written for the agent fixing the
 * call: an unknown id, an ambiguous prefix, a node that is not a concept (an
 * entity with recognizers), or a concept that is no longer current.
 */
export function resolveConcept(nodes: readonly MemoryNode[], ref: string, now: string = new Date().toISOString()): MemoryNode {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let found = byId.get(ref);
  if (!found && ref.length >= 8) {
    const prefixed = nodes.filter((n) => n.kind === "entity" && n.id.startsWith(ref));
    if (prefixed.length > 1) throw new Error(`concept "${ref}" is ambiguous (matches ${prefixed.map((n) => n.id).join(", ")}) — give a longer id`);
    found = prefixed[0];
  }
  if (!found) throw new Error(`unknown concept "${ref}" — a concept is an entity node with recognizers; find ids with memory_search`);
  const tip = walkToTip(found, byId);
  if (tip.kind !== "entity" || !tip.recognizers || tip.recognizers.length === 0) {
    throw new Error(`"${ref}" is not a concept — a concept is an entity node with recognizers (path/symbol/event)`);
  }
  if (!isCurrent(tip, now)) throw new Error(`concept "${ref}" is not current (retired or expired) — link to a live concept`);
  return tip;
}
