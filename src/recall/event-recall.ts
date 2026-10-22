import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { extensionOf, ANCHOR_STRATEGY_BY_EXTENSION } from "../anchor/locate-any.js";
import { activeConcepts, conceptLabel } from "../concepts/concept-index.js";
import type { ConceptMatch, ConceptSignals } from "../concepts/concept-index.js";
import { loadRepoState, open } from "../facade/open.js";
import { rankedSearch } from "../retrieval/search.js";
import type { Trigger } from "../store/types.js";
import { appendRecall } from "./log.js";
import { selectStructuralRecall } from "./push-recall.js";
import type { PushRecallPick } from "./push-recall.js";
import { priorInjectionsFor } from "./user-prompt-submit-hook.js";

/**
 * The shared I/O shell of the tool-event hooks (PostToolUse, SubagentStart):
 * both turn "something happened" into concept signals, ask the concept index
 * which concepts are in play, rank the memories linked to them (plus, for an
 * edit, those anchored to the edited file), and inject at most
 * MAX_INJECTIONS_PER_EVENT of what per-context dedup admits. The pure
 * decisions live in concept-index.ts / push-recall.ts / retrieval; this file
 * only reads the store and sources, folds the log, and writes what it injects.
 *
 * Unlike UserPromptSubmit there is no keyword path: an event has no prompt
 * to search, so the only thing that can speak is structural evidence.
 */

export interface EventRecallRequest {
  /** Claude Code session; without one per-context dedup is impossible, and a
   * hook that fires on every edit must not nag — so no session, no
   * injection (silence is the resting state). */
  session?: string;
  /** Subagent id; absent = main. Keys dedup together with the session. */
  agent?: string;
  signals: ConceptSignals;
  /** Files whose anchored memories are candidates in their own right (the
   * edit hook's "memories anchored to the edited file"). */
  anchorPaths: readonly string[];
  /** Which moment this is; filters concept-linked memories by their triggers. */
  trigger: Trigger;
}

/** Sources a symbol recognizer may need: only the signal files, read from
 * disk, only code files, and bounded — a hook must stay cheap and a 50 MB
 * generated file is not worth parsing. */
const MAX_SIGNAL_FILES = 20;
const MAX_SIGNAL_FILE_BYTES = 1_000_000;

function readSignalSource(repoRoot: string, path: string): string | undefined {
  try {
    const full = join(repoRoot, path);
    if (statSync(full).size > MAX_SIGNAL_FILE_BYTES) return undefined;
    return readFileSync(full, "utf8");
  } catch {
    return undefined;
  }
}

const SUMMARY_CAP = 200;

/** The one-line summary an injection quotes: the node's own, else the first
 * body line — never the whole body (recall previews, the agent pulls detail). */
function summaryOf(pick: PushRecallPick): string {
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
export function injectionLine(pick: PushRecallPick, matches: ReadonlyMap<string, ConceptMatch>, conceptBreadth: ReadonlyMap<string, number>): string {
  const noun = pick.node.authority === "invariant" ? "rule" : "belief";
  const tail = `— "${summaryOf(pick)}" (id ${pick.node.id.slice(0, 8)}); ignore if off-topic, or memory_search to pull the detail.`;
  if (pick.source === "concept") {
    const narrowest = [...(pick.matchedConcepts ?? [])]
      .filter((id) => matches.has(id))
      .sort((a, b) => (conceptBreadth.get(a) ?? Infinity) - (conceptBreadth.get(b) ?? Infinity) || a.localeCompare(b))[0];
    const match = narrowest !== undefined ? matches.get(narrowest) : undefined;
    if (match) return `nocetta: a current ${noun} for [[${conceptLabel(match.concept)}]] (matched ${match.evidence[0]}) ${tail}`;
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
export function recallForEvent(repoRoot: string, req: EventRecallRequest, now: string = new Date().toISOString()): string | null {
  if (!req.session) return null;
  const nodes = open(repoRoot).nodes();

  // Anchored files plus the files the signals name — the latter only so
  // symbol recognizers can parse them; absent/unreadable stays absent.
  const state = new Map(loadRepoState(repoRoot, nodes));
  const signalPaths = [...new Set([...(req.signals.paths ?? []), ...req.anchorPaths])].slice(0, MAX_SIGNAL_FILES);
  for (const path of signalPaths) {
    if (state.has(path) || ANCHOR_STRATEGY_BY_EXTENSION[extensionOf(path)] !== "code") continue;
    const source = readSignalSource(repoRoot, path);
    if (source !== undefined) state.set(path, source);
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
  if (picks.length === 0) return null;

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
