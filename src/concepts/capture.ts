import type { SymbolLocator } from "../anchor/locator.js";
import { isCurrent } from "../store/index-file.js";
import { recognizerProblems } from "../store/validate.js";
import type { MemoryNode, NodeKind, Recognizer, Trigger } from "../store/types.js";
import { resolveConcept } from "./concept-index.js";
import { diskReader, isFileBased, listRepoFiles, matchesAnyFile, nearMisses, pathMatchSet } from "./repo-files.js";

/**
 * Write-time validation of the concept fields on a remember request. A
 * concept that can never fire, or that duplicates another, is not a harmless
 * mistake: it is dead weight at best and, at worst, a second source of the
 * same injection — so it is refused here, with a message the agent can fix
 * the call from, rather than accepted and left for the worklist.
 */

export interface ConceptFieldsRequest {
  kind: NodeKind;
  concepts?: string[];
  triggers?: Trigger[];
  recognizers?: Recognizer[];
  /** The node this write supersedes, if any — never a duplicate of itself. */
  supersedes?: string;
}

export interface ConceptFieldsOptions {
  /** Where the repo lives; the file universe is listed from it unless
   * `listFiles` is given. */
  repoRoot?: string;
  /** Injection point for tests / hosts that hold their own file list. */
  listFiles?: () => string[];
  readArtifact?: (path: string) => string | undefined;
  locator?: SymbolLocator;
  now?: string;
}

/** The validated, normalized concept fields — each present only when the
 * request supplied it (an empty list is "absent", never written as `[]`). */
export interface ConceptFields {
  concepts?: string[];
  triggers?: Trigger[];
  recognizers?: Recognizer[];
}

const TRIGGER_VALUES: readonly Trigger[] = ["edit", "delegate", "run"];

function describe(r: Recognizer): string {
  if (r.type === "path") return `path "${r.pattern}"`;
  if (r.type === "symbol") return `symbol /${r.name}/${r.kind ? ` (${r.kind})` : ""}`;
  return `event ${r.tool}${r.command !== undefined ? ` /${r.command}/` : ""}`;
}

/**
 * Throws a "remember: …" Error for any violation, else returns the fields to
 * stamp on the node. Rules, in order:
 * - recognizers are for `entity` nodes only; `concepts`/`triggers` for the
 *   non-entity kinds only, and `triggers` need `concepts`;
 * - every concept ref must resolve to a live concept (ids resolve to their
 *   supersession tip and are stored as that tip);
 * - recognizer shape is validateNode's own; plus a Bash event recognizer must
 *   carry a command (bare "any Bash" would fire on every command) and a
 *   command is Bash-only;
 * - the recognizer set must match at least one file now (path/symbol
 *   recognizers — an event-only concept has no file universe to check);
 * - a new concept's path-match set must not equal a live concept's.
 */
export function checkConceptFields(
  req: ConceptFieldsRequest,
  nodes: readonly MemoryNode[],
  opts: ConceptFieldsOptions = {},
): ConceptFields {
  const out: ConceptFields = {};
  const now = opts.now ?? new Date().toISOString();

  if (req.recognizers !== undefined && req.recognizers.length > 0) {
    if (req.kind !== "entity") {
      throw new Error(
        "remember: recognizers belong on an entity node (the concept itself) — to attach this memory to a concept, pass concepts: [<concept id>]",
      );
    }
    out.recognizers = checkRecognizers(req.recognizers, nodes, req.supersedes, opts, now);
  }

  if (req.concepts !== undefined && req.concepts.length > 0) {
    if (req.kind === "entity") {
      throw new Error("remember: an entity node is a concept itself — concepts links a claim, value or lore-fact to one");
    }
    const tips: string[] = [];
    for (const ref of req.concepts) {
      let tip: MemoryNode;
      try {
        tip = resolveConcept(nodes, ref, now);
      } catch (err) {
        throw new Error(`remember: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!tips.includes(tip.id)) tips.push(tip.id);
    }
    out.concepts = tips;
  }

  if (req.triggers !== undefined && req.triggers.length > 0) {
    if (out.concepts === undefined) {
      throw new Error("remember: triggers say when a concept-linked memory is pushed — pass concepts too, or drop triggers");
    }
    const bad = req.triggers.find((t) => !TRIGGER_VALUES.includes(t));
    if (bad !== undefined) throw new Error(`remember: unknown trigger ${JSON.stringify(bad)} — use edit, delegate, or run`);
    out.triggers = [...new Set(req.triggers)];
  }
  return out;
}

function checkRecognizers(
  recognizers: readonly Recognizer[],
  nodes: readonly MemoryNode[],
  supersedes: string | undefined,
  opts: ConceptFieldsOptions,
  now: string,
): Recognizer[] {
  const problems = recognizerProblems(recognizers);
  for (const r of recognizers) {
    if (r.type === "path" && (r.pattern.startsWith("/") || r.pattern.split("/").includes(".."))) {
      problems.push(`path "${r.pattern}" must be repo-relative (no leading "/" or "..")`);
    }
    if (r.type === "event") {
      if (r.tool === "Bash" && r.command === undefined) {
        problems.push('event Bash needs a command regex — a bare Bash recognizer would put the concept in play on every command');
      }
      if (r.tool !== "Bash" && r.command !== undefined) problems.push(`event ${r.tool}: command applies to Bash only`);
    }
  }
  if (problems.length > 0) throw new Error(`remember: invalid recognizers — ${problems.join("; ")}`);

  if (!recognizers.some(isFileBased)) return [...recognizers]; // event-only: no file universe to check

  let files: string[];
  if (opts.listFiles) files = opts.listFiles();
  else if (opts.repoRoot !== undefined) files = listRepoFiles(opts.repoRoot);
  else throw new Error("remember: recognizers are checked against the repo's files — a repo root is required");
  const readSource = opts.readArtifact ?? (opts.repoRoot !== undefined ? diskReader(opts.repoRoot) : () => undefined);

  if (!matchesAnyFile(recognizers, files, readSource, opts.locator)) {
    const hints = recognizers
      .filter((r): r is Extract<Recognizer, { type: "path" }> => r.type === "path")
      .flatMap((r) => nearMisses(r.pattern, files));
    const near = hints.length > 0 ? ` Nearest files: ${[...new Set(hints)].slice(0, 3).join(", ")}.` : "";
    throw new Error(
      `remember: the recognizers (${recognizers.map(describe).join(", ")}) match zero files in this repo, so the concept could never be in play — fix the pattern.${near}`,
    );
  }

  const mine = pathMatchSet(recognizers, files);
  if (mine.size > 0) {
    for (const other of nodes) {
      if (other.kind !== "entity" || !other.recognizers || other.id === supersedes || !isCurrent(other, now)) continue;
      const theirs = pathMatchSet(other.recognizers, files);
      if (theirs.size === mine.size && [...mine].every((f) => theirs.has(f))) {
        const name = (other.body.trim().split("\n", 1)[0] ?? other.id).trim();
        throw new Error(
          `remember: this concept's path recognizers match exactly the same ${mine.size} file(s) as the existing concept [[${name}]] (id ${other.id.slice(0, 8)}) — add as alias of [[${name}]] instead, ` +
            "rather than keeping two concepts for one set of files",
        );
      }
    }
  }
  return [...recognizers];
}
