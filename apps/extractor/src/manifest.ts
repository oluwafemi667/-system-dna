/**
 * The manifest is the extractor's report. It is UNTRUSTED output: the extractor ran on hostile bytes, so
 * the worker validates it as strictly as any other input (spec 6.2, "Manifest trust"). This module has no
 * dependency on the extraction code, so the credentialed worker can import it without importing a parser.
 */
import { excludedByName } from "@system-dna/secrets";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { z } from "zod";
import { DEFAULT_LIMITS, type Limits } from "./limits.js";
import { foldKey, validateEntryPath } from "./paths.js";

export const MANIFEST_VERSION = 1;
/** The worker refuses to even read a manifest bigger than this. */
export const MAX_MANIFEST_BYTES = 48 * 1024 * 1024;

export const SKIP_REASONS = [
  "too_large",
  "binary",
  "lfs_pointer",
  "submodule",
  "symlink",
  "hardlink",
  "special_file",
  "unsupported_type",
  "ignored_dir",
  "secret_file",
  "invalid_path",
  "collision",
  "path_conflict",
  "outside_root",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export const ABORT_CODES = [
  "compressed_too_large",
  "uncompressed_too_large",
  "expansion_ratio",
  "entry_limit",
  "written_too_large",
  "idle_timeout",
  "total_timeout",
  "malformed_archive",
  "multiple_roots",
  "empty_archive",
  "internal_error",
] as const;
export type AbortCode = (typeof ABORT_CODES)[number];

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const shortText = z.string().max(300);

export const IncludedFileSchema = z
  .object({
    path: z.string().min(1).max(1024),
    size: z.number().int().nonnegative(),
    sha256,
    language: z.enum(["typescript", "javascript", "json", "sql", "markup", "other"]),
    /** The stored bytes differ from the archive's because a secret was replaced. */
    redacted: z.boolean(),
    /** The archive stored this file as UTF-16. It is stored as UTF-8. */
    reencoded: z.boolean(),
  })
  .strict();
export type IncludedFile = z.infer<typeof IncludedFileSchema>;

export const SkippedEntrySchema = z
  .object({
    /** A validated path when there is one. Otherwise a short, escaped description that is NEVER used as a path. */
    path: z.string().max(1024),
    pathIsValid: z.boolean(),
    reason: z.enum(SKIP_REASONS),
    detail: shortText.optional(),
    size: z.number().int().nonnegative().optional(),
    /** For `ignored_dir`: how many archive entries were inside. */
    entries: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SkippedEntry = z.infer<typeof SkippedEntrySchema>;

export const FindingSchema = z
  .object({
    file: z.string().max(1024),
    type: z.string().max(40),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
  })
  .strict();
export type ManifestFinding = z.infer<typeof FindingSchema>;

const LimitsSchema = z
  .object({
    maxCompressedBytes: z.number(),
    maxUncompressedBytes: z.number(),
    maxExpansionRatio: z.number(),
    ratioGraceBytes: z.number(),
    maxFileBytes: z.number(),
    maxEntries: z.number(),
    maxDepth: z.number(),
    maxPathBytes: z.number(),
    maxComponentBytes: z.number(),
    maxWrittenBytes: z.number(),
    idleTimeoutMs: z.number(),
    totalTimeoutMs: z.number(),
    maxMetaBytes: z.number(),
    maxFindings: z.number(),
  })
  .strict();

export const ManifestSchema = z
  .object({
    version: z.literal(MANIFEST_VERSION),
    outcome: z.enum(["complete", "aborted"]),
    abort: z.object({ code: z.enum(ABORT_CODES), detail: shortText }).strict().optional(),
    limits: LimitsSchema,
    stats: z
      .object({
        compressedBytes: z.number().int().nonnegative(),
        uncompressedBytes: z.number().int().nonnegative(),
        entries: z.number().int().nonnegative(),
        bytesWritten: z.number().int().nonnegative(),
      })
      .strict(),
    files: z.array(IncludedFileSchema).max(DEFAULT_LIMITS.maxEntries),
    skipped: z.array(SkippedEntrySchema).max(DEFAULT_LIMITS.maxEntries),
    findings: z.array(FindingSchema).max(DEFAULT_LIMITS.maxFindings),
  })
  .strict();
export type Manifest = z.infer<typeof ManifestSchema>;

export type ValidationResult = { ok: true; manifest: Manifest } | { ok: false; errors: string[] };

/**
 * Validate an untrusted manifest. Never throws. Checks the schema, re-verifies every path with the same rules
 * the extractor used, and checks the numbers against each other and against the limits the CALLER enforces
 * (not the ones the manifest claims).
 */
export function validateManifest(raw: unknown, enforced: Limits = DEFAULT_LIMITS): ValidationResult {
  const parsed = ManifestSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.slice(0, 5).map((i) => `schema: ${i.path.join(".")} ${i.message}`) };
  const m = parsed.data;
  const errors: string[] = [];
  const fail = (e: string): void => void (errors.length < 10 && errors.push(e));

  for (const key of Object.keys(enforced) as Array<keyof Limits>) {
    if (m.limits[key] > enforced[key]) fail(`manifest claims looser limit ${key}`);
  }
  if (m.outcome === "aborted") {
    if (!m.abort) fail("aborted manifest without an abort code");
    if (m.files.length > 0) fail("aborted manifest lists files");
    return errors.length ? { ok: false, errors } : { ok: true, manifest: m };
  }
  if (m.abort) fail("complete manifest carries an abort code");

  if (m.stats.compressedBytes > enforced.maxCompressedBytes) fail("compressed bytes exceed the cap");
  if (m.stats.uncompressedBytes > enforced.maxUncompressedBytes) fail("uncompressed bytes exceed the cap");
  if (m.stats.uncompressedBytes > 0 && m.stats.uncompressedBytes > enforced.ratioGraceBytes && m.stats.uncompressedBytes > enforced.maxExpansionRatio * Math.max(1, m.stats.compressedBytes)) fail("expansion ratio exceeds the cap");
  if (m.stats.entries > enforced.maxEntries) fail("entry count exceeds the cap");
  if (m.stats.bytesWritten > enforced.maxWrittenBytes) fail("bytes written exceed the cap");

  const seen = new Map<string, string>();
  const dirs = new Set<string>();
  let total = 0;
  for (const f of m.files) {
    const v = validateEntryPath(f.path, enforced);
    if (!v.ok) fail(`included path rejected (${v.reason})`);
    else if (v.path !== f.path) fail("included path is not in canonical form");
    if (excludedByName(f.path)) fail("a credential file is listed as included");
    if (f.size > enforced.maxFileBytes * 2) fail("file larger than the per-file cap");
    total += f.size;
    const key = foldKey(f.path);
    if (seen.has(key)) fail("two included paths collide after case folding and normalization");
    seen.set(key, f.path);
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(foldKey(parts.slice(0, i).join("/")));
  }
  for (const key of seen.keys()) if (dirs.has(key)) fail("a path is both a file and a directory");
  if (total !== m.stats.bytesWritten) fail("file sizes do not add up to bytes written");
  for (const s of m.skipped) {
    if (s.pathIsValid) {
      const v = validateEntryPath(s.path, enforced);
      if (!v.ok) fail(`skipped path marked valid but rejected (${v.reason})`);
    }
  }
  const included = new Set(m.files.map((f) => f.path));
  for (const f of m.findings) if (f.type !== "secret_file" && !included.has(f.file)) fail("a finding points at a file that is not included");
  return errors.length ? { ok: false, errors } : { ok: true, manifest: m };
}

/** Read a manifest from disk without following links, refusing anything that is not a modest regular file. */
export function readManifestFile(path: string, enforced: Limits = DEFAULT_LIMITS): ValidationResult {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, errors: ["manifest is not a regular file"] };
    if (st.size > MAX_MANIFEST_BYTES) return { ok: false, errors: ["manifest is too large"] };
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    let json: unknown;
    try {
      json = JSON.parse(buf.toString("utf8"));
    } catch {
      return { ok: false, errors: ["manifest is not valid JSON"] };
    }
    return validateManifest(json, enforced);
  } catch (e) {
    return { ok: false, errors: [`cannot read manifest: ${(e as NodeJS.ErrnoException).code ?? "error"}`] };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
