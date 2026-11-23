/**
 * Extraction limits. Defaults are spec section 6.2, unchanged. They can be made STRICTER, never looser:
 * `resolveLimits` clamps every override to the default, so a bad config or a compromised caller cannot
 * widen what the extractor accepts.
 */
const MiB = 1024 * 1024;

export interface Limits {
  /** Max compressed bytes read from the stream. */
  maxCompressedBytes: number;
  /** Max total uncompressed bytes, counting every entry including skipped ones. */
  maxUncompressedBytes: number;
  /** Max uncompressed to compressed ratio, tracked continuously once `ratioGraceBytes` have been produced. */
  maxExpansionRatio: number;
  ratioGraceBytes: number;
  /** Entries over this size are not written. Their bytes are discarded while streaming. */
  maxFileBytes: number;
  maxEntries: number;
  maxDepth: number;
  maxPathBytes: number;
  maxComponentBytes: number;
  /** Max bytes written to the scratch tree. Smaller than the uncompressed cap, as the spec requires. */
  maxWrittenBytes: number;
  /** No input for this long aborts the job. */
  idleTimeoutMs: number;
  totalTimeoutMs: number;
  /** Pax and GNU long-name headers are buffered. Bigger than this is malformed. */
  maxMetaBytes: number;
  maxFindings: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxCompressedBytes: 250 * MiB,
  maxUncompressedBytes: 1536 * MiB,
  maxExpansionRatio: 20,
  ratioGraceBytes: 4 * MiB,
  maxFileBytes: 5 * MiB,
  maxEntries: 200_000,
  maxDepth: 40,
  maxPathBytes: 1024,
  maxComponentBytes: 255,
  maxWrittenBytes: 1024 * MiB,
  idleTimeoutMs: 30_000,
  totalTimeoutMs: 180_000,
  maxMetaBytes: 64 * 1024,
  maxFindings: 100_000,
});

export function resolveLimits(override: Partial<Limits> = {}, base: Readonly<Limits> = DEFAULT_LIMITS): Limits {
  const out = { ...base } as Limits;
  for (const key of Object.keys(base) as Array<keyof Limits>) {
    const v = override[key];
    if (v === undefined) continue;
    if (!Number.isFinite(v) || v <= 0) throw new RangeError(`limit ${key} must be a positive number`);
    out[key] = Math.min(base[key], v);
  }
  return out;
}
