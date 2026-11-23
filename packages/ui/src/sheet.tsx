"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useState, type ReactNode } from "react";
import { IconButton } from "./button";
import { useReturnFocus } from "./focus";
import { cn } from "./utils";

export type SheetSide = "left" | "right" | "bottom";
const SNAPS = ["peek", "half", "full"] as const;
type Snap = (typeof SNAPS)[number];
const snapHeight: Record<Snap, string> = { peek: "h-[30dvh]", half: "h-[55dvh]", full: "h-[90dvh]" };

/**
 * Drawer for narrow screens. Left and right sheets hold the sidebar and inspector. The bottom sheet
 * has three heights, changed with a button so it needs no gesture.
 */
export function Sheet({
  open,
  onOpenChange,
  side,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side: SheetSide;
  title: string;
  description: string;
  children: ReactNode;
}) {
  const [snap, setSnap] = useState<Snap>("half");
  const restoreFocus = useReturnFocus(open);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-bg-0/80" />
        <DialogPrimitive.Content
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            restoreFocus();
          }}
          className={cn(
            "fixed z-40 flex flex-col border-line-2 bg-bg-1 shadow-floating",
            side === "left" && "inset-y-0 left-0 w-[min(320px,calc(100vw-48px))] border-r",
            side === "right" && "inset-y-0 right-0 w-[min(360px,calc(100vw-48px))] border-l",
            side === "bottom" && cn("inset-x-0 bottom-0 rounded-t-panel border-t", snapHeight[snap]),
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line-1 px-4 py-2">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate text-section text-text-1">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">{description}</DialogPrimitive.Description>
            </div>
            <div className="flex items-center gap-1">
              {side === "bottom" ? (
                <IconButton
                  icon={snap === "full" ? "ChevronDown" : "ChevronUp"}
                  label={snap === "full" ? "Make panel shorter" : "Make panel taller"}
                  size="sm"
                  onClick={() => setSnap((s) => SNAPS[(SNAPS.indexOf(s) + 1) % SNAPS.length] as Snap)}
                />
              ) : null}
              <DialogPrimitive.Close asChild>
                <IconButton icon="X" label="Close panel" size="sm" />
              </DialogPrimitive.Close>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
