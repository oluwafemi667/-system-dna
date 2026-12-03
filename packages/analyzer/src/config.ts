/**
 * tsconfig handling for UNTRUSTED repositories.
 *
 * A repository's tsconfig is data. We read only what resolution needs (`baseUrl`, `paths`, and an `extends` chain that
 * stays inside the tree) and ignore everything else. Specifically ignored and reported: `plugins` (would load code),
 * `typeRoots` and `types` (would read outside the tree), `rootDirs`, and any `extends` that leaves the tree or names a
 * package. File selection (`include`, `exclude`, `files`) is ignored: the extracted file list is the file set.
 */
import ts from "typescript";
import { posix } from "node:path";
import type { TreeFS } from "./treefs.js";

export interface ConfigNote {
  config: string;
  kind:
    | "ignored_option"
    | "extends_outside_tree"
    | "extends_package_ignored"
    | "extends_missing"
    | "extends_depth_exceeded"
    | "extends_cycle"
    | "paths_target_outside_tree"
    | "paths_limit_exceeded"
    | "parse_error"
    | "baseurl_outside_tree";
  detail?: string;
}

export interface ProjectConfig {
  /** Relative path of the tsconfig, or "" for the default project. */
  configPath: string;
  /** Relative directory the project applies to. */
  dir: string;
  /** Absolute path patterns, always inside the tree. */
  paths: Record<string, string[]>;
  /** Absolute baseUrl inside the tree, if one was given and honoured. */
  baseUrl: string | undefined;
  /** Alias keys the repository declared whose targets were all refused (outside the tree). They are aliases, not packages. */
  refusedAliasKeys: string[];
  notes: ConfigNote[];
}

const MAX_EXTENDS_DEPTH = 8;
const MAX_PATH_KEYS = 200;
const MAX_TARGETS = 20;
const IGNORED_OF_INTEREST = ["plugins", "typeRoots", "types", "rootDirs", "moduleSuffixes", "customConditions"];

interface RawConfig {
  dir: string;
  baseUrl?: string;
  baseUrlDir?: string;
  paths?: Record<string, string[]>;
  pathsDir?: string;
}

function parseJsonc(text: string): { value: unknown; error?: string } {
  const r = ts.parseConfigFileTextToJson("tsconfig.json", text);
  if (r.error) return { value: undefined, error: ts.flattenDiagnosticMessageText(r.error.messageText, " ") };
  return { value: r.config };
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function load(fs: TreeFS, rel: string, notes: ConfigNote[], seen: Set<string>, depth: number): RawConfig | undefined {
  if (seen.has(rel)) {
    notes.push({ config: rel, kind: "extends_cycle" });
    return undefined;
  }
  if (depth > MAX_EXTENDS_DEPTH) {
    notes.push({ config: rel, kind: "extends_depth_exceeded" });
    return undefined;
  }
  const text = fs.readText(rel);
  if (text === undefined) {
    notes.push({ config: rel, kind: "extends_missing" });
    return undefined;
  }
  const parsed = parseJsonc(text);
  const cfg = asRecord(parsed.value);
  if (!cfg) {
    notes.push({ config: rel, kind: "parse_error", ...(parsed.error ? { detail: parsed.error.slice(0, 200) } : {}) });
    return undefined;
  }
  seen = new Set(seen).add(rel);
  const dir = posix.dirname(rel) === "." ? "" : posix.dirname(rel);
  let merged: RawConfig = { dir };

  const ext = cfg["extends"];
  const exts = typeof ext === "string" ? [ext] : Array.isArray(ext) ? ext.filter((e): e is string => typeof e === "string") : [];
  for (const e of exts) {
    if (!e.startsWith("./") && !e.startsWith("../")) {
      notes.push({ config: rel, kind: "extends_package_ignored", detail: e.slice(0, 100) });
      continue;
    }
    const target = posix.normalize(posix.join(dir, e));
    if (target.startsWith("../") || target === ".." || posix.isAbsolute(target)) {
      notes.push({ config: rel, kind: "extends_outside_tree", detail: e.slice(0, 100) });
      continue;
    }
    const candidates = target.endsWith(".json") ? [target] : [`${target}.json`, `${target}/tsconfig.json`];
    const found = candidates.find((c) => fs.has(c));
    if (!found) {
      notes.push({ config: rel, kind: "extends_missing", detail: e.slice(0, 100) });
      continue;
    }
    const parent = load(fs, found, notes, seen, depth + 1);
    if (parent) merged = { ...merged, ...definedOnly(parent) };
  }

  const co = asRecord(cfg["compilerOptions"]);
  if (co) {
    for (const k of IGNORED_OF_INTEREST) if (k in co) notes.push({ config: rel, kind: "ignored_option", detail: k });
    if (typeof co["baseUrl"] === "string") {
      merged.baseUrl = co["baseUrl"];
      merged.baseUrlDir = dir;
    }
    const p = asRecord(co["paths"]);
    if (p) {
      const paths: Record<string, string[]> = {};
      let keys = 0;
      for (const [k, v] of Object.entries(p)) {
        if (++keys > MAX_PATH_KEYS) {
          notes.push({ config: rel, kind: "paths_limit_exceeded", detail: `more than ${MAX_PATH_KEYS} keys` });
          break;
        }
        if (!Array.isArray(v)) continue;
        paths[k] = v.filter((t): t is string => typeof t === "string").slice(0, MAX_TARGETS);
      }
      merged.paths = paths;
      merged.pathsDir = dir;
    }
  }
  return merged;
}

function definedOnly(c: RawConfig): Partial<RawConfig> {
  const out: Partial<RawConfig> = {};
  if (c.baseUrl !== undefined) out.baseUrl = c.baseUrl;
  if (c.baseUrlDir !== undefined) out.baseUrlDir = c.baseUrlDir;
  if (c.paths !== undefined) out.paths = c.paths;
  if (c.pathsDir !== undefined) out.pathsDir = c.pathsDir;
  return out;
}

function insideTree(fs: TreeFS, abs: string): boolean {
  return fs.rel(posix.normalize(abs)) !== undefined;
}

export function loadProjectConfig(fs: TreeFS, configPath: string): ProjectConfig {
  const notes: ConfigNote[] = [];
  const dir = posix.dirname(configPath) === "." ? "" : posix.dirname(configPath);
  const raw = load(fs, configPath, notes, new Set(), 0) ?? { dir };

  let baseUrl: string | undefined;
  if (raw.baseUrl !== undefined) {
    const abs = posix.normalize(`${fs.abs(raw.baseUrlDir ?? dir)}/${raw.baseUrl}`);
    if (insideTree(fs, abs)) baseUrl = abs;
    else notes.push({ config: configPath, kind: "baseurl_outside_tree", detail: raw.baseUrl.slice(0, 100) });
  }

  const paths: Record<string, string[]> = {};
  const refusedAliasKeys: string[] = [];
  if (raw.paths) {
    const base = baseUrl ?? fs.abs(raw.pathsDir ?? dir);
    for (const [key, targets] of Object.entries(raw.paths)) {
      const ok: string[] = [];
      for (const t of targets) {
        const abs = posix.normalize(`${base}/${t}`);
        if (insideTree(fs, abs) && !t.includes("\0")) ok.push(abs);
        else notes.push({ config: configPath, kind: "paths_target_outside_tree", detail: `${key} -> ${t}`.slice(0, 160) });
      }
      if (ok.length > 0) paths[key] = ok;
      else refusedAliasKeys.push(key);
    }
  }
  // TypeScript 6 deprecates baseUrl. Its resolution rule (bare specifiers under baseUrl) is expressed as a catch-all path.
  if (baseUrl !== undefined) {
    const fallback = `${baseUrl}/*`;
    paths["*"] = [...(paths["*"] ?? []), fallback];
  }
  return { configPath, dir, paths, baseUrl, refusedAliasKeys, notes };
}

export const DEFAULT_PROJECT: ProjectConfig = { configPath: "", dir: "", paths: {}, baseUrl: undefined, refusedAliasKeys: [], notes: [] };

/** Compiler options built from the allowlisted parts of the config plus our own fixed choices. */
export function compilerOptionsFor(fs: TreeFS, project: ProjectConfig): ts.CompilerOptions {
  return {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
    allowJs: true,
    checkJs: false,
    resolveJsonModule: true,
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    types: [],
    typeRoots: [],
    maxNodeModuleJsDepth: 0,
    noResolve: false,
    paths: project.paths,
    pathsBasePath: fs.root,
    // Never let the compiler look at a file the repository names. Plugins and typeRoots are not read at all.
  };
}

/** Nearest tsconfig (or jsconfig) at or above a directory, among files that exist in the tree. */
export function nearestConfig(fs: TreeFS, fileRel: string): string | undefined {
  let dir = posix.dirname(fileRel) === "." ? "" : posix.dirname(fileRel);
  for (;;) {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const p = dir === "" ? name : `${dir}/${name}`;
      if (fs.has(p)) return p;
    }
    if (dir === "") return undefined;
    dir = posix.dirname(dir) === "." ? "" : posix.dirname(dir);
  }
}

const WORKSPACE_ENTRIES = ["src/index.ts", "src/index.tsx", "index.ts", "index.tsx", "src/index.mts", "src/main.ts"];
const MAX_WORKSPACE_PACKAGES = 500;

/**
 * Packages that live inside the analyzed tree (monorepo workspaces) resolve to their own source, because node_modules
 * is never extracted and a workspace dependency would otherwise be misreported as an external package. Read only from
 * package.json files inside the tree; only the `name` is used, and only entries that exist in the tree are mapped.
 */
export function workspacePackagePaths(fs: TreeFS): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let count = 0;
  for (const rel of fs.list()) {
    if (!rel.endsWith("package.json") || rel.split("/").includes("node_modules")) continue;
    if (rel !== "package.json" && !rel.endsWith("/package.json")) continue;
    const text = fs.readText(rel);
    if (text === undefined) continue;
    let name: unknown;
    try {
      name = (JSON.parse(text) as { name?: unknown }).name;
    } catch {
      continue;
    }
    if (typeof name !== "string" || name.length === 0 || name.length > 214 || name.startsWith(".")) continue;
    const dir = rel === "package.json" ? "" : rel.slice(0, -"/package.json".length);
    const at = (f: string): string => (dir === "" ? f : `${dir}/${f}`);
    const entry = WORKSPACE_ENTRIES.map(at).find((f) => fs.has(f));
    if (entry === undefined || out[name] !== undefined) continue;
    out[name] = [entry];
    out[`${name}/*`] = [at("src/*"), at("*")];
    if (++count >= MAX_WORKSPACE_PACKAGES) break;
  }
  return out;
}
