import type { Edge, GraphNode } from "@system-dna/graph-model";
import type { NodeKind } from "@system-dna/ui";

export type EntityKind = NodeKind | "file";

export interface Entity {
  id: string;
  kind: EntityKind;
  name: string;
  path: string;
  line?: number;
  /** Extra one-line context, such as the HTTP methods of a route. */
  detail?: string;
}

/**
 * What the workbench is showing. `none` means no analysis exists. `sample` is a hand-written fixture and is always
 * labeled as such. `analysis` is a real, evidence-backed analysis loaded from the store; `loading` and `unavailable`
 * are the honest states while it is fetched or when it cannot be (never replaced by sample data).
 */
export interface AnalysisFile {
  path: string;
  language: string | null;
  sizeBytes: number;
  redacted: boolean;
  hasSource: boolean;
}

export interface AnalysisSnapshot {
  kind: "analysis";
  id: string;
  label: string;
  commit: string;
  analyzedAt: string;
  analyzerVersion: string;
  graphStatus: "complete" | "partial";
  partial: readonly { reason: string; detail: string }[];
  stats: Readonly<Record<string, number>>;
  findings: number;
  entities: readonly Entity[];
  edges: readonly Edge[];
  nodes: readonly GraphNode[];
  files: readonly AnalysisFile[];
}

export type Snapshot =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "unavailable"; reason: string }
  | { kind: "sample"; label: string; entities: readonly Entity[]; edges: readonly Edge[]; source: Readonly<Record<string, string>> }
  | AnalysisSnapshot;

export function entitiesOf(s: Snapshot): readonly Entity[] {
  return s.kind === "sample" || s.kind === "analysis" ? s.entities : [];
}

function subsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i++;
  return i === needle.length;
}

/** Score one entity for a query. Higher is better, 0 means no match. */
export function scoreEntity(e: Entity, q: string): number {
  const query = q.trim().toLowerCase();
  if (!query) return 1;
  const name = e.name.toLowerCase();
  const path = e.path.toLowerCase();
  if (name === query) return 100;
  if (name.startsWith(query)) return 80;
  if (name.includes(query)) return 60;
  if (path.includes(query)) return 40;
  if (query.length >= 3 && subsequence(query, name)) return 20;
  return 0;
}

export function searchEntities(entities: readonly Entity[], q: string, limit = 50): Entity[] {
  return entities
    .map((e) => ({ e, s: scoreEntity(e, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.name.localeCompare(b.e.name) || a.e.id.localeCompare(b.e.id))
    .slice(0, limit)
    .map((x) => x.e);
}

export interface Relation {
  edge: Edge;
  direction: "out" | "in";
  other: Entity | null;
}

/** Edges touching an entity, with the entity at the other end where it resolved to one. */
export function relationsOf(s: Snapshot, id: string): Relation[] {
  if (s.kind !== "sample" && s.kind !== "analysis") return [];
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  const out: Relation[] = [];
  for (const edge of s.edges) {
    if (edge.src === id) out.push({ edge, direction: "out", other: edge.dst ? (byId.get(edge.dst) ?? null) : null });
    else if (edge.dst === id) out.push({ edge, direction: "in", other: byId.get(edge.src) ?? null });
  }
  return out;
}

export interface FileTreeEntry {
  id: string;
  label: string;
  kind: "folder" | "file";
  children?: FileTreeEntry[];
  meta?: string;
}

/** Build a folder tree from file entities. Folders sort before files, both alphabetically. */
export function buildFileTree(entities: readonly Entity[]): FileTreeEntry[] {
  const root: FileTreeEntry[] = [];
  for (const e of entities) {
    if (e.kind !== "file") continue;
    const parts = e.path.split("/");
    let level = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      const id = last ? e.id : `dir:${parts.slice(0, i + 1).join("/")}`;
      let node = level.find((n) => n.id === id);
      if (!node) {
        node = last ? { id, label: part, kind: "file" } : { id, label: part, kind: "folder", children: [] };
        level.push(node);
      }
      if (!last) level = node.children ?? (node.children = []);
    });
  }
  const sort = (list: FileTreeEntry[]): void => {
    list.sort((a, b) => (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind === "folder" ? -1 : 1));
    for (const n of list) if (n.children) sort(n.children);
  };
  sort(root);
  return root;
}
