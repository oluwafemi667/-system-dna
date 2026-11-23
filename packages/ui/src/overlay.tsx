"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import { IconButton } from "./button";
import { cn } from "./utils";

const floating = "z-50 rounded-panel border border-line-2 bg-bg-2 shadow-floating";

export const TooltipProvider = TooltipPrimitive.Provider;

export function Tooltip({ content, children, open, side = "top" }: { content: ReactNode; children: ReactNode; open?: boolean; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <TooltipPrimitive.Root {...(open === undefined ? {} : { open })} delayDuration={300}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content side={side} sideOffset={6} className={cn(floating, "max-w-64 px-2 py-1 text-meta text-text-1")}>
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function Popover({
  trigger,
  label,
  children,
  open,
  onOpenChange,
}: {
  trigger: ReactNode;
  /** Accessible name of the popover panel (it is a dialog for assistive tech). */
  label: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <PopoverPrimitive.Root {...(open === undefined ? {} : { open })} {...(onOpenChange ? { onOpenChange } : {})}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          sideOffset={6}
          align="start"
          aria-label={label}
          // A permanently open popover (the reference page) must not take focus from the page.
          onOpenAutoFocus={(e) => open !== undefined && e.preventDefault()}
          className={cn(floating, "w-72 p-3 text-ui text-text-1")}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function Dialog({
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
}: {
  trigger?: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <DialogPrimitive.Root {...(open === undefined ? {} : { open })} {...(onOpenChange ? { onOpenChange } : {})}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-bg-0/80" />
        <DialogPrimitive.Content className={cn(floating, "fixed top-1/2 left-1/2 w-[min(28rem,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-4")}>
          <div className="mb-3 flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <DialogPrimitive.Title className="text-section text-text-1">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="text-ui text-text-2">{description}</DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <IconButton icon="X" label="Close" size="sm" />
            </DialogPrimitive.Close>
          </div>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
}

export function DropdownMenu({ trigger, items, open }: { trigger: ReactNode; items: ReadonlyArray<MenuItem>; open?: boolean }) {
  return (
    // A forced-open menu (the reference page) must not be modal, or it would lock the rest of the page.
    <DropdownPrimitive.Root {...(open === undefined ? {} : { open, modal: false })}>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal>
        <DropdownPrimitive.Content sideOffset={6} align="start" className={cn(floating, "min-w-44 p-1")}>
          {items.map((it) => (
            <DropdownPrimitive.Item
              key={it.label}
              {...(it.onSelect ? { onSelect: it.onSelect } : {})}
              disabled={it.disabled}
              className={cn(
                "flex h-7 cursor-default items-center justify-between gap-6 rounded-control px-2 text-ui outline-none data-highlighted:bg-bg-3 data-disabled:opacity-50",
                it.danger ? "text-danger" : "text-text-1",
              )}
            >
              {it.label}
              {it.shortcut ? <span className="font-mono text-caption text-text-3">{it.shortcut}</span> : null}
            </DropdownPrimitive.Item>
          ))}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}

export function Tabs({
  value,
  onValueChange,
  tabs,
  label,
}: {
  value: string;
  onValueChange: (value: string) => void;
  tabs: ReadonlyArray<{ value: string; label: string; content: ReactNode; disabled?: boolean }>;
  label: string;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={onValueChange}>
      <TabsPrimitive.List aria-label={label} className="flex gap-4 border-b border-line-1">
        {tabs.map((t) => (
          <TabsPrimitive.Trigger
            key={t.value}
            value={t.value}
            disabled={t.disabled}
            className="-mb-px h-8 border-b-2 border-transparent text-ui text-text-2 transition-colors duration-hover ease-instrument hover:text-text-1 disabled:opacity-50 data-[state=active]:border-accent data-[state=active]:text-text-1"
          >
            {t.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {tabs.map((t) => (
        <TabsPrimitive.Content key={t.value} value={t.value} className="pt-3">
          {t.content}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}

