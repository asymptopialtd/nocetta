import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { extensionOf, ANCHOR_STRATEGY_BY_EXTENSION } from "../anchor/locate-any.js";
import { activeConcepts, conceptLabel } from "../concepts/concept-index.js";
import { loadRepoState, open } from "../facade/open.js";
import { rankedSearch } from "../retrieval/search.js";
import { appendRecall } from "./log.js";
import { selectStructuralRecall } from "./push-recall.js";
import { priorInjectionsFor } from "./user-prompt-submit-hook.js";
/** Sources a symbol recognizer may need: only the signal files, read from
 * disk, only code files, and bounded — a hook must stay cheap and a 50 MB
 * generated file is not worth parsing. */
const MAX_SIGNAL_FILES = 20;
const MAX_SIGNAL_FILE_BYTES = 1_000_000;
function readSignalSource(repoRoot, path) {
    try {
        const full = join(repoRoot, path);
        if (statSync(full).size > MAX_SIGNAL_FILE_BYTES)
            return undefined;
        return readFileSync(full, "utf8");
    }
    catch {
        return undefined;
    }
}
const SUMMARY_CAP = 200;
/** The one-line summary an injection quotes: the node's own, else the first
 * body line — never the whole body (recall previews, the agent pulls detail). */
function summaryOf(pick) {
    const text = pick.node.summary?.trim() || pick.node.body.trim().split("\n", 1)[0] || "(no summary)";
    return text.length > SUMMARY_CAP ? `${text.slice(0, SUMMARY_CAP - 1).trimEnd()}…` : text;
}
/**
 * One injection line, in the cooperative framing the UserPromptSubmit hook
 * uses: dismissible background naming what it is, why it surfaced, and how to
 * pull the detail — never an instruction. An `invariant` is called a rule (a
 * user-stated directive), anything else a belief. A concept pick cites the
 * narrowest matched concept and its first piece of evidence; an anchor pick
 * cites the file it is anchored to.
 */
export function injectionLine(pick, matches, conceptBreadth) {
    const noun = pick.node.authority === "invariant" ? "rule" : "belief";
    const tail = `— "${summaryOf(pick)}" (id ${pick.node.id.slice(0, 8)}); ignore if off-topic, or memory_search to pull the detail.`;
    if (pick.source === "concept") {
        const narrowest = [...(pick.matchedConcepts ?? [])]
            .filter((id) => matches.has(id))
            .sort((a, b) => (conceptBreadth.get(a) ?? Infinity) - (conceptBreadth.get(b) ?? Infinity) || a.localeCompare(b))[0];
        const match = narrowest !== undefined ? matches.get(narrowest) : undefined;
        if (match)
            return `nocetta: a current ${noun} for [[${conceptLabel(match.concept)}]] (matched ${match.evidence[0]}) ${tail}`;
    }
    const file = pick.matchedFiles?.[0];
    return `nocetta: a current ${noun} ${file ? `anchored to ${file} ` : ""}${tail}`;
}
/**
 * Run one event through the concept pipeline and return the additionalContext
 * to inject, or null for silence. Logs an `inject` event per pick (session +
 * agent + source) — that log is what makes the next event's dedup, and the
 * ledger, work. Throws only on a store that cannot be read; the CLI shell
 * treats any throw as a no-op (hooks never fail the turn).
 */
export function recallForEvent(repoRoot, req, now = new Date().toISOString()) {
    if (!req.session)
        return null;
    const nodes = open(repoRoot).nodes();
    // Anchored files plus the files the signals name — the latter only so
    // symbol recognizers can parse them; absent/unreadable stays absent.
    const state = new Map(loadRepoState(repoRoot, nodes));
    const signalPaths = [...new Set([...(req.signals.paths ?? []), ...req.anchorPaths])].slice(0, MAX_SIGNAL_FILES);
    for (const path of signalPaths) {
        if (state.has(path) || ANCHOR_STRATEGY_BY_EXTENSION[extensionOf(path)] !== "code")
            continue;
        const source = readSignalSource(repoRoot, path);
        if (source !== undefined)
            state.set(path, source);
    }
    const matches = activeConcepts(nodes, state, req.signals, { now });
    const conceptBreadth = new Map([...matches].map(([id, m]) => [id, m.concept.recognizers?.length ?? 0]));
    const candidates = rankedSearch(nodes, state, {
        filesInPlay: [...req.anchorPaths],
        conceptsInPlay: [...matches.keys()],
        trigger: req.trigger,
        now,
    });
    const picks = selectStructuralRecall(candidates, priorInjectionsFor(repoRoot, req.session, req.agent), { conceptBreadth });
    if (picks.length === 0)
        return null;
    for (const pick of picks) {
        appendRecall(repoRoot, {
            t: now,
            kind: "inject",
            ids: [pick.node.id],
            session: req.session,
            ...(req.agent ? { agent: req.agent } : {}),
            score: pick.score,
            source: pick.source,
        });
    }
    return picks.map((pick) => injectionLine(pick, matches, conceptBreadth)).join("\n");
}
