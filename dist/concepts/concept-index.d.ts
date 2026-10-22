import type { SymbolLocator } from "../anchor/locator.js";
import type { RepoState } from "../drift/repo-state.js";
import type { MemoryNode } from "../store/types.js";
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
    event?: {
        tool: string;
        command?: string;
    };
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
/** Short label for a concept in injection text: the first line of its body
 * (an entity's canonical name), capped so a long body can't bloat a hook line. */
export declare function conceptLabel(concept: MemoryNode): string;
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
export declare function activeConcepts(nodes: MemoryNode[], repoState: RepoState, signals: ConceptSignals, opts?: ConceptIndexOptions): Map<string, ConceptMatch>;
/**
 * A concept reference an agent (or a stored memory) holds — a full id, or a
 * unique id prefix of 8+ chars (the form injections print) — resolved to the
 * live concept tip. Throws with a message written for the agent fixing the
 * call: an unknown id, an ambiguous prefix, a node that is not a concept (an
 * entity with recognizers), or a concept that is no longer current.
 */
export declare function resolveConcept(nodes: readonly MemoryNode[], ref: string, now?: string): MemoryNode;
