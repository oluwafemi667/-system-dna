/**
 * Impact query (spec 9.2): what is affected if a node changes. Reverse reachability over evidence-backed edges.
 *
 * Direction: a consumer is affected by what it imports, calls, extends or references, so those edges are walked
 * backwards (from dst to src). A `handles` edge goes from a handler to its route, so it is walked forwards: changing a
 * handler affects the route it serves.
 *
 * Tier of an affected node = the STRONGEST path to it, where a path is only as strong as its WEAKEST edge. An edge with
 * no destination (unresolved) cannot be walked, so it is reported separately as `unresolvedInScope`: the places the
 * analysis could not follow, which is where a hidden dependency might be.
 */
import { weakestTier, type Edge, type GraphNode, type Resolution } from "@system-dna/graph-model";

const RANK: Record<Resolution, number> = { resolved: 2, inferred: 1, unresolved: 0 };

export interface ImpactOptions {
  /** Hop limit. Default 5, hard cap 25. */
  maxDepth?: number;
  /** Cap on affected nodes returned. Default 2000. The result says when it was hit. */
  maxResults?: number;
}

export interface Affected {
  id: string;
  depth: number;
  tier: Resolution;
  /** Edge ids along the strongest path, from the changed node outward. */
  via: string[];
}

export interface ImpactResult {
  root: string;
  /** The root itself, or for a file the file plus every node declared in it. */
  changed: string[];
  affected: Affected[];
  /** Unresolved edges whose source is in the changed set or the affected set: things the analysis could not follow. */
  unresolvedInScope: string[];
  truncated: boolean;
  maxDepth: number;
}

export function impactOf(graph: { nodes: readonly GraphNode[]; edges: readonly Edge[] }, rootId: string, opts: ImpactOptions = {}): ImpactResult {
  const maxDepth = Math.max(1, Math.min(opts.maxDepth ?? 5, 25));
  const maxResults = opts.maxResults ?? 2000;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const root = byId.get(rootId);
  const changed = root === undefined ? [] : root.kind === "file" ? [root.id, ...graph.nodes.filter((n) => n.file === root.file && n.id !== root.id && n.kind !== "route").map((n) => n.id)] : [root.id];

  // adjacency: for each node, the (neighbour, edge) pairs that mean "the neighbour is affected when this node changes"
  const adj = new Map<string, { to: string; edge: Edge }[]>();
  const push = (from: string, to: string, edge: Edge): void => {
    let l = adj.get(from);
    if (!l) adj.set(from, (l = []));
    l.push({ to, edge });
  };
  const unresolvedBySrc = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (e.dst === null) {
      let l = unresolvedBySrc.get(e.src);
      if (!l) unresolvedBySrc.set(e.src, (l = []));
      l.push(e.id);
      continue;
    }
    if (e.relation === "handles") push(e.src, e.dst, e);
    else push(e.dst, e.src, e);
  }

  const best = new Map<string, Affected>();
  const changedSet = new Set(changed);
  let frontier = new Map<string, { tier: Resolution; via: string[] }>();
  for (const id of changed) frontier.set(id, { tier: "resolved", via: [] });
  let truncated = false;
  for (let depth = 1; depth <= maxDepth && frontier.size > 0; depth++) {
    const next = new Map<string, { tier: Resolution; via: string[] }>();
    for (const [id, st] of frontier) {
      for (const { to, edge } of adj.get(id) ?? []) {
        if (changedSet.has(to)) continue;
        const tier = weakestTier([st.tier, edge.resolution]);
        const have = best.get(to);
        if (have && RANK[have.tier] >= RANK[tier]) continue;
        if (!have && best.size >= maxResults) {
          truncated = true;
          continue;
        }
        const via = [...st.via, edge.id];
        best.set(to, { id: to, depth: have ? have.depth : depth, tier, via });
        const prev = next.get(to);
        if (!prev || RANK[prev.tier] < RANK[tier]) next.set(to, { tier, via });
      }
    }
    frontier = next;
  }

  const affected = [...best.values()].sort((a, z) => a.depth - z.depth || RANK[z.tier] - RANK[a.tier] || (a.id < z.id ? -1 : 1));
  const scope = new Set<string>([...changed, ...affected.map((a) => a.id)]);
  const unresolvedInScope = [...scope].flatMap((id) => unresolvedBySrc.get(id) ?? []).sort();
  return { root: rootId, changed, affected, unresolvedInScope, truncated, maxDepth };
}
