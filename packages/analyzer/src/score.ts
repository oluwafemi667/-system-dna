/**
 * Accuracy scorer (spec 16). Compares an analysis result with HAND-WRITTEN ground truth.
 *
 * Matching is exact on (src, relation, dst, resolution). An edge with the right endpoints but the wrong tier counts as
 * both a miss and a false positive, so a guess cannot be passed off as a resolved edge.
 *
 * Precision is computed only for relations the ground truth marks `complete` (it lists every true edge of that
 * relation). Recall is computed for every relation that has at least one expected edge.
 */
import type { Relation, Resolution } from "@system-dna/graph-model";
import type { AnalysisResult } from "./types.js";

export interface ExpectedEdge {
  src: string;
  relation: Relation;
  dst: string | null;
  resolution: Resolution;
}

export interface AbsentEdge {
  src: string;
  relation: Relation;
  dst: string | null;
  /** When set, only this tier is forbidden. When absent, any edge with these endpoints is forbidden. */
  resolution?: Resolution;
}

export interface GroundTruth {
  complete: Relation[];
  nodes: string[];
  edges: ExpectedEdge[];
  absent?: AbsentEdge[];
}

export interface RelationScore {
  relation: Relation;
  expected: number;
  found: number;
  truePositive: number;
  falsePositive: number;
  falseNegative: number;
  /** Null when the relation is not marked complete (precision is then not measurable). */
  precision: number | null;
  recall: number | null;
}

export interface Score {
  relations: RelationScore[];
  missingNodes: string[];
  missingEdges: ExpectedEdge[];
  extraEdges: { src: string; relation: Relation; dst: string | null; resolution: Resolution }[];
  absentViolations: AbsentEdge[];
}

const key = (e: { src: string; relation: string; dst: string | null; resolution: string }): string => `${e.src}|${e.relation}|${e.dst ?? "<null>"}|${e.resolution}`;

export function score(result: Pick<AnalysisResult, "nodes" | "edges">, gt: GroundTruth): Score {
  const nodeIds = new Set(result.nodes.map((n) => n.id));
  const found = new Map<string, { src: string; relation: Relation; dst: string | null; resolution: Resolution }>();
  for (const e of result.edges) found.set(key(e), { src: e.src, relation: e.relation, dst: e.dst, resolution: e.resolution });
  const expected = new Map<string, ExpectedEdge>();
  for (const e of gt.edges) expected.set(key(e), e);

  const missingEdges = [...expected.entries()].filter(([k]) => !found.has(k)).map(([, e]) => e);
  const complete = new Set<Relation>(gt.complete);
  const extraEdges = [...found.entries()].filter(([k, e]) => !expected.has(k) && complete.has(e.relation)).map(([, e]) => e);

  const relations = new Set<Relation>([...gt.edges.map((e) => e.relation), ...gt.complete]);
  const rows: RelationScore[] = [];
  for (const relation of [...relations].sort()) {
    const exp = [...expected.values()].filter((e) => e.relation === relation);
    const got = [...found.values()].filter((e) => e.relation === relation);
    const tp = exp.filter((e) => found.has(key(e))).length;
    const fn = exp.length - tp;
    const fp = complete.has(relation) ? got.filter((e) => !expected.has(key(e))).length : 0;
    rows.push({
      relation,
      expected: exp.length,
      found: got.length,
      truePositive: tp,
      falsePositive: fp,
      falseNegative: fn,
      precision: complete.has(relation) ? (tp + fp === 0 ? 1 : tp / (tp + fp)) : null,
      recall: exp.length === 0 ? null : tp / exp.length,
    });
  }

  const absentViolations = (gt.absent ?? []).filter((a) =>
    result.edges.some((e) => e.src === a.src && e.relation === a.relation && e.dst === a.dst && (a.resolution === undefined || e.resolution === a.resolution)),
  );

  return {
    relations: rows,
    missingNodes: gt.nodes.filter((n) => !nodeIds.has(n)),
    missingEdges,
    extraEdges,
    absentViolations,
  };
}

/** Pooled precision and recall over all scored relations (micro average). */
export function pooled(scores: readonly Score[]): { precision: number; recall: number } {
  let tpP = 0, fpP = 0, tpR = 0, fnR = 0;
  for (const s of scores) {
    for (const r of s.relations) {
      if (r.precision !== null) { tpP += r.truePositive; fpP += r.falsePositive; }
      if (r.recall !== null) { tpR += r.truePositive; fnR += r.falseNegative; }
    }
  }
  return { precision: tpP + fpP === 0 ? 1 : tpP / (tpP + fpP), recall: tpR + fnR === 0 ? 1 : tpR / (tpR + fnR) };
}
