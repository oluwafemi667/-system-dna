/**
 * Read-only view of the extracted tree. This is the ONLY way the analyzer reads repository bytes.
 *
 * Properties: only paths named in the file list are visible, so nothing outside the root can be read through the
 * compiler host. Every read re-checks the file with lstat (regular file, not a link, link count 1, size cap) and
 * confirms the real path is still under the root. The extractor and collector already guarantee this; the check is
 * defence in depth, because the analyzer must not trust that its input was prepared correctly.
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { posix, sep } from "node:path";

export type TreeSkipReason = "invalid_path" | "not_regular_file" | "too_large" | "unreadable" | "outside_root" | "duplicate";

export interface TreeSkip {
  path: string;
  reason: TreeSkipReason;
}

export function isSafeRelPath(p: string): boolean {
  if (p.length === 0 || p.length > 1024) return false;
  if (p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  return p.split("/").every((c) => c !== "" && c !== "." && c !== "..");
}

export class TreeFS {
  readonly root: string;
  private readonly files = new Set<string>();
  private readonly dirs = new Set<string>();
  private readonly children = new Map<string, Set<string>>();
  private readonly textCache = new Map<string, string | undefined>();
  readonly skipped: TreeSkip[] = [];

  constructor(
    rootDir: string,
    paths: readonly string[],
    private readonly maxFileBytes: number,
  ) {
    this.root = realpathSync(rootDir).split(sep).join("/");
    for (const p of paths) {
      if (!isSafeRelPath(p)) {
        this.skipped.push({ path: p.slice(0, 200), reason: "invalid_path" });
        continue;
      }
      if (this.files.has(p)) {
        this.skipped.push({ path: p, reason: "duplicate" });
        continue;
      }
      this.files.add(p);
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join("/");
        this.dirs.add(dir);
        const parent = i === 1 ? "" : parts.slice(0, i - 1).join("/");
        let set = this.children.get(parent);
        if (!set) this.children.set(parent, (set = new Set()));
        set.add(parts[i - 1] ?? "");
      }
    }
    this.dirs.add("");
  }

  /** Relative paths of every visible file, sorted. */
  list(): string[] {
    return [...this.files].sort();
  }

  has(rel: string): boolean {
    return this.files.has(rel);
  }

  hasDir(rel: string): boolean {
    return this.dirs.has(rel);
  }

  childDirs(rel: string): string[] {
    return [...(this.children.get(rel) ?? [])].sort();
  }

  abs(rel: string): string {
    return rel === "" ? this.root : `${this.root}/${rel}`;
  }

  /** Relative path for an absolute path under the root, or undefined if it is not under the root. */
  rel(abs: string): string | undefined {
    const n = posix.normalize(abs);
    if (n === this.root) return "";
    return n.startsWith(`${this.root}/`) ? n.slice(this.root.length + 1) : undefined;
  }

  /** Text of a visible file, or undefined (and a recorded skip) when it fails any check. UTF-8, BOM removed. */
  readText(rel: string): string | undefined {
    if (this.textCache.has(rel)) return this.textCache.get(rel);
    const out = this.readUncached(rel);
    this.textCache.set(rel, out);
    return out;
  }

  private readUncached(rel: string): string | undefined {
    if (!this.files.has(rel)) return undefined;
    const abs = this.abs(rel);
    try {
      const st = lstatSync(abs);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return this.skip(rel, "not_regular_file");
      if (st.size > this.maxFileBytes) return this.skip(rel, "too_large");
      const real = realpathSync(abs).split(sep).join("/");
      if (!real.startsWith(`${this.root}/`)) return this.skip(rel, "outside_root");
      const text = readFileSync(abs, "utf8");
      return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    } catch {
      return this.skip(rel, "unreadable");
    }
  }

  private skip(path: string, reason: TreeSkipReason): undefined {
    this.skipped.push({ path, reason });
    return undefined;
  }
}
