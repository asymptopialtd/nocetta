import { open } from "../facade/open.js";
import { appendRecall, readRecallLog } from "./log.js";

/** The slice of the Claude Code Stop / SubagentStop stdin payload this uses.
 * Neither event lists the turn's tool calls, so what the agent edited comes
 * from the `touch` events the PostToolUse hook logged for this context
 * (session + agent); `agent_id` is present on SubagentStop only. */
export interface StopHookInput {
  session_id?: string;
  agent_id?: string;
}

export interface StopHookResult {
  /** Memory ids credited as used — the ack event's ids, [] if none. */
  acked: string[];
}

/**
 * The citation half of rung 2, as a Stop (and SubagentStop) hook: attribute
 * *use* structurally, never by fuzzy text. A memory a search surfaced, whose
 * anchored file this same context then edited, was by nocetta's own anchor
 * semantics load-bearing for that edit — so record an `ack`.
 *
 * Why structural, not text-matching: an answer that merely shares vocabulary
 * with a memory is not evidence it was used, and a false "cited" is exactly the
 * noise that kills trust (noise is a product killer). The surfaced-then-edited
 * signal needs no text inference, no agent burden, and it closes the
 * last-recall gap used_ids leaves (the final recall of a turn has no next
 * search to acknowledge it). Citation-only by design: it records, it never
 * injects a nudge — so a hook that fires every turn adds no noise.
 *
 * Order matters: the edit must come after the surfacing, and one surfacing
 * earns at most one ack (a later ack for the id closes it until a new search
 * surfaces it again). Only `recall` events count as surfacing here, not push
 * `inject`s — the tool-event hooks inject *because* the agent touched the
 * file, so crediting the same touch back would be circular. Pushed memories
 * earn credit the explicit way, via used_ids on a later memory_search.
 */
export function runStopHook(repoRoot: string, input: StopHookInput): StopHookResult {
  if (!input.session_id) return { acked: [] };
  const agent = input.agent_id;
  const events = readRecallLog(repoRoot);

  const lastTouch = new Map<string, string>();
  for (const e of events) {
    if (e.kind !== "touch" || e.session !== input.session_id || e.agent !== agent) continue;
    for (const path of e.paths ?? []) if (e.t > (lastTouch.get(path) ?? "")) lastTouch.set(path, e.t);
  }
  if (lastTouch.size === 0) return { acked: [] };

  const lastRecall = new Map<string, string>();
  const lastAck = new Map<string, string>();
  for (const e of events) {
    const target = e.kind === "recall" ? lastRecall : e.kind === "ack" ? lastAck : null;
    if (target === null) continue;
    for (const id of e.ids) if (e.t > (target.get(id) ?? "")) target.set(id, e.t);
  }
  if (lastRecall.size === 0) return { acked: [] };

  const acked = open(repoRoot)
    .nodes()
    .filter((node) => {
      const surfacedAt = lastRecall.get(node.id);
      if (surfacedAt === undefined || (lastAck.get(node.id) ?? "") >= surfacedAt) return false;
      return node.anchors.some((a) => (lastTouch.get(a.artifactPath) ?? "") > surfacedAt);
    })
    .map((node) => node.id);

  if (acked.length > 0) {
    appendRecall(repoRoot, {
      t: new Date().toISOString(),
      kind: "ack",
      ids: acked,
      session: input.session_id,
      ...(agent ? { agent } : {}),
    });
  }
  return { acked };
}
