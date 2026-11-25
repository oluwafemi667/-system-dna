/**
 * Ports: everything the ingestion handler needs from the outside world, as interfaces. The handler is a pure
 * function of these, so every failure path can be tested without a sandbox, a network or a model.
 */
import type { Readable } from "node:stream";
import type { Snapshot } from "@system-dna/collector";
import type { Edge, GraphNode } from "@system-dna/graph-model";

/** A public GitHub repository at ONE immutable commit. */
export interface RepoSpec {
  owner: string;
  repo: string;
  /** Lowercase 40-hex commit sha. Branches, tags, short shas and mutable refs are refused. */
  sha: string;
  /** Numeric GitHub repository id the project is bound to (L6/L7). */
  repoId: number;
}

export interface FetchedArchive {
  /** The compressed tarball bytes, exactly as received. Never decompressed or interpreted by the fetcher. */
  stream: Readable;
  /** Bytes received so far. */
  bytes(): number;
}

export interface Fetcher {
  fetch(spec: RepoSpec, opts: { signal: AbortSignal }): Promise<FetchedArchive>;
}

/** Checks that the repo id and the commit really belong together before any bytes are fetched. */
export interface RepoVerifier {
  verify(spec: RepoSpec, opts: { signal: AbortSignal }): Promise<void>;
}

/**
 * The validated output of a sandboxed extraction. It is valid ONLY inside the callback passed to `extract`,
 * because the scratch tmpfs is unmounted when the callback returns. This is W1's `Snapshot` from
 * `@system-dna/collector`, unchanged.
 */
export type SnapshotView = Pick<Snapshot, "manifest" | "files" | "quarantined" | "readFile" | "materialize">;

export type ExtractorResult<T> =
  | { kind: "complete"; value: T }
  /** The sandbox ran and the extractor (or the collector) refused. `code` is a short reason, never a path or value. */
  | { kind: "failed"; code: string; retryable: boolean };

export interface Extractor {
  extractorVersion: string;
  extract<T>(input: { archive: FetchedArchive; signal: AbortSignal }, use: (snapshot: SnapshotView) => Promise<T>): Promise<ExtractorResult<T>>;
}

/** The evidence-backed graph an analyzer produced. Persisted in the persisting stage; the database re-checks integrity. */
export interface GraphPayload {
  nodes: readonly GraphNode[];
  edges: readonly Edge[];
  /** False whenever anything was skipped, capped or timed out. Never a claim of runtime completeness. */
  complete: boolean;
  partial: readonly { reason: string; detail: string }[];
  /** Numbers only (counts, tier split). Never paths or text. */
  stats: Record<string, number>;
}

export interface AnalysisOutput {
  analyzerVersion: string;
  /** Absent for analyzers that produce no graph. Then the snapshot has files and findings but no nodes or edges. */
  graph?: GraphPayload;
  /** Small counts only. They are stored as a stage checkpoint, so they must never hold paths, snippets or secrets. */
  summary: Record<string, number>;
}

export interface Analyzer {
  analyzerVersion: string;
  /** Reads the validated, redacted snapshot. Must not execute, install or build repository code. */
  analyze(snapshot: SnapshotView, signal: AbortSignal): Promise<AnalysisOutput>;
}

/** Thrown by an analyzer to say whether a retry could help. Anything else is treated as a retryable internal error. */
export class AnalysisError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    message = code,
  ) {
    super(message);
    this.name = "AnalysisError";
  }
}

export interface JobContext {
  projectId: string;
  repoId: number;
  owner: string;
  repo: string;
  sha: string;
  attempt: number;
  stage: string | null;
  lastCompletedStage: string | null;
  completedStages: string[];
  cancelRequested: boolean;
}

export type IngestStage = "fetching" | "extracting" | "analyzing" | "persisting";

export interface FileRecord {
  path: string;
  sha256: string;
  sizeBytes: number;
  language?: string;
  redacted: boolean;
}

export interface FindingRecord {
  file: string;
  type: string;
  startLine?: number;
  endLine?: number;
}

export interface GraphMeta {
  complete: boolean;
  partial: readonly { reason: string; detail: string }[];
  stats: Record<string, number>;
  /** What the worker believes it wrote. The database refuses to continue if the rows disagree. */
  nodes: number;
  edges: number;
}

export type StoreErrorCode = "lease_held" | "job_terminal" | "not_found" | "lease_lost" | "cancelled" | "db_error";

export class StoreError extends Error {
  constructor(
    public readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

/** Worker-side access to the job state. The only implementation talks to Postgres through SECURITY DEFINER functions. */
export interface WorkerStore {
  /** Returns the lease token, or null when the job ended during the claim (cancelled or poisoned). */
  claim(jobId: string, worker: string, leaseSeconds: number): Promise<string | null>;
  context(jobId: string, lease: string): Promise<JobContext>;
  heartbeat(jobId: string, lease: string, extendSeconds: number): Promise<{ cancelRequested: boolean }>;
  beginStage(jobId: string, lease: string, stage: IngestStage): Promise<void>;
  completeStage(jobId: string, lease: string, stage: IngestStage, artifact: Record<string, number | string | boolean>): Promise<void>;
  openSnapshot(jobId: string, lease: string, extractorVersion: string, analyzerVersion: string): Promise<string>;
  recordFiles(jobId: string, lease: string, batch: FileRecord[]): Promise<number>;
  recordFindings(jobId: string, lease: string, batch: FindingRecord[]): Promise<number>;
  recordSources(jobId: string, lease: string, batch: readonly { path: string; content: string }[]): Promise<number>;
  recordNodes(jobId: string, lease: string, batch: readonly GraphNode[]): Promise<number>;
  recordEdges(jobId: string, lease: string, batch: readonly Edge[]): Promise<number>;
  setGraphMeta(jobId: string, lease: string, meta: GraphMeta): Promise<void>;
  finish(jobId: string, lease: string, expectFiles: number, expectFindings: number): Promise<void>;
  /** Returns the new job status: queued (retry), failed or poison. */
  fail(jobId: string, lease: string, stage: IngestStage | null, code: string, retryable: boolean): Promise<"queued" | "failed" | "poison">;
  ackCancel(jobId: string, lease: string): Promise<void>;
}
