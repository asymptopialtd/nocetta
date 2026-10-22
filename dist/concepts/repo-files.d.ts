import type { SymbolLocator } from "../anchor/locator.js";
import type { Recognizer } from "../store/types.js";
/** Repo-relative posix paths of the repo's files. With a `.git` present this
 * is `git ls-files` (tracked + untracked-but-not-ignored: what a concept's
 * author means by "the repo"); otherwise a capped directory walk skipping
 * VCS/vendor/build directories. */
export declare function listRepoFiles(repoRoot: string): string[];
export declare function isFileBased(recognizer: Recognizer): boolean;
/** Files matched by the set's `path` recognizers. The identical-set check
 * between concepts compares exactly this (symbol matching would cost a parse
 * per file for a comparison that path sets already settle). */
export declare function pathMatchSet(recognizers: readonly Recognizer[], files: readonly string[]): Set<string>;
/** True when the recognizer set matches at least one file. Path recognizers
 * are cheap string tests; symbol recognizers parse code files (extension
 * routed through the one ANCHOR_STRATEGY_BY_EXTENSION registry) and stop at
 * the first hit. */
export declare function matchesAnyFile(recognizers: readonly Recognizer[], files: readonly string[], readSource: (path: string) => string | undefined, locator?: SymbolLocator): boolean;
/** The disk reader the repo-wide checks default to: absent or unreadable is
 * `undefined`, an honest miss rather than a guess (same stance as loadRepoState). */
export declare function diskReader(repoRoot: string): (path: string) => string | undefined;
/**
 * Cheap near-misses for a path pattern that matched nothing: files under the
 * pattern's literal directory prefix (shrinking toward the root until some
 * exist), preferring ones sharing the pattern's extension. A hint for the
 * human/agent fixing the pattern, not a suggestion engine — at most `limit`.
 */
export declare function nearMisses(pattern: string, files: readonly string[], limit?: number): string[];
