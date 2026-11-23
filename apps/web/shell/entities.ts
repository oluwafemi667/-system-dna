import type { Edge } from "@system-dna/graph-model";
import type { NodeKind } from "@system-dna/ui";

export type EntityKind = NodeKind | "file";

export interface Entity {
  id: string;
  kind: EntityKind;
  name: string;
  path: string;
  line?: number;
}

/**
 * What the workbench is showing. `none` means no analysis exists, which is the only honest state
 * until the analyzer ships. `sample` is a hand-written fixture and is always labeled as such. A real
 * analysis will add its own kind in M4 and reuse every component that reads this type.
 */
export type Snapshot =
  | { kind: "none" }
  | { kind: "sample"; label: string; entities: readonly Entity[]; edges: readonly Edge[]; source: Readonly<Record<string, string>> };

export function entitiesOf(s: Snapshot): readonly Entity[] {
  return s.kind === "sample" ? s.entities : [];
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
  if (s.kind !== "sample") return [];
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
