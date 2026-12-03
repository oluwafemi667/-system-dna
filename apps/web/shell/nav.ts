import type { IconName } from "@system-dna/ui";

export const WORKSPACES = [
  { id: "overview", label: "Overview", icon: "Activity", key: "o", summary: "Analysis status, inventory and gaps" },
  { id: "explore", label: "Explore", icon: "FolderTree", key: "e", summary: "Files and symbols with source" },
  { id: "graph", label: "Graph", icon: "Network", key: "g", summary: "The dependency graph" },
  { id: "data", label: "Data", icon: "Database", key: "d", summary: "Tables and who touches them" },
  { id: "api", label: "API", icon: "Route", key: "a", summary: "Routes and their handlers" },
  { id: "impact", label: "Impact", icon: "Target", key: "i", summary: "What a change can break" },
] as const satisfies ReadonlyArray<{ id: string; label: string; icon: IconName; key: string; summary: string }>;

export type WorkspaceId = (typeof WORKSPACES)[number]["id"];

export function isWorkspaceId(v: string): v is WorkspaceId {
  return WORKSPACES.some((w) => w.id === v);
}

export function workspaceByKey(key: string): (typeof WORKSPACES)[number] | undefined {
  return WORKSPACES.find((w) => w.key === key);
}

/** Where the workbench is looking: a project the user registered, or the labeled sample data. */
export type Scope = { kind: "project"; id: string } | { kind: "sample" } | { kind: "analysis"; id: string };

export function workspaceHref(scope: Scope, workspace: WorkspaceId, search?: Record<string, string>): string {
  const base = scope.kind === "sample" ? `/sample/${workspace}` : scope.kind === "analysis" ? `/a/${encodeURIComponent(scope.id)}/${workspace}` : `/p/${encodeURIComponent(scope.id)}/${workspace}`;
  const q = search && Object.keys(search).length ? `?${new URLSearchParams(search).toString()}` : "";
  return base + q;
}

export type Route =
  | { page: "projects" }
  | { page: "settings" }
  | { page: "workspace"; scope: Scope; workspace: WorkspaceId }
  | { page: "other" };

export function parsePath(pathname: string): Route {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "projects" && parts.length === 1) return { page: "projects" };
  if (parts[0] === "settings" && parts.length === 1) return { page: "settings" };
  if (parts[0] === "sample" && parts.length === 2 && isWorkspaceId(parts[1] ?? "")) {
    return { page: "workspace", scope: { kind: "sample" }, workspace: parts[1] as WorkspaceId };
  }
  if (parts[0] === "a" && parts.length === 3 && isWorkspaceId(parts[2] ?? "")) {
    let id: string;
    try {
      id = decodeURIComponent(parts[1] ?? "");
    } catch {
      return { page: "other" };
    }
    return { page: "workspace", scope: { kind: "analysis", id }, workspace: parts[2] as WorkspaceId };
  }
  if (parts[0] === "p" && parts.length === 3 && isWorkspaceId(parts[2] ?? "")) {
    let id: string;
    try {
      id = decodeURIComponent(parts[1] ?? "");
    } catch {
      return { page: "other" };
    }
    return { page: "workspace", scope: { kind: "project", id }, workspace: parts[2] as WorkspaceId };
  }
  return { page: "other" };
}
