/**
 * Restricted CompilerHost. The compiler sees only (a) files listed in the tree and (b) TypeScript's own lib.*.d.ts
 * files. Everything else, including every directory above the tree, does not exist as far as it can tell, so
 * module resolution cannot be steered to read anything outside the tree.
 */
import ts from "typescript";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type { TreeFS } from "./treefs.js";

const LIB_DIR = posix.dirname(ts.getDefaultLibFilePath({}).split("\\").join("/"));
const LIB_NAME = /^lib\.[a-z0-9.]+\.d\.ts$/;

export function isLibFile(fileName: string): boolean {
  const n = fileName.split("\\").join("/");
  return posix.dirname(n) === LIB_DIR && LIB_NAME.test(posix.basename(n));
}

export interface HostCaches {
  sourceFiles: Map<string, ts.SourceFile>;
}

export function newHostCaches(): HostCaches {
  return { sourceFiles: new Map() };
}

export function createRestrictedHost(fs: TreeFS, options: ts.CompilerOptions, caches: HostCaches): ts.CompilerHost {
  const inTreeFile = (abs: string): boolean => {
    const rel = fs.rel(abs);
    return rel !== undefined && fs.has(rel);
  };
  const read = (abs: string): string | undefined => {
    if (isLibFile(abs)) {
      try {
        return readFileSync(abs, "utf8");
      } catch {
        return undefined;
      }
    }
    const rel = fs.rel(abs);
    return rel === undefined ? undefined : fs.readText(rel);
  };
  const languageVersion = options.target ?? ts.ScriptTarget.ES2022;
  return {
    getSourceFile(fileName, version) {
      const key = posix.normalize(fileName);
      const hit = caches.sourceFiles.get(key);
      if (hit) return hit;
      const text = read(key);
      if (text === undefined) return undefined;
      const sf = ts.createSourceFile(key, text, typeof version === "number" ? version : languageVersion, true);
      caches.sourceFiles.set(key, sf);
      return sf;
    },
    getDefaultLibFileName: () => `${LIB_DIR}/lib.d.ts`,
    getDefaultLibLocation: () => LIB_DIR,
    writeFile: () => undefined,
    getCurrentDirectory: () => fs.root,
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => inTreeFile(posix.normalize(f)) || (isLibFile(f) && read(f) !== undefined),
    readFile: (f) => read(posix.normalize(f)),
    directoryExists: (d) => {
      const rel = fs.rel(posix.normalize(d));
      return rel !== undefined && fs.hasDir(rel);
    },
    getDirectories: (d) => {
      const rel = fs.rel(posix.normalize(d));
      return rel === undefined ? [] : fs.childDirs(rel);
    },
    realpath: (p) => p,
    getEnvironmentVariable: () => undefined,
  };
}
