import type { Edge, GraphNode } from "@system-dna/graph-model";
import type { ConfigNote } from "./config.js";
import type { TreeSkip } from "./treefs.js";

export const ANALYZER_ID = "system-dna-typescript";
export const ANALYZER_VERSION = "0.1.0";

export interface Budgets {
  /** Files larger than this are not read or analyzed. */
  maxFileBytes: number;
  maxFiles: number;
  maxNodes: number;
  maxEdges: number;
  /** Wall clock for the whole run. Checked between files, so one very slow file can overshoot it. */
  totalMs: number;
  /** A file that takes longer than this is reported as slow (measured after the fact). */
  perFileMs: number;
}

export const DEFAULT_BUDGETS: Budgets = {
  maxFileBytes: 2 * 1024 * 1024,
  maxFiles: 50_000,
  maxNodes: 500_000,
  maxEdges: 2_000_000,
  totalMs: 120_000,
  perFileMs: 15_000,
};

export type PartialReason =
  | "max_files"
  | "max_nodes"
  | "max_edges"
  | "time_budget"
  | "slow_file"
  | "file_skipped";

export interface PartialMarker {
  reason: PartialReason;
  detail: string;
}

export interface AnalyzerOptions {
  budgets?: Partial<Budgets>;
}

export interface AnalysisInput {
  /** Directory holding the extracted, already redacted tree. */
  root: string;
  /** Relative paths of the files in the tree (from the validated manifest). Only these are visible. */
  files: readonly string[];
  options?: AnalyzerOptions;
  /** Checked between files. An abort throws an Error named `AbortError`. */
  signal?: AbortSignal | undefined;
}

export interface AnalysisStats {
  filesInTree: number;
  filesAnalyzed: number;
  filesSkipped: number;
  projects: number;
  nodes: number;
  edges: number;
  tiers: { resolved: number; inferred: number; unresolved: number };
  builtinReferencesIgnored: number;
  internalCallsSkipped: number;
  syntaxErrorFiles: number;
  elapsedMs: number;
}

export interface AnalysisResult {
  analyzer: {
    id: string;
    version: string;
    typescriptVersion: string;
    capabilities: { symbols: true; imports: true; calls: "semantic"; types: true };
  };
  nodes: GraphNode[];
  edges: Edge[];
  /** `complete` is true only when nothing was skipped, capped or timed out. It never claims runtime completeness. */
  completeness: { complete: boolean; partial: PartialMarker[] };
  skipped: TreeSkip[];
  configNotes: ConfigNote[];
  stats: AnalysisStats;
}
