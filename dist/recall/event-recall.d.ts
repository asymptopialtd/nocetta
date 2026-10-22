import type { ConceptMatch, ConceptSignals } from "../concepts/concept-index.js";
import type { Trigger } from "../store/types.js";
import type { PushRecallPick } from "./push-recall.js";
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
/**
 * One injection line, in the cooperative framing the UserPromptSubmit hook
 * uses: dismissible background naming what it is, why it surfaced, and how to
 * pull the detail — never an instruction. An `invariant` is called a rule (a
 * user-stated directive), anything else a belief. A concept pick cites the
 * narrowest matched concept and its first piece of evidence; an anchor pick
 * cites the file it is anchored to.
 */
export declare function injectionLine(pick: PushRecallPick, matches: ReadonlyMap<string, ConceptMatch>, conceptBreadth: ReadonlyMap<string, number>): string;
/**
 * Run one event through the concept pipeline and return the additionalContext
 * to inject, or null for silence. Logs an `inject` event per pick (session +
 * agent + source) — that log is what makes the next event's dedup, and the
 * ledger, work. Throws only on a store that cannot be read; the CLI shell
 * treats any throw as a no-op (hooks never fail the turn).
 */
export declare function recallForEvent(repoRoot: string, req: EventRecallRequest, now?: string): string | null;
