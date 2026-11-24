import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeTree, impactOf } from "./index.js";
import { EdgeSchema, NodeSchema } from "@system-dna/graph-model";

let dir: string;
let outside: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sd-an-"));
  outside = mkdtempSync(join(tmpdir(), "sd-out-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function put(files: Record<string, string>): string[] {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return Object.keys(files);
}

describe("untrusted input", () => {
  it("never follows a symlink out of the tree and says the file was skipped", () => {
    writeFileSync(join(outside, "secret.ts"), "export const leaked = 'TOP-SECRET-VALUE';\n");
    const files = put({ "a.ts": "import { leaked } from './link';\nexport const x = leaked;\n" });
    symlinkSync(join(outside, "secret.ts"), join(dir, "link.ts"));
    const r = analyzeTree({ root: dir, files: [...files, "link.ts"] });
    expect(r.skipped).toEqual([{ path: "link.ts", reason: "not_regular_file" }]);
    expect(JSON.stringify(r)).not.toContain("TOP-SECRET-VALUE");
    expect(r.nodes.some((n) => n.file === "link.ts")).toBe(false);
    expect(r.completeness.complete).toBe(false);
    expect(r.completeness.partial.map((p) => p.reason)).toContain("file_skipped");
  });

  it("does not read files that are not in the manifest list, even if they exist in the directory", () => {
    const files = put({ "a.ts": "import { y } from './hidden';\nexport const x = y;\n", "hidden.ts": "export const y = 1;\n" });
    const r = analyzeTree({ root: dir, files: files.filter((f) => f !== "hidden.ts") });
    expect(r.nodes.some((n) => n.file === "hidden.ts")).toBe(false);
    const imp = r.edges.find((e) => e.relation === "imports");
    expect(imp?.resolution).toBe("unresolved");
    expect(imp?.dst).toBeNull();
  });

  it("ignores tsconfig plugins, typeRoots and an extends that leaves the tree, and reports them", () => {
    writeFileSync(join(outside, "base.json"), '{"compilerOptions":{"paths":{"@x/*":["/etc/*"]}}}');
    const files = put({
      "tsconfig.json": JSON.stringify({ extends: join(outside, "base.json"), compilerOptions: { plugins: [{ name: "evil-plugin" }], typeRoots: ["/etc"], types: ["node"], baseUrl: "../../.." , paths: { "@e/*": ["../../../etc/*"] } } }),
      "a.ts": "import x from '@e/passwd';\nexport const v = x;\n",
    });
    const r = analyzeTree({ root: dir, files });
    const kinds = r.configNotes.map((n) => n.kind);
    expect(kinds).toContain("baseurl_outside_tree");
    expect(kinds).toContain("paths_target_outside_tree");
    expect(kinds.some((k) => k.startsWith("extends_"))).toBe(true);
    expect(r.edges.some((e) => e.relation === "imports" && e.resolution === "unresolved")).toBe(true);
  });

  it("does not execute repository code", () => {
    const marker = join(outside, "executed");
    const files = put({ "a.ts": `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'x');\nexport const v = 1;\n` });
    analyzeTree({ root: dir, files });
    expect(() => writeFileSync(marker, "", { flag: "wx" })).not.toThrow();
  });
});

describe("graph contract", () => {
  const sample = (): string[] =>
    put({
      "a.ts": "import { b } from './b';\nexport function a() { return b(); }\n",
      "b.ts": "export function b() { return 1; }\n",
      "c.ts": "import { a } from './a';\nexport function c() { return a(); }\n",
    });

  it("every node and edge passes the graph-model schemas, with evidence", () => {
    const r = analyzeTree({ root: dir, files: sample() });
    for (const n of r.nodes) expect(NodeSchema.safeParse(n).success).toBe(true);
    for (const e of r.edges) expect(EdgeSchema.safeParse(e).success).toBe(true);
    expect(r.edges.length).toBeGreaterThan(0);
  });

  it("is deterministic", () => {
    const files = sample();
    const a = analyzeTree({ root: dir, files });
    const b = analyzeTree({ root: dir, files: [...files].reverse() });
    const strip = (x: typeof a) => JSON.stringify({ n: x.nodes, e: x.edges });
    expect(strip(a)).toBe(strip(b));
  });

  it("stores evidence hashes and line ranges, never source text", () => {
    const files = put({ "a.ts": "export const NEEDLE_SOURCE_TEXT = 1;\n" });
    const r = analyzeTree({ root: dir, files });
    const text = JSON.stringify(r);
    expect(text).toContain("snippetHash");
    expect(Object.keys(r.nodes[0]?.evidence[0] ?? {}).sort()).toEqual(["analyzer", "analyzerVersion", "endLine", "file", "rule", "snippetHash", "startLine"]);
  });

  it("states partial completeness when a budget is hit instead of pretending to be complete", () => {
    const files = put({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n", "c.ts": "export const c = 1;\n" });
    const r = analyzeTree({ root: dir, files, options: { budgets: { maxFiles: 2 } } });
    expect(r.completeness.complete).toBe(false);
    expect(r.completeness.partial.map((p) => p.reason)).toContain("max_files");
    const n = analyzeTree({ root: dir, files, options: { budgets: { maxNodes: 2 } } });
    expect(n.completeness.partial.map((p) => p.reason)).toContain("max_nodes");
  });

  it("aborts on signal", () => {
    const files = sample();
    const c = new AbortController();
    c.abort();
    expect(() => analyzeTree({ root: dir, files, signal: c.signal })).toThrow(/aborted/);
  });

  it("a syntax-error file is counted, not hidden", () => {
    const files = put({ "a.ts": "export function (((\n" });
    expect(analyzeTree({ root: dir, files }).stats.syntaxErrorFiles).toBe(1);
  });
});

describe("impact query", () => {
  it("walks callers and importers backwards, with depth and tiers", () => {
    const files = put({
      "b.ts": "export function b() { return 1; }\n",
      "a.ts": "import { b } from './b';\nexport function a() { return b(); }\n",
      "c.ts": "import { a } from './a';\nexport function c() { return a(); }\n",
      "lazy.ts": "export async function l() { const m = await import('./b'); return m.b(); }\n",
    });
    const g = analyzeTree({ root: dir, files });
    const r = impactOf(g, "sym:b.ts#b");
    const byId = new Map(r.affected.map((x) => [x.id, x]));
    expect(byId.get("sym:a.ts#a")).toMatchObject({ depth: 1, tier: "resolved" });
    expect(byId.get("sym:c.ts#c")).toMatchObject({ depth: 2, tier: "resolved" });
    expect(byId.get("sym:lazy.ts#l")).toBeDefined();
    expect(impactOf(g, "sym:b.ts#b", { maxDepth: 1 }).affected.map((x) => x.id)).not.toContain("sym:c.ts#c");
    // changing a file affects its importers
    expect(impactOf(g, "file:b.ts").affected.map((x) => x.id)).toContain("file:a.ts");
    expect(impactOf(g, "does-not-exist").changed).toEqual([]);
  });

  it("weakens the tier along a path and reports places the analysis could not follow", () => {
    const g = {
      nodes: ["x", "y", "z", "w"].map((n) => ({ id: n, kind: "function" as const, name: n, qualifiedName: n, file: "f.ts", evidence: [{ file: "f.ts", startLine: 1, endLine: 1, snippetHash: "0".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "t" }] })),
      edges: [
        { id: "e1", src: "y", dst: "x", relation: "calls" as const, resolution: "inferred" as const, reason: "r", evidence: [{ file: "f.ts", startLine: 1, endLine: 1, snippetHash: "0".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "t" }] },
        { id: "e2", src: "z", dst: "y", relation: "calls" as const, resolution: "resolved" as const, evidence: [{ file: "f.ts", startLine: 1, endLine: 1, snippetHash: "0".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "t" }] },
        { id: "e3", src: "w", dst: null, relation: "calls" as const, resolution: "unresolved" as const, reason: "any", evidence: [{ file: "f.ts", startLine: 1, endLine: 1, snippetHash: "0".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "t" }] },
        { id: "e4", src: "x", dst: null, relation: "calls" as const, resolution: "unresolved" as const, reason: "any", evidence: [{ file: "f.ts", startLine: 1, endLine: 1, snippetHash: "0".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "t" }] },
      ],
    };
    const r = impactOf(g, "x");
    expect(r.affected.find((a) => a.id === "y")?.tier).toBe("inferred");
    expect(r.affected.find((a) => a.id === "z")?.tier).toBe("inferred");
    expect(r.unresolvedInScope).toEqual(["e4"]);
  });
});
