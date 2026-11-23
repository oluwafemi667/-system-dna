import { z } from "zod";
import { createStore, type StorageLike, type Store } from "./store";

export interface Project {
  id: string;
  owner: string;
  name: string;
  addedAt: string;
}

export type ParsedRepo = { ok: true; owner: string; name: string } | { ok: false; reason: string };

// GitHub rules: owner is 1 to 39 letters, digits or single hyphens, not starting or ending with a hyphen.
const OWNER = /^(?!-)(?!.*--)[A-Za-z0-9-]{1,39}(?<!-)$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Accepts "owner/name", a github.com URL (with .git, a trailing path or a query), or an SSH remote.
 * This only checks the shape. Nothing is fetched, so a well-formed name for a repository that does
 * not exist is accepted here and would fail when analysis starts.
 */
export function parseRepoInput(input: string): ParsedRepo {
  let text = input.trim();
  if (!text) return { ok: false, reason: "Enter a repository as owner/name or a GitHub URL." };
  const ssh = /^git@github\.com:(.+)$/i.exec(text);
  if (ssh?.[1]) text = ssh[1];
  else {
    const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(text);
    if (url?.[1]) text = url[1];
    else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || text.includes("@")) {
      return { ok: false, reason: "Only GitHub repositories are supported. Use owner/name or a github.com URL." };
    }
  }
  text = text.replace(/[?#].*$/, "").replace(/\/+$/, "");
  const [owner, rawName, ...rest] = text.split("/");
  // After the repository name a GitHub URL may continue with /tree/main and similar. Plain input may not.
  const wasUrl = text !== input.trim();
  if (!owner || !rawName || (rest.length > 0 && !wasUrl)) {
    return { ok: false, reason: "Use the form owner/name, for example vercel/next.js." };
  }
  const name = rawName.replace(/\.git$/i, "");
  if (!OWNER.test(owner)) return { ok: false, reason: `"${owner}" is not a valid GitHub owner name.` };
  if (!NAME.test(name) || name === "." || name === "..") return { ok: false, reason: `"${rawName}" is not a valid repository name.` };
  return { ok: true, owner, name };
}

export function projectId(owner: string, name: string): string {
  return `${owner}--${name}`.toLowerCase();
}

export type AddResult = { ok: true; projects: Project[]; project: Project } | { ok: false; reason: string };

export function addProject(projects: readonly Project[], input: string, now: Date): AddResult {
  const parsed = parseRepoInput(input);
  if (!parsed.ok) return parsed;
  const id = projectId(parsed.owner, parsed.name);
  if (projects.some((p) => p.id === id)) {
    return { ok: false, reason: `${parsed.owner}/${parsed.name} is already in your projects.` };
  }
  const project: Project = { id, owner: parsed.owner, name: parsed.name, addedAt: now.toISOString() };
  return { ok: true, projects: [...projects, project], project };
}

export function removeProject(projects: readonly Project[], id: string): Project[] {
  return projects.filter((p) => p.id !== id);
}

const StoredSchema = z.object({
  v: z.literal(1),
  projects: z.array(
    z.object({ id: z.string().min(1), owner: z.string().min(1), name: z.string().min(1), addedAt: z.iso.datetime() }),
  ),
});

export interface ProjectsState {
  projects: Project[];
}

const EMPTY: ProjectsState = { projects: [] };

export function parseStoredProjects(raw: unknown): ProjectsState | null {
  const r = StoredSchema.safeParse(raw);
  if (!r.success) return null;
  const ids = new Set(r.data.projects.map((p) => p.id));
  if (ids.size !== r.data.projects.length) return null;
  return { projects: r.data.projects };
}

/** Serialized form. The version field lets a later release migrate stored projects. */
export function serializeProjects(state: ProjectsState): { v: 1; projects: Project[] } {
  return { v: 1, projects: state.projects };
}

export function createProjectsStore(storage?: () => StorageLike | null): Store<ProjectsState> {
  return createStore<ProjectsState>({
    key: "sd.projects.v1",
    fallback: EMPTY,
    parse: parseStoredProjects,
    serialize: serializeProjects,
    ...(storage ? { storage } : {}),
  });
}
