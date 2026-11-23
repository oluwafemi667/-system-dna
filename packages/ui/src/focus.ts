"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Remember which element had focus when an overlay opened, and give it back when the overlay closes.
 * Radix only restores focus to its own Trigger, so overlays opened from a shortcut or from a button
 * that is not a Radix trigger would otherwise drop focus to the page body.
 */
export function useReturnFocus(open: boolean): () => void {
  const opener = useRef<HTMLElement | null>(null);
  // A layout effect runs before Radix moves focus into the overlay, so this still sees the opener.
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);
  return useCallback(() => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) el.focus();
  }, []);
}
