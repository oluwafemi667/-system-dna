import { describe, expect, it } from "vitest";
import { sidebarNodes } from "./sidebar";
import type { AnalysisSnapshot, Entity } from "./entities";

const entities: Entity[] = Array.from({ length: 250 }, (_, i) => ({ id: `sym:a.ts#f${i}`, kind: "function", name: `f${i}`, path: "a.ts" }));
const snap = { kind: "analysis", id: "x", label: "o/r", commit: "c", analyzedAt: "", analyzerVersion: "1", graphStatus: "complete", partial: [], stats: {}, findings: 0, entities, edges: [], nodes: [], files: [] } as unknown as AnalysisSnapshot;

describe("sidebar groups", () => {
  it("counts everything that matches, draws a bounded number of rows, and says so", () => {
    const [g] = sidebarNodes(snap, "overview", "");
    expect(g!.label).toBe("Functions (250, first 200 shown, search to narrow)");
    expect(g!.children).toHaveLength(200);
  });
  it("a narrowing search shows the real count without the truncation note", () => {
    const [g] = sidebarNodes(snap, "overview", "f24");
    expect(g!.label).toMatch(/^Functions \(\d+\)$/);
  });
});
