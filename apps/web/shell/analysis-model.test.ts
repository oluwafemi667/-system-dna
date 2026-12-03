import { describe, expect, it } from "vitest";
import type { Edge, GraphNode } from "@system-dna/graph-model";
import { forwardReach, handlersOf, mostImportedFiles, reasonCounts, tierCounts, toSnapshot, type AnalysisPayload } from "./analysis-model";
import { entitiesOf, relationsOf } from "./entities";

const ev = { file: "a.ts", startLine: 1, endLine: 1, snippetHash: "0".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "call" };
const node = (id: string, kind: GraphNode["kind"], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split("#").pop() ?? id, qualifiedName: id, file: "a.ts", evidence: [ev], ...extra });
const edge = (id: string, src: string, dst: string | null, resolution: Edge["resolution"], relation: Edge["relation"] = "calls", reason?: string): Edge => ({ id, src, dst, relation, resolution, ...(reason ? { reason } : {}), evidence: [ev] });

const payload = (over: Partial<AnalysisPayload> = {}): AnalysisPayload => ({
  snapshot: { id: "s", owner: "acme", repo: "app", commit: "c".repeat(40), completedAt: "2026-11-27T00:00:00Z", graphStatus: "partial", partial: [{ reason: "max_files", detail: "limit" }], stats: { nodes: 3 }, analyzerVersion: "an-1", findings: 2 },
  files: [{ path: "a.ts", language: "typescript", sizeBytes: 1, redacted: false, hasSource: true }, { path: "README.md", language: "markdown", sizeBytes: 1, redacted: false, hasSource: false }],
  nodes: [node("file:a.ts", "file", { name: "a.ts", qualifiedName: "a.ts" }), node("sym:a.ts#f", "function"), node("sym:a.ts#C.m", "method", { name: "m", qualifiedName: "C.m" }), node("sym:a.ts#I", "interface"), node("route:/api/x", "route", { attrs: { methods: "GET,POST" } })],
  edges: [edge("e1", "sym:a.ts#f", "sym:a.ts#C.m", "resolved"), edge("e2", "sym:a.ts#f", null, "unresolved", "calls", "callee type is any")],
  ...over,
});

describe("toSnapshot", () => {
  it("maps kinds honestly, keeps completeness, and never invents entities", () => {
    const s = toSnapshot(payload());
    expect(s.graphStatus).toBe("partial");
    expect(s.partial).toEqual([{ reason: "max_files", detail: "limit" }]);
    const byId = new Map(s.entities.map((e) => [e.id, e]));
    expect(byId.get("sym:a.ts#I")?.kind).toBe("type");
    expect(byId.get("sym:a.ts#C.m")).toMatchObject({ kind: "function", name: "C.m" });
    expect(byId.get("route:/api/x")).toMatchObject({ kind: "route", detail: "GET,POST" });
    expect(s.label).toBe("acme/app");
    expect(s.entities).toHaveLength(6); // 5 nodes + README.md, which has no graph node but is a real file
    expect(byId.get("file:README.md")).toMatchObject({ kind: "file", path: "README.md" });
  });

  it("works with the shared relation helpers, including unresolved edges that have no target", () => {
    const s = toSnapshot(payload());
    expect(entitiesOf(s).length).toBe(6);
    const rels = relationsOf(s, "sym:a.ts#f");
    expect(rels.map((r) => [r.edge.id, r.direction, r.other?.id ?? null])).toEqual([["e1", "out", "sym:a.ts#C.m"], ["e2", "out", null]]);
  });
});

describe("inventory", () => {
  const edges = [edge("1", "a", "b", "resolved"), edge("2", "a", null, "unresolved", "calls", "x"), edge("3", "b", null, "unresolved", "calls", "x"), edge("4", "b", null, "unresolved", "imports", "y"), edge("5", "a", "c", "inferred", "calls", "dyn")];
  it("counts tiers and groups reasons, most common first", () => {
    expect(tierCounts(edges)).toEqual({ resolved: 1, inferred: 1, unresolved: 3 });
    expect(reasonCounts(edges, "unresolved")).toEqual([{ reason: "x", count: 2 }, { reason: "y", count: 1 }]);
    expect(reasonCounts(edges, "inferred")).toEqual([{ reason: "dyn", count: 1 }]);
  });
  it("ranks the most imported files", () => {
    const imp = [edge("1", "file:a", "file:z", "resolved", "imports"), edge("2", "file:b", "file:z", "resolved", "imports"), edge("3", "file:b", "file:y", "resolved", "imports"), edge("4", "file:a", "external:zod", "resolved", "imports")];
    expect(mostImportedFiles(imp)).toEqual([{ id: "file:z", importers: 2 }, { id: "file:y", importers: 1 }]);
  });
});

describe("forwardReach", () => {
  const e = [edge("1", "h", "a", "resolved"), edge("2", "a", "b", "inferred"), edge("3", "b", "c", "resolved"), edge("4", "a", null, "unresolved", "calls", "any"), edge("5", "h", "c", "inferred")];
  it("weakens the tier along a path, keeps the strongest path, and counts what it could not follow", () => {
    const r = forwardReach(e, ["h"], 3);
    const by = new Map(r.reached.map((x) => [x.id, x]));
    expect(by.get("a")).toMatchObject({ depth: 1, tier: "resolved" });
    expect(by.get("b")).toMatchObject({ depth: 2, tier: "inferred" });
    expect(by.get("c")?.tier).toBe("inferred");
    expect(r.unresolvedOnPath).toBe(1);
  });
  it("respects the depth limit", () => {
    expect(forwardReach(e, ["h"], 1).reached.map((x) => x.id).sort()).toEqual(["a", "c"]);
  });
  it("finds route handlers from stored handles edges only", () => {
    expect(handlersOf([edge("h1", "sym:g", "route:/x", "resolved", "handles"), edge("c1", "sym:g", "route:/x", "resolved", "calls")], "route:/x").map((x) => x.id)).toEqual(["h1"]);
  });
});
