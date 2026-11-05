import { existsSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { open } from "../facade/open.js";
import type { Nocetta } from "../facade/open.js";
import { isBareMultiRepoParent, resolveRoot, resolveRootFromArtifact } from "../facade/root.js";

const STORE_MARKER = ".nocetta";
const GIT_MARKER = ".git";

export interface StoreRouterOptions {
  /** The server's launch directory — the base an anchored write's relative
   * artifactPath resolves against, and the start of discovery when the client
   * advertises no roots. Defaults to process.cwd(). */
  base?: string;
  /** NOCETTA_ROOT / --root: when set it FORCES this root for every call and
   * bypasses all per-write resolution (anchored, roots, and the guard). This is
   * the single-project launch's contract and the cross-repo-tooling escape
   * hatch — resolved to an absolute path by the caller. */
  override?: string;
  /** The MCP client's advertised workspace roots as filesystem paths, fetched
   * lazily (the `roots` capability). Undefined/throws when the client doesn't
   * support roots — the router then falls back to discovery from `base`. */
  listRoots?: () => Promise<string[]>;
  /** Store opener; injectable so tests can observe which root each call routes
   * to without touching disk. Defaults to the real facade `open`. */
  openStore?: (root: string) => Nocetta;
}

/**
 * Per-write store resolution for the long-lived MCP server. The server is
 * launched ONCE — often at a parent directory holding many child project repos
 * — but each belief must land in the right project's committed `.nocetta/`
 * store. So the root is resolved per call, from the write itself, never from a
 * single launch-time constant:
 *
 * - override (NOCETTA_ROOT / --root) → that root for everything, path unchanged;
 * - anchored (an artifactPath): walk up from the artifact's own location
 *   (resolveRootFromArtifact), and record the path relative to that store;
 * - unanchored / default (no path hint): the client's advertised roots — one
 *   root wins, several collapse to the single `.git`/`.nocetta` one or else
 *   refuse as ambiguous; no roots capability falls back to discovery from base;
 * - node-id tools (supersede, repair): when the roots are ambiguous, the one
 *   project store that holds the id — the id names its project like a path does;
 * - an explicit `project` hint on the call (resolveProject) → that project's
 *   root, which is also the base its relative paths resolve against. This is
 *   the per-call answer to "ambiguous": a multi-folder workspace names the
 *   project on the call instead of pinning every workspace with NOCETTA_ROOT.
 *
 * Every resolved root passes the bare-multi-repo-parent guard before use, so a
 * write can never silently fragment memory into `<parent>/.nocetta`.
 *
 * Facades are cached per root — one `open()` (one store read) per project the
 * server touches, reused across calls; each facade reloads itself on mutation.
 */
export class StoreRouter {
  private readonly base: string;
  private readonly override?: string;
  private readonly listRoots?: () => Promise<string[]>;
  private readonly openStore: (root: string) => Nocetta;
  private readonly cache = new Map<string, Nocetta>();

  constructor(opts: StoreRouterOptions = {}) {
    this.base = opts.base ?? process.cwd();
    this.override = opts.override;
    this.listRoots = opts.listRoots;
    this.openStore = opts.openStore ?? open;
  }

  private facadeFor(root: string): Nocetta {
    let nc = this.cache.get(root);
    if (nc === undefined) {
      nc = this.openStore(root);
      this.cache.set(root, nc);
    }
    return nc;
  }

  /**
   * Refuse a root that is a bare directory holding child project repos — the
   * exact shape that planted a shared store at the parent. The override is
   * exempt: an explicit root is a deliberate choice, honoured verbatim.
   */
  private guard(root: string): void {
    if (root === this.override) return;
    if (isBareMultiRepoParent(root)) {
      throw new Error(
        `nocetta: "${root}" is not a project — it is a directory holding separate project repos, ` +
          "so a single store here would fragment memory away from each project. " +
          "Anchor the belief (artifact_path) so it routes to its project, set NOCETTA_ROOT to the intended project, " +
          "or launch the server from inside the project.",
      );
    }
  }

  /** The facade for an anchored write/read, resolved from the artifact it names
   * and with the artifactPath rewritten relative to the resolved store. */
  forArtifact(artifactPath: string, project?: string): { nc: Nocetta; artifactPath: string } {
    if (this.override !== undefined) {
      return { nc: this.facadeFor(this.override), artifactPath };
    }
    const resolved = resolveRootFromArtifact(project ?? this.base, artifactPath);
    this.guard(resolved.root);
    return { nc: this.facadeFor(resolved.root), artifactPath: resolved.artifactPath };
  }

  /** The facade for a files_in_play read: routed by the first path (anchors in
   * other projects' stores wouldn't match anyway), with every path rewritten
   * relative to that store so the reverse index can match them. */
  forFiles(files: string[], project?: string): { nc: Nocetta; files: string[] } {
    const base = project ?? this.base;
    if (this.override !== undefined || files.length === 0) {
      const root = this.override ?? resolveRoot({ from: base });
      this.guard(root);
      return { nc: this.facadeFor(root), files };
    }
    const resolved = resolveRootFromArtifact(base, files[0]!);
    this.guard(resolved.root);
    // Every path re-expressed relative to the chosen store: ones inside it
    // match its reverse index, ones elsewhere become a `..`-path that matches
    // nothing (harmless — a file in another project has no anchor here anyway).
    const rebased = files.map((f) => relative(resolved.root, resolve(base, f)).split("\\").join("/"));
    return { nc: this.facadeFor(resolved.root), files: rebased };
  }

  /** The facade for an unanchored write or any path-less tool (keyword search,
   * worklist, as_of). `project` is a root already resolved by resolveProject. */
  async forDefault(project?: string): Promise<{ nc: Nocetta }> {
    const root = project ?? (await this.resolveDefaultRoot());
    this.guard(root);
    return { nc: this.facadeFor(root) };
  }

  /**
   * The facade for a call about one existing node (supersede, repair). The id
   * locates its project the way an artifact path does: when the workspace
   * roots are ambiguous, the single project store holding that id wins. No
   * holder, or several, falls through to the default route and its refusal.
   */
  async forNode(nodeId: string, project?: string): Promise<{ nc: Nocetta }> {
    if (project === undefined && this.override === undefined) {
      const projects = projectRootsOf(await this.clientRoots());
      if (projects.length > 1) {
        const holders = projects.filter((r) => {
          try {
            return this.facadeFor(r).nodes().some((n) => n.id === nodeId);
          } catch {
            return false; // an unreadable store holds nothing we can route to
          }
        });
        if (holders.length === 1) {
          this.guard(holders[0]!);
          return { nc: this.facadeFor(holders[0]!) };
        }
      }
    }
    return this.forDefault(project);
  }

  /**
   * Resolve a call's explicit `project` hint to a store root: the name of an
   * advertised workspace root (its folder name, e.g. "adaptive-learning"), or
   * a path — absolute or relative to base — inside the project, walked up the
   * same way as any other discovery. A hint that names nothing is refused with
   * the candidates rather than guessed (a typo must not plant a store). Under
   * NOCETTA_ROOT the hint must agree with the pinned root: silently writing
   * somewhere other than the project the call named is the bug class this
   * router exists to prevent.
   */
  async resolveProject(hint: string): Promise<string> {
    const roots = await this.clientRoots();
    const byName = roots.filter((r) => basename(r) === hint);
    let root: string;
    if (byName.length === 1) {
      root = byName[0]!;
    } else {
      const path = resolve(this.base, hint);
      if (byName.length > 1 || !existsSync(path)) {
        const names = roots.length > 0 ? ` — workspace roots: ${roots.map((r) => `"${basename(r)}"`).join(", ")}` : "";
        throw new Error(
          `nocetta: project "${hint}" ${byName.length > 1 ? "names more than one workspace root" : "is neither a workspace root name nor an existing path"}${names}. ` +
            "Pass a root's folder name or a path inside the project.",
        );
      }
      root = resolveRoot({ from: path });
    }
    if (this.override !== undefined && resolve(root) !== resolve(this.override)) {
      throw new Error(
        `nocetta: NOCETTA_ROOT pins every call to "${this.override}", but this call names project "${hint}" (${root}). ` +
          "Drop project, or unset NOCETTA_ROOT so calls route per project.",
      );
    }
    this.guard(root);
    return root;
  }

  /** The client's advertised roots; empty when it declines or lacks the capability. */
  private async clientRoots(): Promise<string[]> {
    if (this.listRoots === undefined) return [];
    try {
      return await this.listRoots();
    } catch {
      return []; // client declined / doesn't support roots: fall through to discovery
    }
  }

  private async resolveDefaultRoot(): Promise<string> {
    if (this.override !== undefined) return this.override;
    const roots = await this.clientRoots();
    if (roots.length === 1) return roots[0]!;
    if (roots.length > 1) {
      const projects = projectRootsOf(roots);
      if (projects.length === 1) return projects[0]!;
      const named = (projects.length > 0 ? projects : roots).map((r) => `"${basename(r)}"`).join(", ");
      throw new Error(
        `nocetta: this call names no file, and the client advertises ${roots.length} workspace roots ` +
          `(${projects.length} are project repos: ${named}), so the project is ambiguous. ` +
          `Pass project — a root's folder name such as ${named.split(", ")[0]}, or a path inside the project — to route this call. ` +
          "(NOCETTA_ROOT also works, but it pins every call from every workspace to one project.)",
      );
    }
    return resolveRoot({ from: this.base });
  }
}

/** The advertised roots that are project repos (hold a store or a git marker). */
function projectRootsOf(roots: string[]): string[] {
  return roots.filter((r) => existsSync(join(r, STORE_MARKER)) || existsSync(join(r, GIT_MARKER)));
}

/** A `listRoots` closure over an MCP server: returns the client's advertised
 * roots as filesystem paths, or an empty list when the client doesn't support
 * the capability — so the router falls back to discovery rather than erroring. */
export function clientRootsFrom(server: {
  getClientCapabilities(): { roots?: unknown } | undefined;
  listRoots(): Promise<{ roots: { uri: string }[] }>;
}): () => Promise<string[]> {
  return async () => {
    if (server.getClientCapabilities()?.roots === undefined) return [];
    const { roots } = await server.listRoots();
    return roots
      .map((r) => {
        try {
          return r.uri.startsWith("file:") ? fileURLToPath(r.uri) : r.uri;
        } catch {
          return undefined;
        }
      })
      .filter((p): p is string => p !== undefined);
  };
}
