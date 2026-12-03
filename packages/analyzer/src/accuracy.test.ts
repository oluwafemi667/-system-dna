import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeTree } from "./analyze.js";
import { pooled, score, type GroundTruth, type Score } from "./score.js";

const LAB = fileURLToPath(new URL("../../../accuracy-lab/", import.meta.url));
const FIXTURES = join(LAB, "fixtures");
const TRUTH = join(LAB, "ground-truth");

/** Initial targets. They are fixed here and must never be lowered to make a run pass (handover section 4). */
const MIN_PRECISION = 0.95;
const MIN_RECALL = 0.95;

function walk(dir: string, base: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, base, out);
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out;
}

const names = readdirSync(TRUTH).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
const scores = new Map<string, Score>();

describe("accuracy on hand-written fixtures", () => {
  it("has a fixture directory for every ground truth file and vice versa", () => {
    expect(readdirSync(FIXTURES).sort()).toEqual(names);
  });

  for (const name of names) {
    it(`${name}: matches ground truth`, () => {
      const root = join(FIXTURES, name);
      const gt = JSON.parse(readFileSync(join(TRUTH, `${name}.json`), "utf8")) as GroundTruth;
      const result = analyzeTree({ root, files: walk(root, root) });
      const s = score(result, gt);
      scores.set(name, s);
      expect({ missingNodes: s.missingNodes, missingEdges: s.missingEdges, extraEdges: s.extraEdges, absentViolations: s.absentViolations }).toEqual({ missingNodes: [], missingEdges: [], extraEdges: [], absentViolations: [] });
      expect(result.completeness.complete).toBe(true);
    });
  }

  it("meets the pooled precision and recall targets", () => {
    const p = pooled([...scores.values()]);
    console.log(`pooled precision ${(p.precision * 100).toFixed(1)}%  recall ${(p.recall * 100).toFixed(1)}%  over ${scores.size} fixtures`);
    expect(p.precision).toBeGreaterThanOrEqual(MIN_PRECISION);
    expect(p.recall).toBeGreaterThanOrEqual(MIN_RECALL);
  });
});
