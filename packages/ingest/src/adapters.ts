/**
 * Adapter from W1's collector to the Extractor port. The snapshot is handed to `use` while the scratch tmpfs is
 * still mounted, and the collector unmounts it afterwards, also when `use` throws.
 */
import { extractAndCollect, type LauncherConfig, type RunOptions } from "@system-dna/collector";
import type { Limits } from "@system-dna/extractor";
import type { Extractor, ExtractorResult, FetchedArchive, SnapshotView } from "./ports.js";

type ExtractAndCollect = typeof extractAndCollect;

export interface CollectorExtractorOptions {
  launcher: LauncherConfig;
  workDir: string;
  limits?: Partial<Limits>;
  extractorVersion: string;
  /** Injection point for tests. Defaults to the real collector. */
  run?: ExtractAndCollect;
}

export function collectorExtractor(o: CollectorExtractorOptions): Extractor {
  const run = o.run ?? extractAndCollect;
  return {
    extractorVersion: o.extractorVersion,
    async extract<T>(input: { archive: FetchedArchive; signal: AbortSignal }, use: (s: SnapshotView) => Promise<T>): Promise<ExtractorResult<T>> {
      const opts: RunOptions = { archive: input.archive.stream, workDir: o.workDir, launcher: o.launcher, ...(o.limits ? { limits: o.limits } : {}) };
      const r = await run(opts, (snapshot) => use(snapshot));
      const out = r.outcome;
      if (!r.unmounted) return { kind: "failed", code: "scratch_not_unmounted", retryable: false };
      switch (out.kind) {
        case "complete":
          return { kind: "complete", value: r.value as T };
        case "aborted":
          // Deterministic refusal of this archive: a retry would hit the same limit.
          return { kind: "failed", code: `extract_${out.aborted.manifest.abort?.code ?? "aborted"}`, retryable: false };
        case "untrusted_output":
          // The sandbox produced output that failed validation. Treated as a security signal, never retried.
          return { kind: "failed", code: "extract_untrusted_output", retryable: false };
        case "timeout":
          return { kind: "failed", code: "extract_timeout", retryable: true };
        case "setup_failed":
          return { kind: "failed", code: "sandbox_setup_failed", retryable: true };
        case "internal_error":
          return { kind: "failed", code: "extract_internal_error", retryable: true };
        default:
          return { kind: "failed", code: "extract_unexpected", retryable: true };
      }
    },
  };
}
