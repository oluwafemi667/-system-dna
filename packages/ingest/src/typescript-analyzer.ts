/**
 * Adapter: runs the TypeScript analyzer on a validated, redacted snapshot.
 *
 * The snapshot is copied (by the collector's own `materialize`, which re-validates every file) into a worker-owned
 * scratch directory and the analyzer reads only that copy through its restricted compiler host. Nothing in the
 * repository is executed, installed or built. The scratch directory is removed on every path.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { analyzeTree, ANALYZER_VERSION, type Budgets } from "@system-dna/analyzer";
import { AnalysisError, type Analyzer, type AnalysisOutput, type SnapshotView } from "./ports.js";

export interface TypeScriptAnalyzerOptions {
  /** Parent directory for scratch copies. The sandbox tests use /var/tmp, never /tmp. Default /var/tmp. */
  scratchParent?: string;
  budgets?: Partial<Budgets>;
}

export function typescriptAnalyzer(o: TypeScriptAnalyzerOptions = {}): Analyzer {
  const parent = o.scratchParent ?? "/var/tmp";
  return {
    analyzerVersion: `system-dna-typescript-${ANALYZER_VERSION}`,
    async analyze(snapshot: SnapshotView, signal: AbortSignal): Promise<AnalysisOutput> {
      signal.throwIfAborted();
      const dir = mkdtempSync(join(parent, "sd-analyze-"));
      try {
        snapshot.materialize(dir);
        const files = snapshot.files.filter((f) => !f.quarantined).map((f) => f.path);
        const r = analyzeTree({ root: dir, files, signal, ...(o.budgets === undefined ? {} : { options: { budgets: o.budgets } }) });
        const t = r.stats.tiers;
        const stats: Record<string, number> = {
          filesInTree: r.stats.filesInTree,
          filesAnalyzed: r.stats.filesAnalyzed,
          filesSkipped: r.stats.filesSkipped,
          projects: r.stats.projects,
          nodes: r.stats.nodes,
          edges: r.stats.edges,
          resolved: t.resolved,
          inferred: t.inferred,
          unresolved: t.unresolved,
          syntaxErrorFiles: r.stats.syntaxErrorFiles,
          elapsedMs: r.stats.elapsedMs,
        };
        return {
          analyzerVersion: `system-dna-typescript-${ANALYZER_VERSION}`,
          // The stage checkpoint holds counts only. The full graph goes to the persisting stage.
          graph: { nodes: r.nodes, edges: r.edges, complete: r.completeness.complete, partial: r.completeness.partial.map((p) => ({ reason: p.reason, detail: p.detail.slice(0, 300) })), stats },
          summary: { nodes: r.stats.nodes, edges: r.stats.edges, resolved: t.resolved, inferred: t.inferred, unresolved: t.unresolved, complete: r.completeness.complete ? 1 : 0 },
        };
      } catch (e) {
        if (e instanceof AnalysisError) throw e;
        if (e instanceof Error && (e.name === "AbortError" || signal.aborted)) throw e;
        // An analyzer crash on this input is deterministic, so retrying cannot help. No message is propagated.
        throw new AnalysisError("analyze_failed", false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
