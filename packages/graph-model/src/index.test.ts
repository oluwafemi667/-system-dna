import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EdgeSchema, NODE_KINDS, NodeSchema, RESOLUTIONS, tierSplit, weakestTier, type Resolution } from "./index.js";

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

describe("NodeSchema evidence invariants", () => {
  const node = { id: "sym:src/a.ts#f", kind: "function", name: "f", qualifiedName: "f", file: "src/a.ts", startLine: 1, endLine: 2, evidence: [evidence] };
  it("accepts a node with evidence", () => {
    expect(NodeSchema.safeParse(node).success).toBe(true);
  });
  it("rejects a node with no evidence", () => {
    expect(NodeSchema.safeParse({ ...node, evidence: [] }).success).toBe(false);
  });
  it("rejects a non-external node without a file, accepts an external one", () => {
    const noFile: Record<string, unknown> = { ...node };
    delete noFile["file"];
    expect(NodeSchema.safeParse(noFile).success).toBe(false);
    expect(NodeSchema.safeParse({ ...noFile, id: "external:react", kind: "external", name: "react", qualifiedName: "react" }).success).toBe(true);
  });
  it("accepts a table node without a file, but a function without a file is still rejected", () => {
    const noFile: Record<string, unknown> = { ...node };
    delete noFile["file"];
    expect(NodeSchema.safeParse({ ...noFile, id: "table:users", kind: "table", name: "users", qualifiedName: "users" }).success).toBe(true);
    expect(NodeSchema.safeParse({ ...noFile, id: "sym:a.ts#f", kind: "function", name: "f", qualifiedName: "f" }).success).toBe(false);
  });
  it("rejects an unknown kind and an inverted range", () => {
    expect(NodeSchema.safeParse({ ...node, kind: "view" }).success).toBe(false);
    expect(NodeSchema.safeParse({ ...node, startLine: 5, endLine: 2 }).success).toBe(false);
  });
  it("lists every kind once", () => {
    expect(new Set(NODE_KINDS).size).toBe(NODE_KINDS.length);
  });
});
