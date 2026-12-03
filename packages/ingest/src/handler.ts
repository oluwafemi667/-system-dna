/**
 * The ingestion handler: one job from claim to complete, as a function of injected ports.
 *
 * Order of trust, first to last: payload shape, capability signature and expiry (before any database call), the
 * lease, the capability's claims against the job row, then the work. Nothing from the archive is trusted: it only
 * reaches this code through the collector's validated snapshot.
 *
 * Fetching and sandbox extraction are ONE streaming pipeline (bytes flow from GitHub into the extractor's stdin),
 * so they share the `fetching` stage. The `extracting` stage covers validating and accepting the extractor's output.
 */
import { CapabilityError, verifyJobCapability } from "@system-dna/authz";
import { z } from "zod";
import { FetchError } from "./fetcher.js";
import { selectSources } from "./sources.js";
import {
  AnalysisError,
  StoreError,
  type AnalysisOutput,
  type Analyzer,
  type Extractor,
  type FileRecord,
  type FindingRecord,
  type Fetcher,
  type IngestStage,
  type JobContext,
  type RepoSpec,
  type RepoVerifier,
  type SnapshotView,
  type WorkerStore,
} from "./ports.js";

export const PayloadSchema = z.strictObject({ jobId: z.uuid(), capability: z.string().min(20).max(2048) });
export type IngestPayload = z.infer<typeof PayloadSchema>;

export type IngestOutcome =
  | { kind: "completed"; files: number; findings: number }
  /** The job went back to queued. The queue should redeliver it later. */
  | { kind: "retry"; code: string }
  | { kind: "failed"; code: string }
  | { kind: "poison"; code: string }
  | { kind: "cancelled" }
  /** The job ended (cancelled or poisoned) during the claim. */
  | { kind: "ended" }
  /** Another worker holds a live lease. Redeliver later. */
  | { kind: "busy" }
  /** Already finished or unknown. Nothing to do. */
  | { kind: "ignored"; code: string }
  /** Forged, malformed or expired message. Never touched the database. */
  | { kind: "rejected"; code: string }
  /** The lease was lost mid-run. Another worker owns the job now. */
  | { kind: "lease_lost" };

export interface IngestLogEvent {
  event: string;
  jobId: string;
  stage?: string;
  code?: string;
}

export interface IngestDeps {
  store: WorkerStore;
  fetcher: Fetcher;
  extractor: Extractor;
  analyzer: Analyzer;
  verifier?: RepoVerifier;
  /** HMAC secret shared with the web app (>= 32 bytes). Never logged. */
  capabilitySecret: string;
  workerId: string;
  leaseSeconds?: number;
  heartbeatMs?: number;
  batchSize?: number;
  now?: () => number;
  /** Called with ids and codes only. Never with paths, content or secrets. */
  log?: (e: IngestLogEvent) => void;
  /** Optional extra hook, called after the built-in graph persistence and before the snapshot is finished. */
  persistGraph?: (input: { jobId: string; lease: string; context: JobContext; snapshot: SnapshotView; analysis: AnalysisOutput }) => Promise<void>;
}

class PipelineError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly stage: IngestStage | null,
  ) {
    super(code);
    this.name = "PipelineError";
  }
}
class CancelledError extends Error {}
class LeaseLostError extends Error {}

const CODE_OK = /^[a-z0-9_]{3,48}$/;
const safeCode = (c: string, fallback: string): string => {
  const s = c.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 48);
  return CODE_OK.test(s) ? s : fallback;
};

function classify(e: unknown, stage: IngestStage | null): PipelineError | CancelledError | LeaseLostError {
  if (e instanceof PipelineError || e instanceof CancelledError || e instanceof LeaseLostError) return e;
  if (e instanceof StoreError) {
    if (e.code === "cancelled") return new CancelledError();
    if (e.code === "lease_lost") return new LeaseLostError();
    return new PipelineError("persist_failed", true, stage);
  }
  if (e instanceof FetchError) {
    if (e.code === "aborted") return new CancelledError();
    return new PipelineError(`fetch_${e.code}`, e.retryable, "fetching");
  }
  if (e instanceof AnalysisError) return new PipelineError(safeCode(e.code, "analyze_failed"), e.retryable, "analyzing");
  return new PipelineError("internal_error", true, stage);
}

function toFileRecord(f: SnapshotView["files"][number]): FileRecord {
  return { path: f.path, sha256: f.sha256, sizeBytes: f.size, language: f.language, redacted: f.redacted };
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export async function runIngestionJob(deps: IngestDeps, rawPayload: unknown, outerSignal?: AbortSignal): Promise<IngestOutcome> {
  const { store } = deps;
  const log = deps.log ?? ((): void => undefined);
  const now = deps.now ?? Date.now;
  const leaseSeconds = deps.leaseSeconds ?? 900;
  const batchSize = Math.min(deps.batchSize ?? 2000, 5000);

  const payload = PayloadSchema.safeParse(rawPayload);
  if (!payload.success) return { kind: "rejected", code: "bad_payload" };
  const { jobId, capability } = payload.data;

  // L2, before any database call: a forged, tampered, replayed-after-expiry or mismatched message stops here.
  try {
    verifyJobCapability(deps.capabilitySecret, capability, { jobId }, now());
  } catch (e) {
    const code = e instanceof CapabilityError ? `capability_${e.code}` : "capability_invalid";
    log({ event: "rejected", jobId, code });
    return { kind: "rejected", code };
  }

  let lease: string | null;
  try {
    lease = await store.claim(jobId, deps.workerId, leaseSeconds);
  } catch (e) {
    if (e instanceof StoreError) {
      if (e.code === "lease_held") return { kind: "busy" };
      if (e.code === "job_terminal" || e.code === "not_found") return { kind: "ignored", code: e.code };
    }
    throw e;
  }
  if (lease === null) return { kind: "ended" };
  const token: string = lease;

  const abort = new AbortController();
  const signal = outerSignal ? AbortSignal.any([outerSignal, abort.signal]) : abort.signal;
  let beating = false;
  const hb = setInterval(() => {
    if (beating) return;
    beating = true;
    store
      .heartbeat(jobId, token, leaseSeconds)
      .then((r) => {
        if (r.cancelRequested) abort.abort(new CancelledError());
      })
      .catch((e: unknown) => {
        if (e instanceof StoreError && e.code === "lease_lost") abort.abort(new LeaseLostError());
        // Any other heartbeat error is transient: the next beat retries, and the lease still has time left.
      })
      .finally(() => {
        beating = false;
      });
  }, deps.heartbeatMs ?? Math.max(1000, Math.floor((leaseSeconds * 1000) / 3)));

  let currentStage: IngestStage | null = null;
  const stage = async (s: IngestStage): Promise<void> => {
    signal.throwIfAborted();
    currentStage = s;
    await store.beginStage(jobId, token, s);
    log({ event: "stage", jobId, stage: s });
  };
  const complete = (s: IngestStage, artifact: Record<string, number | string | boolean>): Promise<void> => store.completeStage(jobId, token, s, artifact);

  try {
    const ctx = await store.context(jobId, token);
    // L2 against the job row: the signed claims must match what the database says about this job.
    try {
      verifyJobCapability(deps.capabilitySecret, capability, { jobId, projectId: ctx.projectId, repoId: ctx.repoId, sha: ctx.sha }, now());
    } catch {
      throw new PipelineError("capability_mismatch", false, null);
    }

    const spec: RepoSpec = { owner: ctx.owner, repo: ctx.repo, sha: ctx.sha, repoId: ctx.repoId };
    await stage("fetching");
    if (deps.verifier) await deps.verifier.verify(spec, { signal });
    const archive = await deps.fetcher.fetch(spec, { signal });

    const result = await deps.extractor.extract({ archive, signal }, async (snapshot) => {
      // The stream has been fully consumed and the output validated. Everything below reads the snapshot.
      await complete("fetching", { bytes: archive.bytes() });
      await stage("extracting");
      await complete("extracting", {
        files: snapshot.files.length,
        skipped: snapshot.manifest.skipped.length,
        findings: snapshot.manifest.findings.length,
        quarantined: snapshot.quarantined.length,
      });

      await stage("analyzing");
      const analysis = await deps.analyzer.analyze(snapshot, signal);
      await complete("analyzing", { analyzerVersion: analysis.analyzerVersion, ...analysis.summary });

      await stage("persisting");
      await store.openSnapshot(jobId, token, deps.extractor.extractorVersion, analysis.analyzerVersion);
      // Quarantined files (a secret found again after extraction) are not stored, and are reported as findings.
      const files = snapshot.files.filter((f) => !f.quarantined).map(toFileRecord);
      for (const part of chunks(files, batchSize)) {
        signal.throwIfAborted();
        await store.recordFiles(jobId, token, part);
      }
      const findings: FindingRecord[] = [
        ...snapshot.manifest.findings.map((f) => ({ file: f.file, type: f.type, ...(f.startLine === undefined ? {} : { startLine: f.startLine }), ...(f.endLine === undefined ? {} : { endLine: f.endLine }) })),
        ...snapshot.quarantined.map((q) => ({ file: q.file, type: safeCode(`rescan_${q.type}`, "rescan_secret").slice(0, 40), ...(q.startLine === undefined ? {} : { startLine: q.startLine }), ...(q.endLine === undefined ? {} : { endLine: q.endLine }) })),
      ];
      for (const part of chunks(findings, batchSize)) {
        signal.throwIfAborted();
        await store.recordFindings(jobId, token, part);
      }
      // Redacted text of the stored files, for the workbench and for evidence quotes.
      const sel = selectSources(snapshot, files.map((f) => f.path));
      for (const part of chunks(sel.records, 100)) {
        signal.throwIfAborted();
        await store.recordSources(jobId, token, part);
      }
      const graph = analysis.graph;
      if (graph) {
        const gb = Math.min(batchSize, 1000);
        for (const part of chunks([...graph.nodes], gb)) {
          signal.throwIfAborted();
          await store.recordNodes(jobId, token, part);
        }
        for (const part of chunks([...graph.edges], gb)) {
          signal.throwIfAborted();
          await store.recordEdges(jobId, token, part);
        }
        const partial = sel.capped ? [...graph.partial, { reason: "sources_capped", detail: "the total stored source size limit was reached; some file text is not stored" }] : graph.partial;
        await store.setGraphMeta(jobId, token, { complete: graph.complete && !sel.capped, partial, stats: graph.stats, nodes: graph.nodes.length, edges: graph.edges.length });
      }
      if (deps.persistGraph) await deps.persistGraph({ jobId, lease: token, context: ctx, snapshot, analysis });
      signal.throwIfAborted();
      await store.finish(jobId, token, files.length, findings.length);
      return { files: files.length, findings: findings.length };
    });

    if (result.kind === "failed") throw new PipelineError(safeCode(result.code, "extract_failed"), result.retryable, "fetching");
    log({ event: "completed", jobId });
    return { kind: "completed", ...result.value };
  } catch (raw) {
    const err = classify(signal.aborted && !(raw instanceof StoreError) && !(raw instanceof PipelineError) ? (signal.reason instanceof Error ? signal.reason : raw) : raw, currentStage);
    try {
      if (err instanceof LeaseLostError) return { kind: "lease_lost" };
      if (err instanceof CancelledError) {
        await store.ackCancel(jobId, token);
        log({ event: "cancelled", jobId });
        return { kind: "cancelled" };
      }
      const status = await store.fail(jobId, token, err.stage, safeCode(err.code, "internal_error"), err.retryable);
      log({ event: "failed", jobId, code: err.code, ...(err.stage ? { stage: err.stage } : {}) });
      if (status === "queued") return { kind: "retry", code: err.code };
      if (status === "poison") return { kind: "poison", code: err.code };
      return { kind: "failed", code: err.code };
    } catch (e2) {
      if (e2 instanceof StoreError && e2.code === "lease_lost") return { kind: "lease_lost" };
      throw e2;
    }
  } finally {
    clearInterval(hb);
  }
}
