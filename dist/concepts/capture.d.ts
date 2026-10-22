import type { SymbolLocator } from "../anchor/locator.js";
import type { MemoryNode, NodeKind, Recognizer, Trigger } from "../store/types.js";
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
export declare function checkConceptFields(req: ConceptFieldsRequest, nodes: readonly MemoryNode[], opts?: ConceptFieldsOptions): ConceptFields;
