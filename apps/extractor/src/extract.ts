import { excludedByName, scanText, type Finding } from "@system-dna/secrets";
import { createHash } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { resolveLimits, type Limits } from "./limits.js";
import {
  MANIFEST_VERSION,
  type AbortCode,
  type IncludedFile,
  type Manifest,
  type ManifestFinding,
  type SkippedEntry,
} from "./manifest.js";
import { foldKey, stripRoot, validateEntryPath } from "./paths.js";
import { TarError, TarReader, type TarEntry } from "./tar.js";

export class ExtractAbort extends Error {
  constructor(
    public readonly code: AbortCode,
    public readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

const IGNORED_DIRS = new Set(["node_modules", ".git"]);
const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\n/;

function languageOf(path: string): IncludedFile["language"] {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (["ts", "tsx", "mts", "cts"].includes(ext)) return "typescript";
  if (["js", "jsx", "mjs", "cjs"].includes(ext)) return "javascript";
  if (ext === "json" || ext === "jsonc") return "json";
  if (ext === "sql") return "sql";
  if (["md", "mdx", "html", "css", "yml", "yaml", "prisma"].includes(ext)) return "markup";
  return "other";
}

/** A short, safe-to-log description of a path we refuse to use. Never used as a path. */
function hint(bytes: Buffer): string {
  // Redact BEFORE truncating, so a token that straddles the cut is never shown in part.
  const redacted = scanText(bytes.toString("latin1"), "").redacted.slice(0, 120);
  return redacted.replace(/[^\x20-\x7e]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

function decodeText(buf: Buffer): { text: string; reencoded: boolean } | null {
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    if (buf.length % 2 !== 0) return null;
    const le = buf[0] === 0xff;
    const body = buf.subarray(2);
    const swapped = le ? body : Buffer.from(body).swap16();
    return { text: swapped.toString("utf16le"), reencoded: true };
  }
  if (buf.includes(0)) return null;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), reencoded: false };
  } catch {
    return null;
  }
}

/** Writes below one root. It never creates links and never follows one. */
class SafeTree {
  private readonly known = new Set<string>();
  readonly root: string;
  constructor(outDir: string) {
    mkdirSync(outDir, { recursive: true, mode: 0o755 });
    this.root = join(realpathSync(outDir), "tree");
    mkdirSync(this.root, { mode: 0o755 });
    this.known.add("");
  }

  private ensureDir(rel: string): void {
    if (this.known.has(rel)) return;
    const slash = rel.lastIndexOf("/");
    if (slash >= 0) this.ensureDir(rel.slice(0, slash));
    const full = join(this.root, rel);
    try {
      mkdirSync(full, { mode: 0o755 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const st = lstatSync(full);
    if (!st.isDirectory()) throw new ExtractAbort("internal_error", "a directory was expected");
    // Directories are only ever created by this class, but verify the resolved location anyway.
    if (!realpathSync(full).startsWith(this.root + sep)) throw new ExtractAbort("internal_error", "directory resolved outside the root");
    this.known.add(rel);
  }

  /** Create the file exclusively, without following a link at the final component. Returns false if it already exists. */
  write(rel: string, bytes: Buffer): boolean {
    const slash = rel.lastIndexOf("/");
    if (slash >= 0) this.ensureDir(rel.slice(0, slash));
    let fd: number;
    try {
      fd = openSync(join(this.root, rel), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
    try {
      let off = 0;
      while (off < bytes.length) off += writeSync(fd, bytes, off, bytes.length - off);
    } finally {
      closeSync(fd);
    }
    return true;
  }
}

export interface ExtractResult {
  manifest: Manifest;
  /** Where the redacted tree was written. Only meaningful when `manifest.outcome` is "complete". */
  treeDir: string;
}

/**
 * Read a gzip-compressed tar stream, enforce every limit while streaming, and write the redacted files and a
 * manifest below `outDir`. Never throws for hostile input: an abort is reported in the manifest.
 */
export async function extractArchive(input: Readable, outDir: string, override: Partial<Limits> = {}): Promise<ExtractResult> {
  const limits = resolveLimits(override);
  const tree = new SafeTree(outDir);

  let compressed = 0;
  let uncompressed = 0;
  let entries = 0;
  let written = 0;
  let root: string | null = null;

  const files: IncludedFile[] = [];
  const skipped: SkippedEntry[] = [];
  const findings: ManifestFinding[] = [];
  const ignored = new Map<string, number>();
  const kinds = new Map<string, "file" | "dir">();
  let gitmodules: string | null = null;

  const skip = (s: SkippedEntry): void => void skipped.push(s);
  const addFindings = (file: string, list: Finding[]): void => {
    for (const f of list) {
      if (findings.length >= limits.maxFindings) throw new ExtractAbort("entry_limit", "too many secret findings");
      findings.push({ file, type: f.type, ...(f.startLine === undefined ? {} : { startLine: f.startLine, endLine: f.endLine }) });
    }
  };

  /** Register a directory chain in the collision map. Returns a reason when a file already occupies a name. */
  const registerDirs = (parts: string[]): "ok" | "conflict" => {
    for (let i = 1; i <= parts.length; i++) {
      const key = foldKey(parts.slice(0, i).join("/"));
      const k = kinds.get(key);
      if (k === "file") return "conflict";
      if (!k) kinds.set(key, "dir");
    }
    return "ok";
  };

  let current: { rel: string; chunks: Buffer[]; size: number } | null = null;

  const storeFile = (rel: string, raw: Buffer): void => {
    const decoded = decodeText(raw);
    if (!decoded) return skip({ path: rel, pathIsValid: true, reason: "binary", size: raw.length });
    if (raw.length < 1024 && LFS_POINTER.test(decoded.text)) return skip({ path: rel, pathIsValid: true, reason: "lfs_pointer", size: raw.length });
    const { redacted, findings: found } = scanText(decoded.text, rel);
    const bytes = Buffer.from(redacted, "utf8");
    if (bytes.length > limits.maxFileBytes * 2) return skip({ path: rel, pathIsValid: true, reason: "too_large", detail: "too large after redaction", size: raw.length });
    if (written + bytes.length > limits.maxWrittenBytes) throw new ExtractAbort("written_too_large", "scratch quota would be exceeded");
    if (!tree.write(rel, bytes)) return skip({ path: rel, pathIsValid: true, reason: "collision", detail: "already written" });
    written += bytes.length;
    addFindings(rel, found);
    if (rel === ".gitmodules") gitmodules = redacted;
    files.push({
      path: rel,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      language: languageOf(rel),
      redacted: found.length > 0,
      reencoded: decoded.reencoded,
    });
  };

  const onEntry = (e: TarEntry): boolean => {
    entries++;
    if (entries > limits.maxEntries) throw new ExtractAbort("entry_limit", `more than ${limits.maxEntries} entries`);
    const v = validateEntryPath(e.nameBytes, limits);
    // Meta-only or unusable names are recorded with a hint, never as a path.
    if (!v.ok) {
      skip({ path: hint(e.nameBytes), pathIsValid: false, reason: "invalid_path", detail: v.reason, size: e.size });
      return false;
    }
    // A credential in a file NAME would travel in every manifest path, so such entries are dropped here.
    if (scanText(v.path, "").findings.length > 0) {
      skip({ path: hint(e.nameBytes), pathIsValid: false, reason: "invalid_path", detail: "secret_in_path", size: e.size });
      return false;
    }
    const split = stripRoot(v.path);
    if (root === null) root = split ? split.root : v.path.replace(/\/$/, "");
    const top = split ? split.root : v.path;
    if (top !== root) throw new ExtractAbort("multiple_roots", "entries live under more than one top-level directory");
    if (!split) {
      // The root directory itself is fine. A file at the top level is not inside it.
      if (e.type !== "5") skip({ path: v.path, pathIsValid: true, reason: "outside_root", size: e.size });
      return false;
    }
    const rel = split.rel;
    if (rel === "") return false;
    const parts = rel.split("/");

    const ignoredAt = parts.findIndex((p) => IGNORED_DIRS.has(p));
    if (ignoredAt >= 0) {
      const prefix = parts.slice(0, ignoredAt + 1).join("/");
      ignored.set(prefix, (ignored.get(prefix) ?? 0) + 1);
      return false;
    }

    switch (e.type) {
      case "5":
        registerDirs(parts);
        return false;
      case "1":
        skip({ path: rel, pathIsValid: true, reason: "hardlink" });
        return false;
      case "2":
        skip({ path: rel, pathIsValid: true, reason: "symlink" });
        return false;
      case "3":
      case "4":
      case "6":
        skip({ path: rel, pathIsValid: true, reason: "special_file" });
        return false;
      case "0":
      case "7":
        break;
      default:
        skip({ path: rel, pathIsValid: true, reason: "unsupported_type", detail: `type ${e.type.charCodeAt(0)}`, size: e.size });
        return false;
    }

    if (excludedByName(rel)) {
      skip({ path: rel, pathIsValid: true, reason: "secret_file", size: e.size });
      addFindings(rel, [{ type: "secret_file" }]);
      return false;
    }
    const key = foldKey(rel);
    if (kinds.has(key)) {
      skip({ path: rel, pathIsValid: true, reason: kinds.get(key) === "dir" ? "path_conflict" : "collision", size: e.size });
      return false;
    }
    if (registerDirs(parts.slice(0, -1)) === "conflict") {
      skip({ path: rel, pathIsValid: true, reason: "path_conflict", size: e.size });
      return false;
    }
    kinds.set(key, "file");
    if (e.size > limits.maxFileBytes) {
      skip({ path: rel, pathIsValid: true, reason: "too_large", size: e.size });
      return false;
    }
    current = { rel, chunks: [], size: 0 };
    return true;
  };

  const reader = new TarReader(
    {
      entry: onEntry,
      data: (c) => {
        if (current) {
          current.chunks.push(Buffer.from(c));
          current.size += c.length;
        }
      },
      entryEnd: () => {
        if (!current) return;
        const { rel, chunks } = current;
        current = null;
        storeFile(rel, Buffer.concat(chunks));
      },
    },
    limits.maxMetaBytes,
    limits.maxUncompressedBytes,
  );

  const finishManifest = (abort?: { code: AbortCode; detail: string }): Manifest => {
    if (!abort) {
      for (const [prefix, count] of ignored) skip({ path: prefix, pathIsValid: true, reason: "ignored_dir", entries: count });
      if (gitmodules !== null) {
        for (const m of (gitmodules as string).matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) {
          const p = validateEntryPath(m[1] ?? "", limits);
          if (p.ok) skip({ path: p.path, pathIsValid: true, reason: "submodule", detail: "not fetched" });
        }
      }
    }
    return {
      version: MANIFEST_VERSION,
      outcome: abort ? "aborted" : "complete",
      ...(abort ? { abort: { code: abort.code, detail: abort.detail.slice(0, 300) } } : {}),
      limits,
      stats: { compressedBytes: compressed, uncompressedBytes: uncompressed, entries, bytesWritten: written },
      files: abort ? [] : files,
      skipped: abort ? [] : skipped,
      findings: abort ? [] : findings,
    };
  };

  const gunzip = createGunzip();
  let idle: NodeJS.Timeout | undefined;
  let timeoutError: ExtractAbort | null = null;
  const abortStreams = (err: ExtractAbort): void => {
    timeoutError = err;
    input.destroy();
    gunzip.destroy();
  };
  const armIdle = (): void => {
    clearTimeout(idle);
    idle = setTimeout(() => abortStreams(new ExtractAbort("idle_timeout", `no data for ${limits.idleTimeoutMs} ms`)), limits.idleTimeoutMs);
  };
  const total = setTimeout(() => abortStreams(new ExtractAbort("total_timeout", `more than ${limits.totalTimeoutMs} ms`)), limits.totalTimeoutMs);
  armIdle();

  let abort: { code: AbortCode; detail: string } | undefined;
  try {
    input.on("data", (chunk: Buffer) => {
      compressed += chunk.length;
      armIdle();
      if (compressed > limits.maxCompressedBytes) abortStreams(new ExtractAbort("compressed_too_large", `more than ${limits.maxCompressedBytes} compressed bytes`));
    });
    input.on("error", () => undefined);
    input.pipe(gunzip);
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      uncompressed += chunk.length;
      if (uncompressed > limits.maxUncompressedBytes) throw new ExtractAbort("uncompressed_too_large", `more than ${limits.maxUncompressedBytes} bytes`);
      if (uncompressed > limits.ratioGraceBytes && uncompressed > limits.maxExpansionRatio * Math.max(1, compressed)) {
        throw new ExtractAbort("expansion_ratio", `expansion ratio above ${limits.maxExpansionRatio}:1`);
      }
      reader.push(chunk);
    }
    if (timeoutError) throw timeoutError;
    reader.finish();
    if (entries === 0) throw new ExtractAbort("empty_archive", "no entries");
  } catch (e) {
    if (timeoutError) abort = { code: (timeoutError as ExtractAbort).code, detail: (timeoutError as ExtractAbort).detail };
    else if (e instanceof ExtractAbort) abort = { code: e.code, detail: e.detail };
    else if (e instanceof TarError) abort = { code: e.code, detail: e.detail };
    else if ((e as NodeJS.ErrnoException).code?.startsWith("Z_")) abort = { code: "malformed_archive", detail: `gzip: ${(e as NodeJS.ErrnoException).code}` };
    else abort = { code: "internal_error", detail: (e as Error).name };
  } finally {
    clearTimeout(idle);
    clearTimeout(total);
    input.destroy();
    gunzip.destroy();
  }

  const manifest = finishManifest(abort);
  const tmp = join(outDir, ".manifest.tmp");
  writeFileSync(tmp, JSON.stringify(manifest));
  const fd = openSync(tmp, "r");
  fsyncSync(fd);
  closeSync(fd);
  renameSync(tmp, join(outDir, "manifest.json"));
  return { manifest, treeDir: tree.root };
}
