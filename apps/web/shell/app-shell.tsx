"use client";

import {
  Badge,
  Breadcrumb,
  Button,
  CommandPalette,
  Dialog,
  Icon,
  IconButton,
  Kbd,
  Select,
  Sheet,
  Tooltip,
  TooltipProvider,
  ToastProvider,
  type PaletteGroup,
} from "@system-dna/ui";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Wordmark } from "../app/wordmark";
import { useSnapshot } from "./analysis";
import { ShellProvider, useHydrated, usePrefs, useProjects, useShell } from "./context";
import { entitiesOf, searchEntities } from "./entities";
import { InspectorContent } from "./inspector";
import { parsePath, WORKSPACES, workspaceHref, type Scope } from "./nav";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, clampSidebarWidth } from "./prefs";
import { SidebarContent } from "./sidebar";
import { SHORTCUT_HELP } from "./shortcuts";

const scopeOptionKey = (s: Scope): string => (s.kind === "sample" ? "sample" : s.kind === "analysis" ? `a:${s.id}` : s.id);

function Resizer({ width, onChange }: { width: number; onChange: (px: number) => void }) {
  const [drag, setDrag] = useState<{ startX: number; startW: number } | null>(null);
  const down = (e: PointerEvent<HTMLDivElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ startX: e.clientX, startW: width });
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    if (drag) onChange(clampSidebarWidth(drag.startW + e.clientX - drag.startX));
  };
  const key = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 48 : 16;
    const next = e.key === "ArrowLeft" ? width - step : e.key === "ArrowRight" ? width + step : e.key === "Home" ? SIDEBAR_MIN : e.key === "End" ? SIDEBAR_MAX : null;
    if (next === null) return;
    e.preventDefault();
    onChange(clampSidebarWidth(next));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onKeyDown={key}
      onDoubleClick={() => onChange(SIDEBAR_DEFAULT)}
      className="absolute inset-y-0 -right-px z-10 w-px cursor-col-resize touch-none transition-colors duration-hover after:absolute after:inset-y-0 after:-left-1 after:w-2 hover:bg-accent data-[dragging=true]:bg-accent"
      data-dragging={drag ? "true" : "false"}
    />
  );
}

function Rail({ scope }: { scope: Scope }) {
  const pathname = usePathname();
  const route = parsePath(pathname);
  const item = (href: string, icon: (typeof WORKSPACES)[number]["icon"] | "Folders" | "Settings", label: string, current: boolean) => (
    <Tooltip content={label} side="right" key={label}>
      <Link
        href={href}
        aria-label={label}
        {...(current ? { "aria-current": "page" as const } : {})}
        className="flex size-8 items-center justify-center rounded-control text-text-2 transition-colors duration-hover hover:bg-bg-3 hover:text-text-1 aria-[current=page]:bg-bg-3 aria-[current=page]:text-accent"
      >
        <Icon name={icon} size={16} />
      </Link>
    </Tooltip>
  );
  return (
    <nav aria-label="Workspaces" className="hidden w-12 shrink-0 flex-col items-center justify-between border-r border-line-1 bg-bg-1 py-2 lg:flex">
      <div className="flex flex-col items-center gap-1">
        {WORKSPACES.map((w) => item(workspaceHref(scope, w.id), w.icon, w.label, route.page === "workspace" && route.workspace === w.id))}
      </div>
      <div className="flex flex-col items-center gap-1">
        {item("/projects", "Folders", "Projects", route.page === "projects")}
        {item("/settings", "Settings", "Settings", route.page === "settings")}
      </div>
    </nav>
  );
}

function TabBar({ scope }: { scope: Scope }) {
  const route = parsePath(usePathname());
  return (
    <nav aria-label="Workspaces" className="flex h-12 shrink-0 border-t border-line-1 bg-bg-1 lg:hidden">
      {WORKSPACES.map((w) => {
        const current = route.page === "workspace" && route.workspace === w.id;
        return (
          <Link
            key={w.id}
            href={workspaceHref(scope, w.id)}
            {...(current ? { "aria-current": "page" as const } : {})}
            className="flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-caption text-text-2 aria-[current=page]:text-accent"
          >
            <Icon name={w.icon} size={16} />
            <span className="truncate">{w.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function MobileNavLinks() {
  return (
    <div className="flex gap-2 border-b border-line-1 p-2">
      <Button asChild size="sm">
        <Link href="/projects">Projects</Link>
      </Button>
      <Button asChild size="sm">
        <Link href="/settings">Settings</Link>
      </Button>
    </div>
  );
}

function Inner({ scope, children }: { scope: Scope; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const route = parsePath(pathname);
  const hydrated = useHydrated();
  const { projects } = useProjects();
  const [prefs, setPrefs, prefStatus] = usePrefs();
  const shell = useShell();
  const routeScope = route.page === "workspace" ? route.scope : null;
  const workspace = route.page === "workspace" ? route.workspace : "overview";
  const snapshot = useSnapshot(routeScope);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const width = liveWidth ?? prefs.sidebarWidth;
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onResize = useCallback(
    (px: number) => {
      setLiveWidth(px);
      if (commitTimer.current) clearTimeout(commitTimer.current);
      commitTimer.current = setTimeout(() => {
        setPrefs({ sidebarWidth: px });
        setLiveWidth(null);
      }, 120);
    },
    [setPrefs],
  );

  const project = routeScope?.kind === "project" ? projects.find((p) => p.id === routeScope.id) : undefined;
  const scopeLabel = routeScope?.kind === "sample" ? "Sample data" : routeScope?.kind === "analysis" ? (snapshot.kind === "analysis" ? snapshot.label : "Analysis") : project ? `${project.owner}/${project.name}` : routeScope?.kind === "project" ? routeScope.id : null;
  const wsLabel = WORKSPACES.find((w) => w.id === workspace)?.label ?? "";

  const crumbs = [
    { label: "Projects", href: "/projects" },
    ...(scopeLabel ? [{ label: scopeLabel, mono: routeScope?.kind === "project" || routeScope?.kind === "analysis" }] : []),
    ...(route.page === "workspace" ? [{ label: wsLabel }] : []),
  ];
  const trail = route.page === "projects" ? [{ label: "Projects" }] : route.page === "settings" ? [{ label: "Settings" }] : crumbs;

  const switcherOptions = [{ value: "sample", label: "Sample data" }, ...(routeScope?.kind === "analysis" ? [{ value: `a:${routeScope.id}`, label: snapshot.kind === "analysis" ? snapshot.label : "Analysis" }] : []), ...projects.map((p) => ({ value: p.id, label: `${p.owner}/${p.name}` }))];
  const switcherValue = routeScope ? scopeOptionKey(routeScope) : undefined;

  const palette = useMemo<PaletteGroup[]>(() => {
    const go = (href: string) => () => router.push(href);
    const groups: PaletteGroup[] = [
      {
        heading: "Go to",
        items: WORKSPACES.map((w) => ({ id: `go-${w.id}`, label: w.label, icon: w.icon, shortcut: ["g", w.key], keywords: [w.summary], onSelect: go(workspaceHref(scope, w.id)) })),
      },
      {
        heading: "Actions",
        items: [
          { id: "a-projects", label: "Projects", icon: "Folders", onSelect: go("/projects") },
          { id: "a-settings", label: "Settings", icon: "Settings", onSelect: go("/settings") },
          { id: "a-sample", label: "Open the sample data", icon: "FileText", keywords: ["demo", "fixture"], onSelect: go("/sample/overview") },
          { id: "a-sidebar", label: "Show or hide the sidebar", icon: "PanelLeft", shortcut: ["["], onSelect: shell.toggleSidebar },
          { id: "a-inspector", label: "Show or hide the inspector", icon: "PanelRight", shortcut: ["]"], onSelect: shell.toggleInspector },
          { id: "a-help", label: "Keyboard shortcuts", icon: "Keyboard", shortcut: ["?"], onSelect: () => shell.setHelpOpen(true) },
        ],
      },
    ];
    if (projects.length) {
      groups.push({ heading: "Your projects", items: projects.map((p) => ({ id: `p-${p.id}`, label: `${p.owner}/${p.name}`, icon: "Folder" as const, onSelect: go(workspaceHref({ kind: "project", id: p.id }, workspace)) })) });
    }
    if (routeScope?.kind === "sample" || snapshot.kind === "analysis") {
      const hits = searchEntities(entitiesOf(snapshot), "", 200);
      groups.push({
        heading: snapshot.kind === "analysis" ? "Entities" : "Sample entities",
        items: hits.map((e) => ({
          id: e.id,
          label: e.name,
          hint: e.path,
          ...(e.kind === "file" ? { icon: "FileText" as const } : { kind: e.kind }),
          onSelect: () => {
            shell.select(e.id);
            if (route.page !== "workspace") router.push(workspaceHref({ kind: "sample" }, "explore"));
          },
        })),
      });
    }
    return groups;
  }, [router, scope, projects, workspace, routeScope, snapshot, shell, route.page]);

  const closeAfterPick = (): void => shell.setMobileSidebar(false);
  const counts = snapshot.kind === "sample" || snapshot.kind === "analysis" ? `${snapshot.entities.length} entities, ${snapshot.edges.length} relations` : null;

  return (
    <div data-density={prefs.density} className="flex h-dvh flex-col bg-bg-0 text-text-1">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line-1 bg-bg-1 px-3">
        <Link href="/projects" className="shrink-0 rounded-control">
          <Wordmark />
        </Link>
        <div className="hidden w-48 shrink-0 sm:block">
          <Select
            value={hydrated ? switcherValue : undefined}
            onValueChange={(v) => router.push(workspaceHref(v === "sample" ? { kind: "sample" } : v.startsWith("a:") ? { kind: "analysis", id: v.slice(2) } : { kind: "project", id: v }, workspace))}
            options={switcherOptions}
            placeholder="Choose a project"
            id="project-switcher"
            label="Project"
          />
        </div>
        <div className="hidden min-w-0 flex-1 md:block">
          <Breadcrumb items={trail} renderLink={(c, text) => <Link href={c.href ?? "/"} className="min-w-0 rounded-chip text-text-2 hover:text-text-1">{text}</Link>} />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {routeScope?.kind === "sample" ? <Badge tone="warn">Sample data</Badge> : snapshot.kind === "analysis" ? <Badge tone={snapshot.graphStatus === "partial" ? "warn" : "ok"}>{snapshot.graphStatus === "partial" ? "Partial analysis" : "Analyzed"}</Badge> : routeScope?.kind === "analysis" ? <Badge tone="neutral">{snapshot.kind === "loading" ? "Loading" : "Unavailable"}</Badge> : routeScope ? <Badge tone="neutral">Not analyzed</Badge> : null}
          <Button size="sm" icon="Search" onClick={() => shell.setPaletteOpen(true)}>
            <span className="sr-only sm:not-sr-only">Search</span>
            <span className="hidden sm:inline">
              <Kbd>Ctrl K</Kbd>
            </span>
          </Button>
          <IconButton icon="PanelLeft" label="Toggle sidebar" size="sm" active={prefs.sidebarOpen} onClick={shell.toggleSidebar} />
          <IconButton icon="PanelRight" label="Toggle inspector" size="sm" active={prefs.inspectorOpen} onClick={shell.toggleInspector} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <Rail scope={scope} />
        {prefs.sidebarOpen ? (
          <>
            <aside aria-label="Sidebar" style={{ width }} className="relative hidden shrink-0 flex-col border-r border-line-1 bg-bg-1 lg:flex">
              <SidebarContent snapshot={snapshot} workspace={workspace} />
              <Resizer width={width} onChange={onResize} />
            </aside>
          </>
        ) : null}
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-auto focus-visible:outline-none">
          {children}
        </main>
        {prefs.inspectorOpen ? (
          <aside aria-label="Inspector" className="hidden w-80 shrink-0 overflow-y-auto border-l border-line-1 bg-bg-1 lg:block">
            <InspectorContent snapshot={snapshot} />
          </aside>
        ) : null}
      </div>

      <TabBar scope={scope} />
      <footer className="flex h-8 shrink-0 items-center gap-4 border-t border-line-1 bg-bg-1 px-3 text-caption text-text-2">
        <span className="truncate">{scopeLabel ?? "No project open"}</span>
        {counts ? <span className="hidden font-mono sm:inline">{counts}</span> : null}
        {hydrated && !prefStatus.persisted ? (
          <span role="status" className="flex items-center gap-1 text-warn">
            <Icon name="TriangleAlert" size={12} />
            Storage blocked, settings will not be kept
          </span>
        ) : null}
        <button type="button" onClick={() => shell.setHelpOpen(true)} className="ml-auto hidden items-center gap-1 rounded-chip hover:text-text-1 sm:flex">
          <Kbd>?</Kbd> Shortcuts
        </button>
      </footer>

      <Sheet open={shell.mobileSidebar} onOpenChange={shell.setMobileSidebar} side="left" title="Sidebar" description="Files and symbols for the current workspace.">
        <MobileNavLinks />
        <SidebarContent snapshot={snapshot} workspace={workspace} onPicked={closeAfterPick} />
      </Sheet>
      <Sheet open={shell.mobileInspector} onOpenChange={shell.setMobileInspector} side="bottom" title="Inspector" description="Details of the selected entity.">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <InspectorContent snapshot={snapshot} />
        </div>
      </Sheet>
      <CommandPalette open={shell.paletteOpen} onOpenChange={shell.setPaletteOpen} groups={palette} />
      <Dialog open={shell.helpOpen} onOpenChange={shell.setHelpOpen} title="Keyboard shortcuts" description="Plain keys are paused while you type in a field.">
        <dl className="flex flex-col gap-2">
          {SHORTCUT_HELP.map((s) => (
            <div key={s.description} className="flex items-center justify-between gap-4 text-ui">
              <dt className="text-text-2">{s.description}</dt>
              <dd className="flex gap-1">
                {s.keys.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const route = parsePath(usePathname());
  const { projects } = useProjects();
  const [remembered, setRemembered] = useState<Scope | null>(null);
  const routeScope = route.page === "workspace" ? route.scope : null;
  const key = routeScope ? scopeOptionKey(routeScope) : null;
  const lastKey = useRef<string | null>(null);
  if (routeScope && key !== lastKey.current) {
    lastKey.current = key;
    setRemembered(routeScope);
  }
  const navScope: Scope = routeScope ?? remembered ?? (projects[0] ? { kind: "project", id: projects[0].id } : { kind: "sample" });
  return (
    <TooltipProvider delayDuration={300}>
      <ToastProvider>
        <ShellProvider scope={routeScope}>
          <Inner scope={navScope}>{children}</Inner>
        </ShellProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}
