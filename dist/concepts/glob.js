/**
 * A small, dependency-free glob → RegExp for `path` recognizers. Deliberately
 * tiny: a concept's path pattern is `test/**\/*.test.ts` or `game/*_test.go`,
 * not a shell — so the whole dialect is `**` (any depth, including none),
 * `*` (within one path segment), `?` (one non-separator char), and literals.
 * No brace sets, no negation, no character classes: every feature added is a
 * way for a pattern to match something its author did not mean, and a
 * recognizer that over-matches is the noise this product is built to avoid.
 *
 * Matching is against repo-relative posix paths and is case-sensitive, like
 * the anchors it sits beside.
 */
export function globToRegExp(pattern) {
    const glob = pattern.replace(/^\.\//, "");
    let out = "";
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === "*") {
            if (glob[i + 1] === "*") {
                // `**/` = zero or more whole directories (so `**/x.ts` also matches a
                // root-level `x.ts`); a bare `**` = anything, separators included.
                if (glob[i + 2] === "/") {
                    out += "(?:.*/)?";
                    i += 2;
                }
                else {
                    out += ".*";
                    i += 1;
                }
            }
            else {
                out += "[^/]*";
            }
        }
        else if (c === "?") {
            out += "[^/]";
        }
        else {
            out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${out}$`);
}
export function matchesGlob(pattern, path) {
    return globToRegExp(pattern).test(path);
}
