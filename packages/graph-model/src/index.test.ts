import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EdgeSchema, RESOLUTIONS, tierSplit, weakestTier, type Resolution } from "./index.js";

const evidence = {
  file: "src/a.ts",
  startLine: 3,
  endLine: 3,
  snippetHash: "0123456789abcdef",
  analyzer: "typescript",
  analyzerVersion: "0.0.0",
  rule: "call-expression",
};

const base = { id: "e1", src: "n1", dst: "n2", relation: "calls", evidence: [evidence] } as const;

describe("EdgeSchema evidence invariants", () => {
  it("accepts a resolved edge with evidence and no reason", () => {
    expect(EdgeSchema.safeParse({ ...base, resolution: "resolved" }).success).toBe(true);
  });

  it("rejects an edge with no evidence", () => {
    const r = EdgeSchema.safeParse({ ...base, resolution: "resolved", evidence: [] });
    expect(r.success).toBe(false);
  });

  it("rejects inferred and unresolved edges without a reason", () => {
    expect(EdgeSchema.safeParse({ ...base, resolution: "inferred" }).success).toBe(false);
    expect(EdgeSchema.safeParse({ ...base, resolution: "unresolved", dst: null }).success).toBe(false);
  });

  it("accepts inferred and unresolved edges with a reason", () => {
    expect(
      EdgeSchema.safeParse({ ...base, resolution: "inferred", reason: "name_match_only" }).success,
    ).toBe(true);
    expect(
      EdgeSchema.safeParse({
        ...base,
        resolution: "unresolved",
        dst: null,
        reason: "dynamic_call_target",
      }).success,
    ).toBe(true);
  });

  it("rejects a resolved edge with no destination", () => {
    expect(EdgeSchema.safeParse({ ...base, resolution: "resolved", dst: null }).success).toBe(false);
  });

  it("rejects evidence whose end line precedes its start line", () => {
    const bad = { ...evidence, startLine: 9, endLine: 2 };
    expect(EdgeSchema.safeParse({ ...base, resolution: "resolved", evidence: [bad] }).success).toBe(false);
  });
});

describe("weakestTier (property tests)", () => {
  const tier = fc.constantFrom<Resolution>(...RESOLUTIONS);

  it("is never stronger than any member of the path", () => {
    const rank = (t: Resolution) => RESOLUTIONS.length - 1 - RESOLUTIONS.indexOf(t);
    fc.assert(
      fc.property(fc.array(tier, { minLength: 1 }), (tiers) => {
        const w = weakestTier(tiers);
        return tiers.every((t) => rank(w) <= rank(t));
      }),
    );
  });

  it("equals one of the input tiers for a non-empty path", () => {
    fc.assert(
      fc.property(fc.array(tier, { minLength: 1 }), (tiers) => tiers.includes(weakestTier(tiers))),
    );
  });

  it("is order independent", () => {
    fc.assert(
      fc.property(fc.array(tier), (tiers) => weakestTier(tiers) === weakestTier([...tiers].reverse())),
    );
  });

  it("treats an empty path as resolved", () => {
    expect(weakestTier([])).toBe("resolved");
  });
});

describe("tierSplit", () => {
  it("counts every edge exactly once", () => {
    fc.assert(
      fc.property(fc.array(tier(), { maxLength: 200 }), (tiers) => {
        const split = tierSplit(tiers.map((resolution) => ({ resolution })));
        return split.resolved + split.inferred + split.unresolved === tiers.length;
      }),
    );
  });
});

function tier() {
  return fc.constantFrom<Resolution>(...RESOLUTIONS);
}
