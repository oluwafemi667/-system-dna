/**
 * pg-boss wrapper. Messages carry ids only: `{ jobId, capability }`, where the capability is a short-lived signed
 * token over (jobId, projectId, repoId, sha). Everything else is read from the job row after the lease is taken.
 *
 * The job row is the source of truth. pg-boss is delivery: retries with backoff, a dead-letter queue, and
 * the `exclusive` queue policy with `singletonKey = jobId`, so re-enqueueing a job that is already queued or active
 * is a no-op.
 */
import { signJobCapability, type JobCapabilityClaims } from "@system-dna/authz";
import type { PgBoss } from "pg-boss";
import { runIngestionJob, type IngestDeps, type IngestOutcome, type IngestPayload } from "./handler.js";

export interface IngestQueueOptions {
  boss: PgBoss;
  /** Same secret the web app signs with. At least 32 bytes. */
  capabilitySecret: string;
  queueName?: string;
  deadLetterName?: string;
  /** Capability lifetime. Must outlive the longest queue delay plus retries. Default 6 hours. */
  capabilityTtlSeconds?: number;
  retryLimit?: number;
  retryDelaySeconds?: number;
}

export interface DispatchResult {
  jobId: string | null;
  outcome: IngestOutcome | { kind: "empty" };
}

export class IngestQueue {
  readonly queueName: string;
  readonly deadLetterName: string;
  private readonly boss: PgBoss;
  private readonly secret: string;
  private readonly ttl: number;
  private readonly retryLimit: number;
  private readonly retryDelay: number;

  constructor(o: IngestQueueOptions) {
    this.boss = o.boss;
    this.secret = o.capabilitySecret;
    this.queueName = o.queueName ?? "sd-ingest";
    this.deadLetterName = o.deadLetterName ?? "sd-ingest-dead";
    this.ttl = o.capabilityTtlSeconds ?? 6 * 3600;
    this.retryLimit = o.retryLimit ?? 5;
    this.retryDelay = o.retryDelaySeconds ?? 30;
  }

  /** Creates the queues. Safe to call repeatedly. */
  async init(): Promise<void> {
    await this.boss.createQueue(this.deadLetterName, { retentionSeconds: 30 * 24 * 3600 });
    await this.boss.createQueue(this.queueName, {
      retryLimit: this.retryLimit,
      retryDelay: this.retryDelay,
      retryBackoff: true,
      expireInSeconds: 3600,
      // One message per job key (the job id) may be queued or active at a time. Without this policy a singletonKey
      // alone does not deduplicate.
      policy: "exclusive",
      deadLetter: this.deadLetterName,
    });
  }

  /**
   * Enqueues one job. The caller has already created the job row (public.create_ingestion_job, as the user), which
   * is where authorization happened. Idempotent: a job already waiting or running is not duplicated.
   * Returns the pg-boss id, or null when the job was already queued.
   */
  async enqueue(claims: JobCapabilityClaims): Promise<string | null> {
    const payload: IngestPayload = { jobId: claims.jobId, capability: signJobCapability(this.secret, claims, this.ttl) };
    return this.boss.send(this.queueName, payload, { singletonKey: claims.jobId });
  }

  /** Fetches one message, runs it, and settles it according to the outcome. */
  async processOne(deps: IngestDeps, signal?: AbortSignal): Promise<DispatchResult> {
    const [msg] = await this.boss.fetch<unknown>(this.queueName, { batchSize: 1 });
    if (!msg) return { jobId: null, outcome: { kind: "empty" } };
    const jobId = (msg.data as { jobId?: string } | null)?.jobId ?? null;
    let outcome: IngestOutcome;
    try {
      outcome = await runIngestionJob(deps, msg.data, signal);
    } catch (e) {
      // An unexpected error (for example the database is down). Let pg-boss retry with backoff.
      await this.boss.fail(this.queueName, msg.id, { error: (e as Error).name });
      throw e;
    }
    switch (outcome.kind) {
      case "retry":
      case "busy":
      case "lease_lost":
        await this.boss.fail(this.queueName, msg.id, { outcome: outcome.kind });
        break;
      case "poison":
        // Quarantine: keep a copy for inspection, then settle the delivery.
        await this.boss.send(this.deadLetterName, { jobId, reason: outcome.code });
        await this.boss.complete(this.queueName, msg.id, { outcome: outcome.kind });
        break;
      default:
        await this.boss.complete(this.queueName, msg.id, { outcome: outcome.kind });
    }
    return { jobId, outcome };
  }

  /** Polls until the signal aborts. One job at a time per call; run several loops for more concurrency. */
  async run(deps: IngestDeps, opts: { signal: AbortSignal; idleMs?: number }): Promise<void> {
    while (!opts.signal.aborted) {
      try {
        const r = await this.processOne(deps, opts.signal);
        if (r.outcome.kind === "empty") await sleep(opts.idleMs ?? 2000, opts.signal);
      } catch {
        await sleep(opts.idleMs ?? 2000, opts.signal);
      }
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });
}
