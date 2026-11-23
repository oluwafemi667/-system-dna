"use client";

import { useMemo, useRef, type KeyboardEvent } from "react";
import { Icon } from "./icon";
import { NodeGlyph, type NodeKind } from "./display";
import { cn } from "./utils";

export interface TreeNode {
  id: string;
  label: string;
  /** "folder" and "file" use filesystem icons. A NodeKind shows the graph glyph. */
  kind: "folder" | "file" | NodeKind;
  children?: ReadonlyArray<TreeNode>;
  /** Small mono text on the right, for example a count. */
  meta?: string;
}

interface Row {
  node: TreeNode;
  level: number;
  posinset: number;
  setsize: number;
  parentId: string | null;
}

/** Flatten the tree to the rows that are currently visible, honoring which folders are expanded. */
export function visibleRows(nodes: ReadonlyArray<TreeNode>, expanded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (list: ReadonlyArray<TreeNode>, level: number, parentId: string | null): void => {
    list.forEach((node, i) => {
      rows.push({ node, level, posinset: i + 1, setsize: list.length, parentId });
      if (node.children?.length && expanded.has(node.id)) walk(node.children, level + 1, node.id);
    });
  };
  walk(nodes, 1, null);
  return rows;
}

/**
 * ARIA tree with a roving tab stop. Up and Down move, Right expands or enters, Left collapses or
 * goes to the parent, Home and End jump, Enter or Space select. Typing a letter jumps to the next
 * row that starts with it.
 */
export function Tree({
  nodes,
  expanded,
  onExpandedChange,
  selectedId,
  onSelect,
  label,
}: {
  nodes: ReadonlyArray<TreeNode>;
  expanded: ReadonlySet<string>;
  onExpandedChange: (next: Set<string>) => void;
  selectedId: string | null;
  onSelect: (node: TreeNode) => void;
  label: string;
}) {
  const rows = useMemo(() => visibleRows(nodes, expanded), [nodes, expanded]);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const focusable = rows.some((r) => r.node.id === selectedId) ? selectedId : (rows[0]?.node.id ?? null);

  const focusRow = (id: string | undefined): void => {
    if (id) refs.current.get(id)?.focus();
  };
  const toggle = (id: string, open: boolean): void => {
    const next = new Set(expanded);
    if (open) next.add(id);
    else next.delete(id);
    onExpandedChange(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, index: number): void => {
    const row = rows[index];
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
    const hasChildren = Boolean(row.node.children?.length);
    const open = expanded.has(row.node.id);
    switch (e.key) {
      case "ArrowDown":
        focusRow(rows[index + 1]?.node.id);
        break;
      case "ArrowUp":
        focusRow(rows[index - 1]?.node.id);
        break;
      case "Home":
        focusRow(rows[0]?.node.id);
        break;
      case "End":
        focusRow(rows[rows.length - 1]?.node.id);
        break;
      case "ArrowRight":
        if (hasChildren && !open) toggle(row.node.id, true);
        else if (hasChildren) focusRow(rows[index + 1]?.node.id);
        break;
      case "ArrowLeft":
        if (hasChildren && open) toggle(row.node.id, false);
        else focusRow(row.parentId ?? undefined);
        break;
      case "Enter":
      case " ":
        onSelect(row.node);
        break;
      default: {
        if (e.key.length !== 1 || e.shiftKey) return;
        const key = e.key.toLowerCase();
        const next = [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((r) => r.node.label.toLowerCase().startsWith(key));
        if (!next) return;
        focusRow(next.node.id);
        e.preventDefault();
        return;
      }
    }
    e.preventDefault();
  };

  return (
    <div role="tree" aria-label={label} className="flex flex-col">
      {rows.map((r, i) => {
        const { node } = r;
        const isFolder = Boolean(node.children?.length);
        const open = expanded.has(node.id);
        const selected = node.id === selectedId;
        return (
          <div
            key={node.id}
            ref={(el) => {
              if (el) refs.current.set(node.id, el);
              else refs.current.delete(node.id);
            }}
            role="treeitem"
            aria-level={r.level}
            aria-posinset={r.posinset}
            aria-setsize={r.setsize}
            aria-selected={selected}
            {...(isFolder ? { "aria-expanded": open } : {})}
            tabIndex={node.id === focusable ? 0 : -1}
            onKeyDown={(e) => onKeyDown(e, i)}
            onClick={() => {
              if (isFolder) toggle(node.id, !open);
              onSelect(node);
            }}
            style={{ paddingLeft: 8 + (r.level - 1) * 12 }}
            className={cn(
              "flex h-(--row-h) cursor-default items-center gap-2 rounded-control pr-2 text-ui text-text-1 transition-colors duration-hover ease-instrument hover:bg-bg-3",
              selected && "bg-accent-dim",
            )}
          >
            <span className="flex size-3 shrink-0 items-center justify-center text-text-3">
              {isFolder ? <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} /> : null}
            </span>
            {node.kind === "folder" ? (
              <span className="text-text-2"><Icon name="Folder" size={14} /></span>
            ) : node.kind === "file" ? (
              <span className="text-text-2"><Icon name="FileCode" size={14} /></span>
            ) : (
              <NodeGlyph kind={node.kind} size={14} />
            )}
            <span className="min-w-0 flex-1 truncate">{node.label}</span>
            {node.meta ? <span className="font-mono text-caption text-text-3 tabular-nums">{node.meta}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
