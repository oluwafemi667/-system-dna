/**
 * Read side of the graph store. Every query runs as the restricted `sd_web_reader` role, so what is visible is decided
 * by row level security in the database (only complete snapshots of projects an operator flagged public_demo), never by
 * application code. This module adds validation and shaping, not authorization.
 */
import pg from "pg";
import type { Edge, Evidence, GraphNode } from "@system-dna/graph-model";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isSnapshotId = (v: string): boolean => UUID.test(v);

export interface AnalysisSummary {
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

export interface AnalysisGraph {
  snapshot: AnalysisSummary & {
    partial: { reason: string; detail: string }[];
    stats: Record<string, number>;
    analyzerVersion: string;
    extractorVersion: string;
    findings: number;
  };
  files: { path: string; language: string | null; sizeBytes: number; redacted: boolean; hasSource: boolean }[];
  nodes: GraphNode[];
  edges: Edge[];
}

export interface SourceText {
  path: string;
  content: string;
  lineCount: number;
}

export interface Reader {
  listAnalyses(): Promise<AnalysisSummary[]>;
  loadGraph(snapshotId: string): Promise<AnalysisGraph | null>;
  loadSource(snapshotId: string, path: string): Promise<SourceText | null>;
  /** Source lines around an evidence range, for answers that quote evidence. Null when not stored. */
  loadLines(snapshotId: string, path: string, from: number, to: number): Promise<{ startLine: number; lines: string[] } | null>;
  close(): Promise<void>;
}

type Row = Record<string, unknown>;

export function createReader(connectionString: string, opts: { max?: number } = {}): Reader {
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? 5,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 15_000,
    options: "-c default_transaction_read_only=on",
  });
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await pool.query(sql, params)).rows as Row[];

  const summaryOf = (r: Row): AnalysisSummary => ({
    id: String(r.id),
    owner: String(r.owner),
    repo: String(r.repo),
    commit: String(r.commit_sha),
    completedAt: new Date(r.completed_at as string).toISOString(),
    graphStatus: r.graph_status as AnalysisSummary["graphStatus"],
    nodes: Number(r.node_count),
    edges: Number(r.edge_count),
    files: Number(r.file_count),
  });

  return {
    async listAnalyses() {
      const rows = await q(
        `select s.id, rs.owner, rs.repo, s.commit_sha, s.completed_at, s.graph_status, s.node_count, s.edge_count, s.file_count
           from public.snapshots s join public.repository_sources rs on rs.id = s.source_id
          where s.graph_status <> 'none' order by s.completed_at desc limit 100`,
      );
      return rows.map(summaryOf);
    },

    async loadGraph(snapshotId) {
      if (!isSnapshotId(snapshotId)) return null;
      const snap = (
        await q(
          `select s.id, rs.owner, rs.repo, s.commit_sha, s.completed_at, s.graph_status, s.node_count, s.edge_count, s.file_count,
                  s.analysis_partial, s.analysis_stats, s.analyzer_version, s.extractor_version, s.finding_count
             from public.snapshots s join public.repository_sources rs on rs.id = s.source_id where s.id = $1`,
          [snapshotId],
        )
      )[0];
      if (!snap) return null;
      const [files, nodes, edges] = await Promise.all([
        q(
          `select f.path, f.language, f.size_bytes, f.redacted, (fs.path is not null) as has_source
             from public.files f left join public.file_sources fs on fs.snapshot_id = f.snapshot_id and fs.path = f.path
            where f.snapshot_id = $1 order by f.path`,
          [snapshotId],
        ),
        q(
          `select n.node_id, n.kind, n.name, n.qualified_name, n.file_path, n.start_line, n.end_line, n.exported, n.attrs,
                  (select coalesce(jsonb_agg(jsonb_build_object('file', ev.file_path, 'startLine', ev.start_line, 'endLine', ev.end_line,
                     'snippetHash', ev.snippet_hash, 'analyzer', ev.analyzer, 'analyzerVersion', ev.analyzer_version, 'rule', ev.rule) order by ev.start_line), '[]'::jsonb)
                     from public.evidence ev where ev.snapshot_id = n.snapshot_id and ev.owner_kind = 'node' and ev.owner_id = n.node_id) as evidence
             from public.graph_nodes n where n.snapshot_id = $1 order by n.node_id`,
          [snapshotId],
        ),
        q(
          `select e.edge_id, e.src, e.dst, e.relation, e.resolution, e.reason,
                  (select coalesce(jsonb_agg(jsonb_build_object('file', ev.file_path, 'startLine', ev.start_line, 'endLine', ev.end_line,
                     'snippetHash', ev.snippet_hash, 'analyzer', ev.analyzer, 'analyzerVersion', ev.analyzer_version, 'rule', ev.rule) order by ev.start_line), '[]'::jsonb)
                     from public.evidence ev where ev.snapshot_id = e.snapshot_id and ev.owner_kind = 'edge' and ev.owner_id = e.edge_id) as evidence
             from public.graph_edges e where e.snapshot_id = $1 order by e.edge_id`,
          [snapshotId],
        ),
      ]);
      return {
        snapshot: {
          ...summaryOf(snap),
          partial: (snap.analysis_partial as { reason: string; detail: string }[]) ?? [],
          stats: (snap.analysis_stats as Record<string, number>) ?? {},
          analyzerVersion: String(snap.analyzer_version),
          extractorVersion: String(snap.extractor_version),
          findings: Number(snap.finding_count),
        },
        files: files.map((f) => ({ path: String(f.path), language: (f.language as string | null) ?? null, sizeBytes: Number(f.size_bytes), redacted: Boolean(f.redacted), hasSource: Boolean(f.has_source) })),
        nodes: nodes.map((n) => ({
          id: String(n.node_id),
          kind: n.kind as GraphNode["kind"],
          name: String(n.name),
          qualifiedName: String(n.qualified_name),
          ...(n.file_path === null ? {} : { file: String(n.file_path) }),
          ...(n.start_line === null ? {} : { startLine: Number(n.start_line) }),
          ...(n.end_line === null ? {} : { endLine: Number(n.end_line) }),
          ...(n.exported === null ? {} : { exported: Boolean(n.exported) }),
          ...(n.attrs && Object.keys(n.attrs as object).length ? { attrs: n.attrs as Record<string, string | number | boolean> } : {}),
          evidence: n.evidence as Evidence[],
        })),
        edges: edges.map((e) => ({
          id: String(e.edge_id),
          src: String(e.src),
          dst: e.dst === null ? null : String(e.dst),
          relation: e.relation as Edge["relation"],
          resolution: e.resolution as Edge["resolution"],
          ...(e.reason === null ? {} : { reason: String(e.reason) }),
          evidence: e.evidence as Evidence[],
        })),
      };
    },

    async loadSource(snapshotId, path) {
      if (!isSnapshotId(snapshotId) || path.length === 0 || path.length > 1024) return null;
      const r = (await q("select path, content, line_count from public.file_sources where snapshot_id = $1 and path = $2", [snapshotId, path]))[0];
      return r ? { path: String(r.path), content: String(r.content), lineCount: Number(r.line_count) } : null;
    },

    async loadLines(snapshotId, path, from, to) {
      const s = await this.loadSource(snapshotId, path);
      if (!s) return null;
      const lines = s.content.split("\n");
      const a = Math.max(1, Math.min(from, lines.length));
      const b = Math.max(a, Math.min(to, lines.length, a + 199));
      return { startLine: a, lines: lines.slice(a - 1, b) };
    },

    async close() {
      await pool.end();
    },
  };
}
export { createFileReader, exportAnalyses } from "./files.js";
