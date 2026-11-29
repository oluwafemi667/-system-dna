"use client";

import { Input, EmptyState, Tree, type TreeNode, type NodeKind } from "@system-dna/ui";
import { useMemo, useState } from "react";
import { buildFileTree, entitiesOf, searchEntities, type Entity, type FileTreeEntry, type Snapshot } from "./entities";
import { useShell } from "./context";
import type { WorkspaceId } from "./nav";

const KIND_LABEL: Record<Entity["kind"], string> = {
  file: "Files",
  function: "Functions",
  route: "Routes",
  table: "Tables",
  external: "External",
  module: "Modules",
  service: "Services",
  type: "Types",
  variable: "Variables",
};

const toTreeNode = (n: FileTreeEntry): TreeNode => ({
  id: n.id,
  label: n.label,
  kind: n.kind,
  ...(n.children ? { children: n.children.map(toTreeNode) } : {}),
});

function allFolderIds(nodes: ReadonlyArray<TreeNode>, into = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if (n.children?.length) {
      into.add(n.id);
      allFolderIds(n.children, into);
    }
  }
  return into;
}

const GROUP_LIMIT = 200;

/** What the sidebar lists for a workspace: files for Explore, otherwise the symbols that workspace is about. */
export function sidebarNodes(snapshot: Snapshot, workspace: WorkspaceId, query: string): TreeNode[] {
  const all = entitiesOf(snapshot);
  if (workspace === "explore") return buildFileTree(searchEntities(all.filter((e) => e.kind === "file"), query, 500)).map(toTreeNode);
  const pool = all.filter((e) => (workspace === "data" ? e.kind === "table" : workspace === "api" ? e.kind === "route" : e.kind !== "file"));
  const hits = searchEntities(pool, query, Number.MAX_SAFE_INTEGER);
  const groups = new Map<Entity["kind"], Entity[]>();
  for (const e of hits) groups.set(e.kind, [...(groups.get(e.kind) ?? []), e]);
  return [...groups.entries()].map(([kind, list]) => ({
    id: `group:${kind}`,
    // Counts are of everything that matches; only the first GROUP_LIMIT rows of a group are drawn, and the label says so.
    label: list.length > GROUP_LIMIT ? `${KIND_LABEL[kind]} (${list.length}, first ${GROUP_LIMIT} shown, search to narrow)` : `${KIND_LABEL[kind]} (${list.length})`,
    kind: "folder" as const,
    children: list.slice(0, GROUP_LIMIT).map((e) => ({ id: e.id, label: e.name, kind: e.kind as NodeKind | "file" })),
  }));
}

export function SidebarContent({ snapshot, workspace, onPicked }: { snapshot: Snapshot; workspace: WorkspaceId; onPicked?: () => void }) {
  const { selectedId, select } = useShell();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const nodes = useMemo(() => sidebarNodes(snapshot, workspace, query), [snapshot, workspace, query]);
  // While searching, every folder is open so matches are visible.
  const expanded = useMemo(() => (query.trim() ? allFolderIds(nodes) : open), [query, nodes, open]);

  if (snapshot.kind === "loading" || snapshot.kind === "unavailable") {
    return (
      <div className="p-3" role="status">
        <EmptyState headingLevel={2} icon="CircleDashed" title={snapshot.kind === "loading" ? "Loading the analysis" : "Analysis unavailable"}>
          {snapshot.kind === "loading" ? "Reading the stored graph." : snapshot.reason}
        </EmptyState>
      </div>
    );
  }

  if (snapshot.kind === "none") {
    return (
      <div className="p-3">
        <EmptyState headingLevel={2} icon="CircleDashed" title="No analysis yet">
          There are no files or symbols to list because this repository has not been analyzed.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <Input
        data-sidebar-search=""
        aria-label="Search this list"
        placeholder="Search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) {
            e.stopPropagation();
            setQuery("");
          }
        }}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {nodes.length === 0 ? (
          <p className="px-2 py-2 text-meta text-text-2">Nothing matches &ldquo;{query.trim()}&rdquo;.</p>
        ) : (
          <Tree
            label={workspace === "explore" ? "Files" : "Entities"}
            nodes={nodes}
            expanded={expanded}
            onExpandedChange={(next) => setOpen(next)}
            selectedId={selectedId}
            onSelect={(node) => {
              if (node.children?.length) {
                const next = new Set(open);
                if (!next.delete(node.id)) next.add(node.id);
                setOpen(next);
                return;
              }
              select(node.id);
              onPicked?.();
            }}
          />
        )}
      </div>
    </div>
  );
}
