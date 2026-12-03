/**
 * File-backed reader for a static demo deployment. The bundle is an export of analyses that the database reader already
 * served (so it only ever contains complete snapshots of projects an operator flagged public_demo, after redaction).
 * Nothing here computes or invents data. User-supplied ids and paths are used only as map keys, never as file paths.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isSnapshotId, type AnalysisGraph, type AnalysisSummary, type Reader, type SourceText } from "./index.js";

const FORMAT = 1;

export async function exportAnalyses(reader: Reader, dir: string): Promise<AnalysisSummary[]> {
  const list = await reader.listAnalyses();
  await mkdir(dir, { recursive: true });
  for (const a of list) {
    const graph = await reader.loadGraph(a.id);
    if (!graph) continue;
    const sources: Record<string, string> = {};
    for (const f of graph.files) {
      if (!f.hasSource) continue;
      const s = await reader.loadSource(a.id, f.path);
      if (s) sources[f.path] = s.content;
    }
    await writeFile(join(dir, `${a.id}.json`), JSON.stringify({ format: FORMAT, graph, sources }));
  }
  await writeFile(join(dir, "index.json"), JSON.stringify({ format: FORMAT, analyses: list }));
  return list;
}

interface Bundle {
  graph: AnalysisGraph;
  sources: Record<string, string>;
}

export function createFileReader(dir: string): Reader {
  let index: AnalysisSummary[] | undefined;
  const bundles = new Map<string, Bundle | null>();

  const listIndex = async (): Promise<AnalysisSummary[]> => {
    if (!index) {
      const j = JSON.parse(await readFile(join(dir, "index.json"), "utf8")) as { format?: number; analyses?: AnalysisSummary[] };
      if (j.format !== FORMAT || !Array.isArray(j.analyses)) throw new Error("unsupported demo bundle");
      index = j.analyses;
    }
    return index;
  };
  const bundle = async (id: string): Promise<Bundle | null> => {
    if (!isSnapshotId(id)) return null;
    // Only ids listed in the index are readable; the id is never joined into a path unless it is in that list.
    if (!(await listIndex()).some((a) => a.id === id)) return null;
    if (!bundles.has(id)) {
      const j = JSON.parse(await readFile(join(dir, `${id}.json`), "utf8")) as { format?: number; graph?: AnalysisGraph; sources?: Record<string, string> };
      bundles.set(id, j.format === FORMAT && j.graph && j.sources ? { graph: j.graph, sources: j.sources } : null);
    }
    return bundles.get(id) ?? null;
  };

  return {
    listAnalyses: listIndex,
    async loadGraph(id) {
      return (await bundle(id))?.graph ?? null;
    },
    async loadSource(id, path): Promise<SourceText | null> {
      const b = await bundle(id);
      if (!b || path.length === 0 || path.length > 1024) return null;
      const content = Object.hasOwn(b.sources, path) ? b.sources[path] : undefined;
      return content === undefined ? null : { path, content, lineCount: content.split("\n").length };
    },
    async loadLines(id, path, from, to) {
      const s = await this.loadSource(id, path);
      if (!s) return null;
      const lines = s.content.split("\n");
      const a = Math.max(1, Math.min(from, lines.length));
      const e = Math.max(a, Math.min(to, lines.length, a + 199));
      return { startLine: a, lines: lines.slice(a - 1, e) };
    },
    async close() {},
  };
}
