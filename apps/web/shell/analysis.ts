"use client";

/**
 * Client access to real analyses. State lives in a small module store so the sidebar, inspector and workspaces read
 * the same loaded snapshot. Failure is shown as failure (`unavailable`); it never falls back to sample data.
 */
import { useEffect, useSyncExternalStore } from "react";
import { toSnapshot, type AnalysisPayload } from "./analysis-model";
import type { Snapshot } from "./entities";
import type { Scope } from "./nav";
import { snapshotFor } from "./context";

type Entry = { status: "loading" } | { status: "ready"; snapshot: Snapshot } | { status: "error"; reason: string };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;
const emit = (): void => {
  version += 1;
  for (const l of listeners) l();
};
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const reasonFor = (status: number): string =>
  status === 404 ? "This analysis does not exist or is not available to you." : status === 400 ? "This is not a valid analysis address." : status === 503 ? "The analysis store is not reachable from this deployment." : "The analysis could not be loaded.";

export async function loadAnalysis(id: string): Promise<void> {
  if (entries.has(id)) return;
  entries.set(id, { status: "loading" });
  emit();
  try {
    const res = await fetch(`/api/a/${encodeURIComponent(id)}/graph`);
    if (!res.ok) throw Object.assign(new Error("http"), { status: res.status });
    const payload = (await res.json()) as AnalysisPayload;
    entries.set(id, { status: "ready", snapshot: toSnapshot(payload) });
  } catch (e) {
    entries.set(id, { status: "error", reason: reasonFor((e as { status?: number }).status ?? 0) });
  }
  emit();
}

export function useSnapshot(scope: Scope | null): Snapshot {
  const id = scope?.kind === "analysis" ? scope.id : "";
  useSyncExternalStore(subscribe, () => version, () => 0);
  useEffect(() => {
    if (id) void loadAnalysis(id);
  }, [id]);
  if (scope?.kind !== "analysis") return snapshotFor(scope);
  const e = entries.get(id);
  if (!e || e.status === "loading") return { kind: "loading" };
  return e.status === "ready" ? e.snapshot : { kind: "unavailable", reason: e.reason };
}

export interface AnalysisListItem {
  id: string;
  owner: string;
  repo: string;
  commit: string;
  completedAt: string;
  graphStatus: "none" | "complete" | "partial";
  nodes: number;
  edges: number;
  files: number;
}

type ListState = { status: "idle" | "loading" } | { status: "ready"; list: AnalysisListItem[] } | { status: "error"; reason: string };
let listState: ListState = { status: "idle" };
const listSubs = new Set<() => void>();
const setList = (s: ListState): void => {
  listState = s;
  for (const l of listSubs) l();
};

export function useAnalyses(): ListState {
  const s = useSyncExternalStore(
    (l) => {
      listSubs.add(l);
      return () => listSubs.delete(l);
    },
    () => listState,
    () => ({ status: "idle" }) as ListState,
  );
  useEffect(() => {
    if (listState.status !== "idle") return;
    setList({ status: "loading" });
    fetch("/api/analyses")
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        setList({ status: "ready", list: ((await r.json()) as { analyses: AnalysisListItem[] }).analyses });
      })
      .catch(() => setList({ status: "error", reason: "The list of analyses could not be loaded." }));
  }, []);
  return s;
}

type SrcEntry = { status: "loading" } | { status: "ready"; content: string; lineCount: number } | { status: "missing" } | { status: "error" };
const sources = new Map<string, SrcEntry>();

export function useSource(id: string | null, path: string | null): SrcEntry | null {
  useSyncExternalStore(subscribe, () => version, () => 0);
  const key = id && path ? `${id}\u0000${path}` : "";
  useEffect(() => {
    if (!key || !id || !path || sources.has(key)) return;
    sources.set(key, { status: "loading" });
    emit();
    fetch(`/api/a/${encodeURIComponent(id)}/source?path=${encodeURIComponent(path)}`)
      .then(async (r) => {
        if (r.status === 404) sources.set(key, { status: "missing" });
        else if (!r.ok) sources.set(key, { status: "error" });
        else {
          const j = (await r.json()) as { content: string; lineCount: number };
          sources.set(key, { status: "ready", content: j.content, lineCount: j.lineCount });
        }
      })
      .catch(() => sources.set(key, { status: "error" }))
      .finally(emit);
  }, [key, id, path]);
  return key ? (sources.get(key) ?? { status: "loading" }) : null;
}
