import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { extensionOf, ANCHOR_STRATEGY_BY_EXTENSION } from "../anchor/locate-any.js";
import type { SymbolLocator } from "../anchor/locator.js";
import { defaultLocator } from "../anchor/symbols.js";
import type { ConceptSignals } from "../concepts/concept-index.js";
import { recallForEvent } from "./event-recall.js";
import { appendRecall } from "./log.js";
import { isOff } from "./user-prompt-submit-hook.js";

/** The slice of the Claude Code PostToolUse stdin payload this uses. Inside a
 * subagent the payload also carries `agent_id`/`agent_type`; their absence is
 * the main session. */
export interface PostToolUseHookInput {
  session_id?: string;
  agent_id?: string;
  agent_type?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

export type ToolEventHookOutput = {
  hookSpecificOutput: { hookEventName: "PostToolUse" | "SubagentStart"; additionalContext: string };
};

export interface PostToolUseHookResult {
  /** The JSON to print, or null — silence is the resting state. */
  output: ToolEventHookOutput | null;
}

/** Tools whose input names the file they changed. NotebookEdit's field is
 * `notebook_path`; the rest use `file_path`. */
const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** Cap on how many occurrences of an edit's text are located (replace_all can
 * match dozens; the first few already name the enclosing symbols). */
const MAX_OCCURRENCES = 5;

function editedPathOf(input: PostToolUseHookInput, repoRoot: string): string | null {
  const raw = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof raw !== "string" || raw.length === 0) return null;
  const rel = relative(repoRoot, resolve(input.cwd ?? repoRoot, raw)).split("\\").join("/");
  return rel.length === 0 || rel.startsWith("..") ? null : rel; // outside the repo: not ours
}

/** The text an Edit/MultiEdit left in the file at the edit's location. A
 * PostToolUse hook runs AFTER the edit, so `old_string` is usually gone from
 * the file — what marks the edit's location now is `new_string`; `old_string`
 * is only the fallback for a pure deletion (empty new_string), where it can
 * still locate the spot if it happens to occur elsewhere. */
function editNeedles(input: PostToolUseHookInput): string[] {
  const tool = input.tool_input ?? {};
  const edits: unknown[] = input.tool_name === "MultiEdit" && Array.isArray(tool.edits) ? tool.edits : [tool];
  const needles: string[] = [];
  for (const edit of edits) {
    if (typeof edit !== "object" || edit === null) continue;
    const { old_string: oldString, new_string: newString } = edit as Record<string, unknown>;
    const needle = typeof newString === "string" && newString.length > 0 ? newString : oldString;
    if (typeof needle === "string" && needle.length > 0) needles.push(needle);
  }
  return needles;
}

/**
 * Names of the symbols whose span encloses any occurrence of `needles` in the
 * post-edit `source` — class AND method when the edit is inside a method.
 * Best-effort by design: an unparseable file, an extension with no code
 * extractor, or a needle that cannot be found yields no names, and "no names"
 * means symbol recognizers stay silent for that edit (when in doubt, silence).
 */
export function enclosingSymbolNames(
  path: string,
  source: string,
  needles: readonly string[],
  locator: SymbolLocator = defaultLocator,
): string[] {
  if (ANCHOR_STRATEGY_BY_EXTENSION[extensionOf(path)] !== "code") return [];
  let symbols;
  try {
    symbols = locator.extractSymbols(path, source);
  } catch {
    return [];
  }
  const names = new Set<string>();
  for (const needle of needles) {
    let from = 0;
    for (let n = 0; n < MAX_OCCURRENCES; n++) {
      const at = source.indexOf(needle, from);
      if (at === -1) break;
      for (const s of symbols) if (s.startIndex <= at && at < s.endIndex) names.add(s.name);
      from = at + needle.length;
    }
  }
  return [...names];
}

/**
 * PostToolUse: after an edit tool or a Bash command, push at most two current
 * memories — concept-linked ones whose triggers admit this moment (`edit` for
 * a file tool, `run` for Bash) plus those anchored to the edited file — as
 * dismissible background. Also records a `touch` event (session, agent, file)
 * for edits: the evidence memory_remember later reads to suggest which concept
 * a new memory belongs to.
 *
 * Signals: the edited file (+ best-effort enclosing symbols of the edit,
 * Edit/MultiEdit only — a Write names no region, so symbol recognizers see
 * every symbol of the new file) or the Bash command. Anything unreadable,
 * outside the repo, or without a session is a silent no-op.
 */
export function runPostToolUseHook(repoRoot: string, input: PostToolUseHookInput): PostToolUseHookResult {
  if (isOff()) return { output: null };
  const tool = input.tool_name;
  if (!tool) return { output: null };

  let signals: ConceptSignals;
  let anchorPaths: string[] = [];
  let trigger: "edit" | "run";
  if (tool === "Bash") {
    const command = input.tool_input?.command;
    if (typeof command !== "string" || command.trim().length === 0) return { output: null };
    signals = { event: { tool, command } };
    trigger = "run";
  } else if (FILE_TOOLS.has(tool)) {
    const path = editedPathOf(input, repoRoot);
    if (path === null) return { output: null };
    appendRecall(repoRoot, {
      t: new Date().toISOString(),
      kind: "touch",
      ids: [],
      paths: [path],
      session: input.session_id,
      ...(input.agent_id ? { agent: input.agent_id } : {}),
    });
    signals = { paths: [path], event: { tool } };
    anchorPaths = [path];
    trigger = "edit";
    if (tool === "Edit" || tool === "MultiEdit") {
      // Scope symbol recognizers to the edit's own region. Reads the
      // post-edit file here (not via recallForEvent) because the needle search
      // needs the same source the symbols are extracted from.
      const source = readPost(repoRoot, path);
      const needles = editNeedles(input);
      signals = {
        ...signals,
        editedSymbols: { [path]: source !== undefined ? enclosingSymbolNames(path, source, needles) : [] },
      };
    }
  } else {
    return { output: null };
  }

  const additionalContext = recallForEvent(repoRoot, {
    session: input.session_id,
    agent: input.agent_id,
    signals,
    anchorPaths,
    trigger,
  });
  return {
    output: additionalContext === null ? null : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } },
  };
}

function readPost(repoRoot: string, path: string): string | undefined {
  try {
    return readFileSync(join(repoRoot, path), "utf8");
  } catch {
    return undefined;
  }
}
