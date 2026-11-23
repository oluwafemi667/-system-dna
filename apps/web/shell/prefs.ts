import { rowHeight } from "@system-dna/design-tokens";
import { createStore, type StorageLike, type Store } from "./store";

export const DENSITIES = [
  { value: "dense", label: "Compact", rowPx: rowHeight.dense },
  { value: "default", label: "Default", rowPx: rowHeight.default },
  { value: "touch", label: "Comfortable", rowPx: rowHeight.touch },
] as const;
export type Density = (typeof DENSITIES)[number]["value"];

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 400;
export const SIDEBAR_DEFAULT = 240;

export interface Prefs {
  density: Density;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  sidebarWidth: number;
}

export const DEFAULT_PREFS: Prefs = { density: "default", sidebarOpen: true, inspectorOpen: true, sidebarWidth: SIDEBAR_DEFAULT };

export function clampSidebarWidth(px: number): number {
  if (!Number.isFinite(px)) return SIDEBAR_DEFAULT;
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, px)));
}

export function isDensity(v: unknown): v is Density {
  return DENSITIES.some((d) => d.value === v);
}

/** Field by field: one bad value falls back to its default and does not discard the rest. */
export function parsePrefs(raw: unknown): Prefs | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    density: isDensity(r.density) ? r.density : DEFAULT_PREFS.density,
    sidebarOpen: typeof r.sidebarOpen === "boolean" ? r.sidebarOpen : DEFAULT_PREFS.sidebarOpen,
    inspectorOpen: typeof r.inspectorOpen === "boolean" ? r.inspectorOpen : DEFAULT_PREFS.inspectorOpen,
    sidebarWidth: typeof r.sidebarWidth === "number" ? clampSidebarWidth(r.sidebarWidth) : DEFAULT_PREFS.sidebarWidth,
  };
}

export function rowPx(density: Density): number {
  return DENSITIES.find((d) => d.value === density)?.rowPx ?? rowHeight.default;
}

export function createPrefsStore(storage?: () => StorageLike | null): Store<Prefs> {
  return createStore<Prefs>({ key: "sd.prefs.v1", fallback: DEFAULT_PREFS, parse: parsePrefs, ...(storage ? { storage } : {}) });
}
