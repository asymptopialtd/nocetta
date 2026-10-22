const KINDS = new Set(["claim", "value", "entity", "lore-fact"]);
const AUTHORITIES = new Set(["invariant", "default"]);
const EDGE_TYPES = new Set(["anchored-to", "superseded-by", "supersedes", "restates"]);
const TRIGGERS = new Set(["edit", "delegate", "run"]);
/** The kinds a code extractor emits; "content-span" is the markdown locator's
 * and never a symbol a recognizer can name. */
const SYMBOL_KINDS = new Set(["function", "class", "method", "const"]);
// Shape first, then parseability: Date.parse alone accepts loose English forms
// ("Jan 1, 2026"), and the shape check is what rejects them. Impossible months
// ("2026-13-01") then fail the parse. An overflow day ("2026-02-31") rolls
// forward silently — accepted, an obscure enough hand-edit not to armor
// against.
const ISO_8601 = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?([Zz]|[+-]\d{2}:?\d{2})?)?$/;
function isIsoTimestamp(value) {
    return typeof value === "string" && ISO_8601.test(value) && !Number.isNaN(Date.parse(value));
}
function typeName(value) {
    if (value === null)
        return "null";
    if (Array.isArray(value))
        return "array";
    return typeof value;
}
function isMapping(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function checkAnchor(value, index, reasons) {
    if (!isMapping(value)) {
        reasons.push(`anchor ${index} is not a key-value mapping (got ${typeName(value)})`);
        return;
    }
    for (const field of ["locator", "hash", "artifactPath"]) {
        const v = value[field];
        if (v === undefined)
            reasons.push(`anchor ${index}: missing ${field}`);
        else if (typeof v !== "string" || v.length === 0)
            reasons.push(`anchor ${index}: ${field} must be a non-empty string`);
    }
}
function checkEdge(value, index, reasons) {
    if (!isMapping(value)) {
        reasons.push(`edge ${index} is not a key-value mapping (got ${typeName(value)})`);
        return;
    }
    if (value.type === undefined)
        reasons.push(`edge ${index}: missing type`);
    else if (typeof value.type !== "string")
        reasons.push(`edge ${index}: type must be a string`);
    else if (!EDGE_TYPES.has(value.type))
        reasons.push(`edge ${index}: unknown type: ${JSON.stringify(value.type)}`);
    const target = value.target;
    if (target === undefined)
        reasons.push(`edge ${index}: missing target`);
    else if (typeof target !== "string" || target.length === 0)
        reasons.push(`edge ${index}: target must be a non-empty string`);
}
function nonEmptyString(value) {
    return typeof value === "string" && value.length > 0;
}
function compiles(source) {
    try {
        new RegExp(source);
        return true;
    }
    catch {
        return false;
    }
}
/** Shape only: a hand-edited recognizer with an unknown type or a regex that
 * cannot compile would otherwise throw (or silently never match) inside a
 * hook; quarantining the file surfaces it in the worklist instead. Whether a
 * recognizer matches anything is a capture-time/worklist question, not a
 * parse one. */
function checkRecognizer(value, index, reasons) {
    if (!isMapping(value)) {
        reasons.push(`recognizer ${index} is not a key-value mapping (got ${typeName(value)})`);
        return;
    }
    if (value.type === "path") {
        if (!nonEmptyString(value.pattern))
            reasons.push(`recognizer ${index}: path needs a non-empty pattern`);
    }
    else if (value.type === "symbol") {
        if (!nonEmptyString(value.name))
            reasons.push(`recognizer ${index}: symbol needs a non-empty name`);
        else if (!compiles(value.name))
            reasons.push(`recognizer ${index}: symbol name is not a valid regex: ${JSON.stringify(value.name)}`);
        if (value.kind !== undefined && (typeof value.kind !== "string" || !SYMBOL_KINDS.has(value.kind))) {
            reasons.push(`recognizer ${index}: unknown symbol kind: ${JSON.stringify(value.kind)}`);
        }
    }
    else if (value.type === "event") {
        if (!nonEmptyString(value.tool))
            reasons.push(`recognizer ${index}: event needs a non-empty tool`);
        if (value.command !== undefined && (typeof value.command !== "string" || !compiles(value.command))) {
            reasons.push(`recognizer ${index}: event command is not a valid regex: ${JSON.stringify(value.command)}`);
        }
    }
    else {
        reasons.push(`recognizer ${index}: unknown type: ${JSON.stringify(value.type)}`);
    }
}
/** Per-recognizer shape reasons for a candidate recognizer list — the same
 * checks validateNode applies to a file, reusable by capture so a write is
 * refused for exactly what a read would quarantine. */
export function recognizerProblems(recognizers) {
    if (!Array.isArray(recognizers))
        return [`recognizers must be an array (got ${typeName(recognizers)})`];
    const reasons = [];
    recognizers.forEach((r, i) => checkRecognizer(r, i, reasons));
    return reasons;
}
/**
 * Frontmatter-shape validation for a node read off disk. Returns one
 * human-readable reason per problem, empty when well-formed. Files are truth,
 * so hand-edits are the norm rather than corruption: the reasons are written
 * for the human fixing the file — they name the field and quote the offending
 * value — and the validator never attempts repair or recovery.
 */
export function validateNode(node) {
    if (!isMapping(node))
        return [`frontmatter is not a key-value mapping (got ${typeName(node)})`];
    const fm = node;
    const reasons = [];
    if (fm.id === undefined)
        reasons.push("missing required field: id");
    else if (typeof fm.id !== "string" || fm.id.length === 0)
        reasons.push("id must be a non-empty string");
    if (fm.kind === undefined)
        reasons.push("missing required field: kind");
    else if (typeof fm.kind !== "string")
        reasons.push(`kind must be a string (got ${typeName(fm.kind)})`);
    else if (!KINDS.has(fm.kind))
        reasons.push(`unknown kind: ${JSON.stringify(fm.kind)}`);
    if (fm.scope === undefined)
        reasons.push("missing required field: scope");
    else if (typeof fm.scope !== "string" || fm.scope.length === 0)
        reasons.push("scope must be a non-empty string");
    if (fm.anchors === undefined)
        reasons.push("missing required field: anchors");
    else if (!Array.isArray(fm.anchors))
        reasons.push(`anchors must be an array (got ${typeName(fm.anchors)})`);
    else
        fm.anchors.forEach((anchor, i) => checkAnchor(anchor, i, reasons));
    if (fm.edges === undefined)
        reasons.push("missing required field: edges");
    else if (!Array.isArray(fm.edges))
        reasons.push(`edges must be an array (got ${typeName(fm.edges)})`);
    else
        fm.edges.forEach((edge, i) => checkEdge(edge, i, reasons));
    for (const field of ["validFrom", "txnTime"]) {
        if (fm[field] === undefined)
            reasons.push(`missing required field: ${field}`);
        else if (!isIsoTimestamp(fm[field]))
            reasons.push(`${field} is not an ISO-8601 timestamp: ${JSON.stringify(fm[field])}`);
    }
    if (fm.validTo === undefined)
        reasons.push("missing required field: validTo");
    else if (fm.validTo !== null && !isIsoTimestamp(fm.validTo)) {
        reasons.push(`validTo must be null or an ISO-8601 timestamp: ${JSON.stringify(fm.validTo)}`);
    }
    if (fm.authority === undefined)
        reasons.push("missing required field: authority");
    else if (typeof fm.authority !== "string")
        reasons.push(`authority must be a string (got ${typeName(fm.authority)})`);
    else if (!AUTHORITIES.has(fm.authority))
        reasons.push(`unknown authority: ${JSON.stringify(fm.authority)}`);
    if (fm.overrideReason === undefined)
        reasons.push("missing required field: overrideReason");
    else if (fm.overrideReason !== null && typeof fm.overrideReason !== "string") {
        reasons.push(`overrideReason must be a string or null (got ${typeName(fm.overrideReason)})`);
    }
    if (fm.body === undefined)
        reasons.push("missing required field: body");
    else if (typeof fm.body !== "string")
        reasons.push(`body must be a string (got ${typeName(fm.body)})`);
    if (fm.version !== undefined && typeof fm.version !== "number") {
        reasons.push(`version must be a number (got ${JSON.stringify(fm.version)})`);
    }
    if (fm.summary !== undefined && typeof fm.summary !== "string") {
        reasons.push(`summary must be a string (got ${typeName(fm.summary)})`);
    }
    if (fm.commit !== undefined && typeof fm.commit !== "string") {
        reasons.push(`commit must be a string (got ${typeName(fm.commit)})`);
    }
    if (fm.aliases !== undefined && (!Array.isArray(fm.aliases) || fm.aliases.some((alias) => typeof alias !== "string"))) {
        reasons.push("aliases must be an array of strings");
    }
    if (fm.concepts !== undefined && (!Array.isArray(fm.concepts) || fm.concepts.some((c) => typeof c !== "string" || c.length === 0))) {
        reasons.push("concepts must be an array of non-empty node-id strings");
    }
    if (fm.triggers !== undefined) {
        if (!Array.isArray(fm.triggers))
            reasons.push(`triggers must be an array (got ${typeName(fm.triggers)})`);
        else
            for (const t of fm.triggers) {
                if (typeof t !== "string" || !TRIGGERS.has(t))
                    reasons.push(`unknown trigger: ${JSON.stringify(t)}`);
            }
    }
    if (fm.recognizers !== undefined) {
        if (!Array.isArray(fm.recognizers))
            reasons.push(`recognizers must be an array (got ${typeName(fm.recognizers)})`);
        else
            fm.recognizers.forEach((r, i) => checkRecognizer(r, i, reasons));
    }
    return reasons;
}
