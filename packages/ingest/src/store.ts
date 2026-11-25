import pg from "pg";
import type { Edge, GraphNode } from "@system-dna/graph-model";
import { z } from "zod";
import { StoreError, type FileRecord, type GraphMeta, type FindingRecord, type IngestStage, type JobContext, type WorkerStore } from "./ports.js";

const ContextSchema = z.strictObject({
  projectId: z.uuid(),
  repoId: z.number().int().positive(),
  owner: z.string(),
  repo: z.string(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  attempt: z.number().int().positive(),
  stage: z.string().nullable(),
  lastCompletedStage: z.string().nullable(),
  completedStages: z.array(z.string()),
  cancelRequested: z.boolean(),
});

/** Maps the database's error text to a typed code. Messages come from our own functions, not from user input. */
export function mapDbError(e: unknown): StoreError {
  const err = e as { code?: string; message?: string };
  const m = err.message ?? "";
  if (/lease_held/.test(m)) return new StoreError("lease_held", "lease is held by another worker");
  if (/job_terminal/.test(m)) return new StoreError("job_terminal", "job is already finished");
  if (err.code === "P0002") return new StoreError("not_found", "job not found");
  if (/invalid lease token|lease expired|no active lease/.test(m)) return new StoreError("lease_lost", "lease is no longer valid");
  if (/cancel_requested/.test(m)) return new StoreError("cancelled", "job was cancelled");
  return new StoreError("db_error", `database error${err.code ? ` ${err.code}` : ""}: ${m.slice(0, 160)}`);
}

/**
 * The only worker-side database access. Every call is one SECURITY DEFINER function; the worker role has no table
 * privileges. Connect as `sd_worker`, never as a superuser.
 */
export class PgWorkerStore implements WorkerStore {
  constructor(private readonly pool: pg.Pool) {}

  private async call<T>(sql: string, params: unknown[]): Promise<T> {
    try {
      const r = await this.pool.query(sql, params);
      return r.rows[0]?.r as T;
    } catch (e) {
      throw mapDbError(e);
    }
  }

  claim(jobId: string, worker: string, leaseSeconds: number): Promise<string | null> {
    return this.call("select public.worker_claim_job($1, $2, $3) as r", [jobId, worker, leaseSeconds]);
  }
  async context(jobId: string, lease: string): Promise<JobContext> {
    const raw = await this.call<unknown>("select public.worker_get_job_context($1, $2) as r", [jobId, lease]);
    return ContextSchema.parse(raw);
  }
  heartbeat(jobId: string, lease: string, extendSeconds: number): Promise<{ cancelRequested: boolean }> {
    return this.call("select public.worker_heartbeat($1, $2, $3) as r", [jobId, lease, extendSeconds]);
  }
  async beginStage(jobId: string, lease: string, stage: IngestStage): Promise<void> {
    await this.call("select public.worker_begin_stage($1, $2, $3) as r", [jobId, lease, stage]);
  }
  async completeStage(jobId: string, lease: string, stage: IngestStage, artifact: Record<string, number | string | boolean>): Promise<void> {
    await this.call("select public.worker_complete_stage($1, $2, $3, $4::jsonb) as r", [jobId, lease, stage, JSON.stringify(artifact)]);
  }
  openSnapshot(jobId: string, lease: string, extractorVersion: string, analyzerVersion: string): Promise<string> {
    return this.call("select public.worker_open_snapshot($1, $2, $3, $4) as r", [jobId, lease, extractorVersion, analyzerVersion]);
  }
  recordFiles(jobId: string, lease: string, batch: FileRecord[]): Promise<number> {
    return this.call("select public.worker_record_files($1, $2, $3::jsonb) as r", [jobId, lease, JSON.stringify(batch)]);
  }
  recordFindings(jobId: string, lease: string, batch: FindingRecord[]): Promise<number> {
    return this.call("select public.worker_record_findings($1, $2, $3::jsonb) as r", [jobId, lease, JSON.stringify(batch)]);
  }
  recordSources(jobId: string, lease: string, batch: readonly { path: string; content: string }[]): Promise<number> {
    return this.call("select public.worker_record_sources($1, $2, $3::jsonb) as r", [jobId, lease, JSON.stringify(batch)]);
  }
  recordNodes(jobId: string, lease: string, batch: readonly GraphNode[]): Promise<number> {
    return this.call("select public.worker_record_nodes($1, $2, $3::jsonb) as r", [jobId, lease, JSON.stringify(batch)]);
  }
  recordEdges(jobId: string, lease: string, batch: readonly Edge[]): Promise<number> {
    return this.call("select public.worker_record_edges($1, $2, $3::jsonb) as r", [jobId, lease, JSON.stringify(batch)]);
  }
  async setGraphMeta(jobId: string, lease: string, m: GraphMeta): Promise<void> {
    await this.call("select public.worker_set_graph_meta($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) as r", [jobId, lease, m.complete, JSON.stringify(m.partial), JSON.stringify(m.stats), m.nodes, m.edges]);
  }
  async finish(jobId: string, lease: string, expectFiles: number, expectFindings: number): Promise<void> {
    await this.call("select public.worker_finish_job($1, $2, $3, $4) as r", [jobId, lease, expectFiles, expectFindings]);
  }
  fail(jobId: string, lease: string, stage: IngestStage | null, code: string, retryable: boolean): Promise<"queued" | "failed" | "poison"> {
    return this.call("select public.worker_fail_job($1, $2, $3, $4, $5) as r", [jobId, lease, stage, code, retryable]);
  }
  async ackCancel(jobId: string, lease: string): Promise<void> {
    await this.call("select public.worker_ack_cancel($1, $2) as r", [jobId, lease]);
  }
}
