"use client";

import { Command } from "cmdk";
import { useEffect } from "react";
import { useReturnFocus } from "./focus";
import { Icon, type IconName } from "./icon";
import { NodeGlyph, type NodeKind } from "./display";
import { Kbd } from "./display";

export interface PaletteItem {
  id: string;
  label: string;
  /** Mono secondary text, for example a file path. */
  hint?: string;
  /** Extra words the search should match. */
  keywords?: ReadonlyArray<string>;
  icon?: IconName;
  kind?: NodeKind;
  shortcut?: ReadonlyArray<string>;
  onSelect: () => void;
}

export interface PaletteGroup {
  heading: string;
  items: ReadonlyArray<PaletteItem>;
}

/** Search over everything the app knows about, plus actions. Opened with Ctrl or Cmd+K. */
export function CommandPalette({
  open,
  onOpenChange,
  groups,
  placeholder = "Search entities and actions",
  emptyMessage = "Nothing matches.",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: ReadonlyArray<PaletteGroup>;
  placeholder?: string;
  emptyMessage?: string;
}) {
  const restoreFocus = useReturnFocus(open);
  useEffect(() => {
    if (!open) restoreFocus();
  }, [open, restoreFocus]);
  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Command palette"
      overlayClassName="fixed inset-0 z-40 bg-bg-0/80"
      contentClassName="fixed top-[15dvh] left-1/2 z-50 w-[min(36rem,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-panel border border-line-2 bg-bg-2 shadow-floating"
    >
      <div className="flex items-center gap-2 border-b border-line-1 px-3">
        <span className="text-text-3">
          <Icon name="Search" size={14} />
        </span>
        <Command.Input
          placeholder={placeholder}
          aria-label="Search"
          className="h-10 w-full bg-transparent text-ui text-text-1 outline-none placeholder:text-text-3"
        />
        <Kbd>Esc</Kbd>
      </div>
      <Command.List className="max-h-80 overflow-y-auto p-1">
        <Command.Empty className="px-3 py-4 text-ui text-text-2">{emptyMessage}</Command.Empty>
        {groups.map((g) =>
          g.items.length === 0 ? null : (
            <Command.Group
              key={g.heading}
              heading={g.heading}
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-caption [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.04em] [&_[cmdk-group-heading]]:text-text-3"
            >
              {g.items.map((it) => (
                <Command.Item
                  key={it.id}
                  value={`${it.id} ${it.label} ${it.hint ?? ""}`}
                  keywords={[...(it.keywords ?? [])]}
                  onSelect={() => {
                    onOpenChange(false);
                    it.onSelect();
                  }}
                  className="flex h-8 cursor-default items-center gap-2 rounded-control px-2 text-ui text-text-1 data-[selected=true]:bg-bg-3"
                >
                  <span className="flex size-4 shrink-0 items-center justify-center text-text-2">
                    {it.kind ? <NodeGlyph kind={it.kind} size={14} /> : it.icon ? <Icon name={it.icon} size={14} /> : null}
                  </span>
                  <span className={it.kind ? "shrink-0 font-mono text-meta" : "shrink-0"}>{it.label}</span>
                  {it.hint ? <span className="min-w-0 flex-1 truncate font-mono text-meta text-text-3">{it.hint}</span> : <span className="flex-1" />}
                  {it.shortcut ? (
                    <span className="flex gap-1">
                      {it.shortcut.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  ) : null}
                </Command.Item>
              ))}
            </Command.Group>
          ),
        )}
      </Command.List>
    </Command.Dialog>
  );
}
