/**
 * Worker-side collection of the extractor's output. The sandbox ran on hostile bytes, so EVERYTHING it left
 * behind is untrusted: the manifest is re-validated, the tree is audited without following links, every file is
 * compared with its manifest entry by size and SHA-256, and the content is scanned for secrets again.
 */
import { MAX_MANIFEST_BYTES, validateManifest, type IncludedFile, type Manifest } from "@system-dna/extractor/manifest";
import { DEFAULT_LIMITS, type Limits } from "@system-dna/extractor";
import { scanText } from "@system-dna/secrets";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { CollectError } from "./errors.js";

export interface QuarantineRecord {
  file: string;
  type: string;
  startLine?: number | undefined;
  endLine?: number | undefined;
}

export interface SnapshotFile extends IncludedFile {
  /** A secret was found again after extraction. The content is not available through `readFile`. */
  quarantined: boolean;
}

export interface Snapshot {
  outcome: "complete";
  manifest: Manifest;
  files: SnapshotFile[];
  quarantined: QuarantineRecord[];
  /** Read one validated, non-quarantined file. Re-checks size and hash. Only valid while the output is mounted. */
  readFile(path: string): Buffer;
  /** Copy the validated, non-quarantined files into a worker-owned directory (created, must be empty or absent). */
  materialize(destDir: string): void;
}

export interface AbortedOutput {
  outcome: "aborted";
  manifest: Manifest;
}

export interface CollectOptions {
  /** The limits the CALLER enforces, not the ones the manifest claims. */
  limits?: Limits;
  maxManifestBytes?: number;
  /** Disable the second secret scan. Only for tests that need it off. Default true. */
  rescan?: boolean;
}

const OPEN_READ = constants.O_RDONLY | constants.O_NOFOLLOW;

function readFd(fd: number, size: number): Buffer {
  const buf = Buffer.alloc(size);
  let off = 0;
  while (off < size) {
    const n = readSync(fd, buf, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return off === size ? buf : buf.subarray(0, off);
}

function readManifest(path: string, maxBytes: number): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, OPEN_READ);
    const st = fstatSync(fd);
    if (!st.isFile()) throw new CollectError("manifest_invalid", "manifest is not a regular file");
    if (st.size > maxBytes) throw new CollectError("manifest_too_large", `${st.size} bytes`);
    const buf = readFd(fd, st.size);
    try {
      return JSON.parse(buf.toString("utf8")) as unknown;
    } catch {
      throw new CollectError("manifest_invalid", "not valid JSON");
    }
  } catch (e) {
    if (e instanceof CollectError) throw e;
    throw new CollectError("manifest_invalid", `cannot read manifest (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Every regular file under `root` as a relative posix path. Anything else is an error. Never follows links. */
function auditTree(root: string, realRoot: string, limits: Limits): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > limits.maxDepth + 1) throw new CollectError("tree_invalid", "tree is deeper than the limit");
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) throw new CollectError("tree_invalid", "a symbolic link is present");
      if (st.isDirectory()) {
        walk(abs, relPath, depth + 1);
      } else if (st.isFile()) {
        if (st.nlink !== 1) throw new CollectError("tree_invalid", "a file has more than one hard link");
        const real = realpathSync(abs);
        if (!real.startsWith(realRoot + sep)) throw new CollectError("tree_invalid", "a file resolves outside the tree");
        out.push(relPath);
        if (out.length > limits.maxEntries) throw new CollectError("tree_invalid", "more files than the entry limit");
      } else {
        throw new CollectError("tree_invalid", "a device, pipe or socket is present");
      }
    }
  };
  walk(root, "", 0);
  return out;
}

function readVerified(realRoot: string, f: IncludedFile): Buffer {
  const fd = openSync(join(realRoot, ...f.path.split("/")), OPEN_READ);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new CollectError("tree_invalid", "not a plain file when opened");
    if (st.size !== f.size) throw new CollectError("size_mismatch");
    const buf = readFd(fd, st.size);
    if (buf.length !== f.size) throw new CollectError("size_mismatch");
    if (createHash("sha256").update(buf).digest("hex") !== f.sha256) throw new CollectError("hash_mismatch");
    return buf;
  } finally {
    closeSync(fd);
  }
}

export function collectOutput(outDir: string, options: CollectOptions = {}): Snapshot | AbortedOutput {
  const limits = options.limits ?? DEFAULT_LIMITS;
  let rootSt;
  try {
    rootSt = lstatSync(outDir);
  } catch {
    throw new CollectError("outdir_invalid", "cannot stat the output directory");
  }
  if (!rootSt.isDirectory()) throw new CollectError("outdir_invalid", "not a directory");
  const entries = readdirSync(outDir);
  for (const n of entries) if (n !== "manifest.json" && n !== "tree") throw new CollectError("unexpected_entry", "unlisted entry beside the manifest");
  if (!entries.includes("manifest.json")) throw new CollectError("manifest_invalid", "manifest.json is missing");

  const raw = readManifest(join(outDir, "manifest.json"), Math.min(options.maxManifestBytes ?? MAX_MANIFEST_BYTES, MAX_MANIFEST_BYTES));
  const v = validateManifest(raw, limits);
  if (!v.ok) throw new CollectError("manifest_invalid", v.errors.slice(0, 3).join("; "));
  const manifest = v.manifest;
  if (manifest.outcome === "aborted") return { outcome: "aborted", manifest };

  const treeDir = join(outDir, "tree");
  const listed = new Map(manifest.files.map((f) => [f.path, f]));
  let actual: string[] = [];
  let realRoot = "";
  if (entries.includes("tree")) {
    const ts = lstatSync(treeDir);
    if (ts.isSymbolicLink() || !ts.isDirectory()) throw new CollectError("tree_invalid", "tree is not a plain directory");
    realRoot = realpathSync(treeDir);
    if (realRoot !== join(realpathSync(outDir), "tree")) throw new CollectError("tree_invalid", "tree resolves elsewhere");
    actual = auditTree(treeDir, realRoot, limits);
  } else if (manifest.files.length > 0) {
    throw new CollectError("file_missing", "tree directory is missing");
  }
  const actualSet = new Set(actual);
  for (const p of actual) if (!listed.has(p)) throw new CollectError("file_unlisted", "the tree holds a file the manifest does not list");
  for (const p of listed.keys()) if (!actualSet.has(p)) throw new CollectError("file_missing", "a listed file is absent from the tree");

  const quarantined: QuarantineRecord[] = [];
  const files: SnapshotFile[] = [];
  const quarantineSet = new Set<string>();
  for (const f of manifest.files) {
    const buf = readVerified(realRoot, f);
    let isQ = false;
    if (options.rescan !== false) {
      const found = scanText(buf.toString("utf8"), f.path).findings;
      if (found.length > 0) {
        isQ = true;
        quarantineSet.add(f.path);
        for (const x of found) quarantined.push({ file: f.path, type: x.type, startLine: x.startLine, endLine: x.endLine });
      }
    }
    files.push({ ...f, quarantined: isQ });
  }
  const byPath = new Map(files.map((f) => [f.path, f]));

  const readFile = (path: string): Buffer => {
    const f = byPath.get(path);
    if (!f) throw new CollectError("file_missing", "not part of this snapshot");
    if (f.quarantined) throw new CollectError("quarantined", "content withheld after a second secret scan");
    return readVerified(realRoot, f);
  };
  const materialize = (destDir: string): void => {
    mkdirSync(destDir, { recursive: true });
    if (readdirSync(destDir).length > 0) throw new CollectError("dest_invalid", "destination is not empty");
    for (const f of files) {
      if (f.quarantined) continue;
      const target = join(destDir, ...f.path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFile(f.path), { flag: "wx", mode: 0o644 });
    }
  };
  return { outcome: "complete", manifest, files, quarantined, readFile, materialize };
}
