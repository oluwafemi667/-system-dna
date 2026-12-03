"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { type Snapshot } from "./entities";
import { type Prefs, createPrefsStore } from "./prefs";
import { createProjectsStore, type Project } from "./projects";
import { sampleSnapshot } from "./sample-fixture";
import { createShortcutMachine, type ShortcutAction } from "./shortcuts";
import { workspaceHref, type Scope, type WorkspaceId } from "./nav";

/** One store instance per browser tab. They only touch storage once something subscribes on the client. */
const prefsStore = createPrefsStore();
const projectsStore = createProjectsStore();

const noop = (): (() => void) => () => undefined;

/** False while rendering on the server and during hydration, true afterwards. */
export function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}

export function usePrefs(): [Prefs, (patch: Partial<Prefs>) => void, { persisted: boolean; corrupt: boolean }] {
  const prefs = useSyncExternalStore(prefsStore.subscribe, prefsStore.get, prefsStore.getServerSnapshot);
  const set = useCallback((patch: Partial<Prefs>) => prefsStore.set({ ...prefsStore.get(), ...patch }), []);
  return [prefs, set, prefsStore.status()];
}

export function useProjects(): {
  projects: readonly Project[];
  setProjects: (p: Project[]) => void;
  /** Change the list from the latest stored value, not the one captured at render. Use this in deferred callbacks such as Undo. */
  update: (fn: (current: readonly Project[]) => Project[]) => void;
  persisted: boolean;
  corrupt: boolean;
} {
  const state = useSyncExternalStore(projectsStore.subscribe, projectsStore.get, projectsStore.getServerSnapshot);
  const setProjects = useCallback((projects: Project[]) => projectsStore.set({ projects }), []);
  const update = useCallback((fn: (current: readonly Project[]) => Project[]) => projectsStore.set({ projects: fn(projectsStore.get().projects) }), []);
  const status = projectsStore.status();
  return { projects: state.projects, setProjects, update, ...status };
}

export function snapshotFor(scope: Scope | null): Snapshot {
  return scope?.kind === "sample" ? sampleSnapshot : { kind: "none" };
}

interface ShellState {
  selectedId: string | null;
  select: (id: string | null) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
  mobileSidebar: boolean;
  setMobileSidebar: (open: boolean) => void;
  mobileInspector: boolean;
  setMobileInspector: (open: boolean) => void;
  toggleSidebar: () => void;
  toggleInspector: () => void;
}

const ShellContext = createContext<ShellState | null>(null);

export function useShell(): ShellState {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside <ShellProvider>");
  return ctx;
}

const isLarge = (): boolean => typeof window !== "undefined" && window.matchMedia("(min-width: 64rem)").matches;

function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** Visible search field in the sidebar (there can be two in the DOM, one hidden by CSS). */
export function focusSidebarSearch(): boolean {
  const fields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-sidebar-search]"));
  const visible = fields.find((f) => f.offsetParent !== null);
  visible?.focus();
  return Boolean(visible);
}

export function ShellProvider({ scope, children }: { scope: Scope | null; children: ReactNode }) {
  const router = useRouter();
  const [, setPrefs] = usePrefs();
  const [selectedId, select] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [mobileInspector, setMobileInspector] = useState(false);
  const { projects } = useProjects();

  // A selection belongs to one snapshot. Changing project or sample clears it.
  const scopeKey = scope ? (scope.kind === "sample" ? "sample" : scope.kind === "analysis" ? `a:${scope.id}` : `p:${scope.id}`) : "";
  const lastScopeKey = useRef(scopeKey);
  useEffect(() => {
    if (lastScopeKey.current !== scopeKey) {
      lastScopeKey.current = scopeKey;
      select(null);
    }
  }, [scopeKey]);

  const toggleSidebar = useCallback(() => {
    if (isLarge()) setPrefs({ sidebarOpen: !prefsStoreGet().sidebarOpen });
    else setMobileSidebar((v) => !v);
  }, [setPrefs]);
  const toggleInspector = useCallback(() => {
    if (isLarge()) setPrefs({ inspectorOpen: !prefsStoreGet().inspectorOpen });
    else setMobileInspector((v) => !v);
  }, [setPrefs]);

  const lastScope = useRef<Scope | null>(scope);
  if (scope) lastScope.current = scope;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  useEffect(() => {
    const machine = createShortcutMachine();
    const run = (a: ShortcutAction): void => {
      switch (a.type) {
        case "palette":
          setPaletteOpen((v) => !v);
          break;
        case "help":
          setHelpOpen(true);
          break;
        case "go": {
          const target: Scope = lastScope.current ?? (projectsRef.current[0] ? { kind: "project", id: projectsRef.current[0].id } : { kind: "sample" });
          router.push(workspaceHref(target, a.workspace));
          break;
        }
        case "toggle-sidebar":
          toggleSidebar();
          break;
        case "toggle-inspector":
          toggleInspector();
          break;
        case "focus-search":
          if (!focusSidebarSearch()) {
            if (isLarge()) setPrefs({ sidebarOpen: true });
            else setMobileSidebar(true);
            setTimeout(focusSidebarSearch, 60);
          }
          break;
        case "clear":
          select(null);
          break;
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target;
      const result = machine({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        typing: isTyping(target),
        inModal: target instanceof HTMLElement && Boolean(target.closest('[role="dialog"]')),
      });
      if (result.consumed) e.preventDefault();
      if (result.action) run(result.action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, setPrefs, toggleSidebar, toggleInspector]);

  const value = useMemo<ShellState>(
    () => ({ selectedId, select, paletteOpen, setPaletteOpen, helpOpen, setHelpOpen, mobileSidebar, setMobileSidebar, mobileInspector, setMobileInspector, toggleSidebar, toggleInspector }),
    [selectedId, paletteOpen, helpOpen, mobileSidebar, mobileInspector, toggleSidebar, toggleInspector],
  );
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

function prefsStoreGet(): Prefs {
  return prefsStore.get();
}

export type { WorkspaceId };
