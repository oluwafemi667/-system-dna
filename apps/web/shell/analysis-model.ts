/**
 * Pure mapping from the store's analysis payload to what the workbench renders. No I/O, no React, no invention:
 * every entity, edge and count here comes from a stored node or edge, and anything the analysis could not determine
 * stays visible as unresolved with its stored reason.
 */
import type { Edge, GraphNode, Resolution } from "@system-dna/graph-model";
import type { AnalysisSnapshot, Entity, EntityKind } from "./entities";

export interface AnalysisPayload {
  snapshot: {
    id: string;
    owner: string;
    repo: string;
    commit: string;
    completedAt: string;
    graphStatus: "none" | "complete" | "partial";
    partial: { reason: string; detail: string }[];
    stats: Record<string, number>;
    analyzerVersion: string;
    findings: number;
  };
  files: AnalysisSnapshot["files"];
  nodes: GraphNode[];
  edges: Edge[];
}

const KIND: Record<GraphNode["kind"], EntityKind> = {
  file: "file",
  function: "function",
  method: "function",
  class: "service",
  interface: "type",
  type: "type",
  enum: "type",
  variable: "variable",
  route: "route",
  external: "external",
  table: "table",
};

const basename = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

export function toSnapshot(g: AnalysisPayload): AnalysisSnapshot {
  const entities: Entity[] = [];
  const have = new Set<string>();
  for (const n of g.nodes) {
    have.add(n.id);
    const kind = KIND[n.kind];
    const methods = n.kind === "route" && typeof n.attrs?.methods === "string" ? n.attrs.methods : undefined;
    entities.push({
      id: n.id,
      kind,
      name: n.kind === "file" ? basename(n.file ?? n.name) : n.kind === "method" ? n.qualifiedName : n.name,
      path: n.file ?? n.qualifiedName,
      ...(n.startLine === undefined ? {} : { line: n.startLine }),
      ...(methods === undefined ? {} : { detail: methods }),
    });
  }
  // Files the analyzer has no node for (README, JSON, config) are still part of the snapshot and stay browsable.
  for (const f of g.files) {
    const id = `file:${f.path}`;
    if (!have.has(id)) entities.push({ id, kind: "file", name: basename(f.path), path: f.path });
  }
  return {
    kind: "analysis",
    id: g.snapshot.id,
    label: `${g.snapshot.owner}/${g.snapshot.repo}`,
    commit: g.snapshot.commit,
    analyzedAt: g.snapshot.completedAt,
    analyzerVersion: g.snapshot.analyzerVersion,
    graphStatus: g.snapshot.graphStatus === "partial" ? "partial" : "complete",
    partial: g.snapshot.partial,
    stats: g.snapshot.stats,
    findings: g.snapshot.findings,
    entities,
    edges: g.edges,
    nodes: g.nodes,
    files: g.files,
  };
}

export function tierCounts(edges: readonly Edge[]): Record<Resolution, number> {
  const t: Record<Resolution, number> = { resolved: 0, inferred: 0, unresolved: 0 };
  for (const e of edges) t[e.resolution] += 1;
  return t;
}

/** Why edges are unresolved or inferred, grouped by the stored reason and counted. Most common first. */
export function reasonCounts(edges: readonly Edge[], tier: Exclude<Resolution, "resolved">): { reason: string; count: number }[] {
  const m = new Map<string, number>();
  for (const e of edges) if (e.resolution === tier) m.set(e.reason ?? "(no reason recorded)", (m.get(e.reason ?? "(no reason recorded)") ?? 0) + 1);
  return [...m.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

export function countByKind(entities: readonly Entity[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const e of entities) c[e.kind] = (c[e.kind] ?? 0) + 1;
  return c;
}

export interface Reached {
  id: string;
  depth: number;
  tier: Resolution;
}

/**
 * Everything a node reaches by following outgoing calls, depth limited. The tier of a reached node is the strongest
 * path to it, where a path is as strong as its weakest edge. Unresolved edges have no destination and cannot be
 * followed; they are counted in `unresolvedOnPath` so the reader knows where the analysis stopped seeing.
 */
export function forwardReach(edges: readonly Edge[], rootIds: readonly string[], maxDepth = 3, relations: ReadonlySet<string> = new Set(["calls"])): { reached: Reached[]; unresolvedOnPath: number } {
  const rank: Record<Resolution, number> = { resolved: 2, inferred: 1, unresolved: 0 };
  const out = new Map<string, Edge[]>();
  for (const e of edges) {
    if (!relations.has(e.relation)) continue;
    let l = out.get(e.src);
    if (!l) out.set(e.src, (l = []));
    l.push(e);
  }
  const best = new Map<string, Reached>();
  const roots = new Set(rootIds);
  let frontier = new Map<string, Resolution>(rootIds.map((r) => [r, "resolved" as Resolution]));
  const seenSources = new Set<string>(rootIds);
  let unresolvedOnPath = 0;
  for (let depth = 1; depth <= maxDepth && frontier.size; depth++) {
    const next = new Map<string, Resolution>();
    for (const [id, tier] of frontier) {
      for (const e of out.get(id) ?? []) {
        if (e.dst === null) {
          if (depth === 1 || seenSources.has(id)) unresolvedOnPath += 1;
          continue;
        }
        if (roots.has(e.dst)) continue;
        const t: Resolution = rank[e.resolution] < rank[tier] ? e.resolution : tier;
        const have = best.get(e.dst);
        if (have && rank[have.tier] >= rank[t]) continue;
        best.set(e.dst, { id: e.dst, depth: have?.depth ?? depth, tier: t });
        next.set(e.dst, t);
        seenSources.add(e.dst);
      }
    }
    frontier = next;
  }
  return { reached: [...best.values()].sort((a, b) => a.depth - b.depth || rank[b.tier] - rank[a.tier] || a.id.localeCompare(b.id)), unresolvedOnPath };
}

/** Handlers of a route entity (the stored `handles` edges). */
export function handlersOf(edges: readonly Edge[], routeId: string): Edge[] {
  return edges.filter((e) => e.relation === "handles" && e.dst === routeId);
}

/** Importers and the most imported files: where a change in one file fans out at module level. */
export function mostImportedFiles(edges: readonly Edge[], limit = 10): { id: string; importers: number }[] {
  const m = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.relation !== "imports" || e.dst === null || !e.dst.startsWith("file:")) continue;
    let s = m.get(e.dst);
    if (!s) m.set(e.dst, (s = new Set()));
    s.add(e.src);
  }
  return [...m.entries()].map(([id, s]) => ({ id, importers: s.size })).sort((a, b) => b.importers - a.importers || a.id.localeCompare(b.id)).slice(0, limit);
}
