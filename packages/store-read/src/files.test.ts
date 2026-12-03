import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFileReader, exportAnalyses } from "./files.js";
import type { AnalysisGraph, Reader } from "./index.js";

const ID = "11111111-1111-4111-8111-111111111111";
const summary = { id: ID, owner: "o", repo: "r", commit: "a".repeat(40), completedAt: "2026-01-01T00:00:00Z", graphStatus: "complete" as const, nodes: 0, edges: 0, files: 1 };
const graph = { snapshot: { ...summary, partial: [], stats: {}, analyzerVersion: "1", extractorVersion: "1", findings: 0 }, files: [{ path: "a.ts", language: "ts", sizeBytes: 3, redacted: false, hasSource: true }], nodes: [], edges: [] } as unknown as AnalysisGraph;
const source: Reader = {
  listAnalyses: async () => [summary],
  loadGraph: async () => graph,
  loadSource: async (_i, p) => (p === "a.ts" ? { path: p, content: "x\ny\nz", lineCount: 3 } : null),
  loadLines: async () => null,
  close: async () => {},
};

describe("static demo bundle", () => {
  it("round-trips an export through the file reader with identical answers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sd-bundle-"));
    await exportAnalyses(source, dir);
    const r = createFileReader(dir);
    expect(await r.listAnalyses()).toEqual([summary]);
    expect(await r.loadGraph(ID)).toEqual(graph);
    expect(await r.loadSource(ID, "a.ts")).toEqual({ path: "a.ts", content: "x\ny\nz", lineCount: 3 });
    expect(await r.loadLines(ID, "a.ts", 2, 3)).toEqual({ startLine: 2, lines: ["y", "z"] });
  });

  it("never turns an id or path into a file path: unknown ids, traversal and prototype keys return null", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sd-bundle-"));
    await exportAnalyses(source, dir);
    await writeFile(join(dir, "22222222-2222-4222-8222-222222222222.json"), "{}");
    const r = createFileReader(dir);
    expect(await r.loadGraph("22222222-2222-4222-8222-222222222222")).toBeNull();
    expect(await r.loadGraph("../index")).toBeNull();
    expect(await r.loadSource(ID, "../index.json")).toBeNull();
    expect(await r.loadSource(ID, "__proto__")).toBeNull();
    expect(await r.loadSource(ID, "constructor")).toBeNull();
  });

  it("rejects a bundle in an unknown format instead of guessing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sd-bundle-"));
    await writeFile(join(dir, "index.json"), JSON.stringify({ format: 99, analyses: [] }));
    await expect(createFileReader(dir).listAnalyses()).rejects.toThrow();
  });
});
