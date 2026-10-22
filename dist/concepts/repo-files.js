import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ANCHOR_STRATEGY_BY_EXTENSION, extensionOf } from "../anchor/locate-any.js";
import { defaultLocator } from "../anchor/symbols.js";
import { globToRegExp } from "./glob.js";
/**
 * The repo-wide half of concept matching: the questions a *write* or the
 * *worklist* asks ("does this concept match anything at all?"), as opposed to
 * the hook path's per-event question (concept-index.ts), which never scans the
 * repo. A scan here is acceptable — capture and the worklist are on-demand —
 * and stays bounded: tracked files only when git is available, a capped walk
 * otherwise.
 */
const WALK_SKIP = new Set([".git", "node_modules", ".nocetta", "dist", "coverage"]);
const WALK_FILE_CAP = 50_000;
/** Repo-relative posix paths of the repo's files. With a `.git` present this
 * is `git ls-files` (tracked + untracked-but-not-ignored: what a concept's
 * author means by "the repo"); otherwise a capped directory walk skipping
 * VCS/vendor/build directories. */
export function listRepoFiles(repoRoot) {
    if (existsSync(join(repoRoot, ".git"))) {
        try {
            const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
                cwd: repoRoot,
                encoding: "utf8",
                maxBuffer: 64 * 1024 * 1024,
                stdio: ["ignore", "pipe", "ignore"],
            });
            return out
                .split("\0")
                .filter((p) => p.length > 0 && existsSync(join(repoRoot, p)))
                .sort();
        }
        catch {
            // git missing or the index unreadable: the walk below is the honest fallback.
        }
    }
    const files = [];
    const walk = (rel) => {
        if (files.length >= WALK_FILE_CAP)
            return;
        let entries;
        try {
            entries = readdirSync(join(repoRoot, rel), { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (WALK_SKIP.has(entry.name))
                continue;
            const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (entry.isDirectory())
                walk(path);
            else if (entry.isFile())
                files.push(path);
        }
    };
    walk("");
    return files.sort();
}
export function isFileBased(recognizer) {
    return recognizer.type === "path" || recognizer.type === "symbol";
}
/** Files matched by the set's `path` recognizers. The identical-set check
 * between concepts compares exactly this (symbol matching would cost a parse
 * per file for a comparison that path sets already settle). */
export function pathMatchSet(recognizers, files) {
    const matched = new Set();
    for (const r of recognizers) {
        if (r.type !== "path")
            continue;
        const re = globToRegExp(r.pattern);
        for (const f of files)
            if (re.test(f))
                matched.add(f);
    }
    return matched;
}
function safeRegExp(source) {
    try {
        return new RegExp(source);
    }
    catch {
        return null;
    }
}
/** True when the recognizer set matches at least one file. Path recognizers
 * are cheap string tests; symbol recognizers parse code files (extension
 * routed through the one ANCHOR_STRATEGY_BY_EXTENSION registry) and stop at
 * the first hit. */
export function matchesAnyFile(recognizers, files, readSource, locator = defaultLocator) {
    if (pathMatchSet(recognizers, files).size > 0)
        return true;
    for (const r of recognizers) {
        if (r.type !== "symbol")
            continue;
        const re = safeRegExp(r.name);
        if (!re)
            continue;
        for (const f of files) {
            if (ANCHOR_STRATEGY_BY_EXTENSION[extensionOf(f)] !== "code")
                continue;
            const source = readSource(f);
            if (source === undefined)
                continue;
            try {
                if (locator.extractSymbols(f, source).some((s) => re.test(s.name) && (r.kind === undefined || s.kind === r.kind)))
                    return true;
            }
            catch {
                // an unparseable file matches nothing
            }
        }
    }
    return false;
}
/** The disk reader the repo-wide checks default to: absent or unreadable is
 * `undefined`, an honest miss rather than a guess (same stance as loadRepoState). */
export function diskReader(repoRoot) {
    return (path) => {
        try {
            return readFileSync(join(repoRoot, path), "utf8");
        }
        catch {
            return undefined;
        }
    };
}
/**
 * Cheap near-misses for a path pattern that matched nothing: files under the
 * pattern's literal directory prefix (shrinking toward the root until some
 * exist), preferring ones sharing the pattern's extension. A hint for the
 * human/agent fixing the pattern, not a suggestion engine — at most `limit`.
 */
export function nearMisses(pattern, files, limit = 3) {
    const glob = pattern.replace(/^\.\//, "");
    const firstWild = glob.search(/[*?]/);
    const literal = firstWild === -1 ? glob : glob.slice(0, firstWild);
    let dir = literal.includes("/") ? literal.slice(0, literal.lastIndexOf("/") + 1) : "";
    const ext = extensionOf(glob);
    for (;;) {
        const under = files.filter((f) => f.startsWith(dir));
        if (under.length > 0 || dir === "") {
            const same = ext ? under.filter((f) => f.endsWith(ext)) : [];
            return (same.length > 0 ? same : under).slice(0, limit);
        }
        const trimmed = dir.slice(0, -1);
        dir = trimmed.includes("/") ? trimmed.slice(0, trimmed.lastIndexOf("/") + 1) : "";
    }
}
