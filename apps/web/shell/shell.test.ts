import { EdgeSchema } from "@system-dna/graph-model";
import { describe, expect, it } from "vitest";
import { buildFileTree, entitiesOf, relationsOf, scoreEntity, searchEntities, type Entity } from "./entities";
import { isWorkspaceId, parsePath, WORKSPACES, workspaceHref } from "./nav";
import { clampSidebarWidth, DEFAULT_PREFS, parsePrefs, rowPx } from "./prefs";
import { createShortcutMachine, type KeyInput } from "./shortcuts";
import { SAMPLE_NOTICE, sampleSnapshot } from "./sample-fixture";

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  typing: false,
  inModal: false,
  ...extra,
});

describe("navigation", () => {
  it("has the six workspaces in the approved order with unique keys", () => {
    expect(WORKSPACES.map((w) => w.id)).toEqual(["overview", "explore", "graph", "data", "api", "impact"]);
    expect(new Set(WORKSPACES.map((w) => w.key)).size).toBe(6);
    expect(isWorkspaceId("graph")).toBe(true);
    expect(isWorkspaceId("billing")).toBe(false);
  });

  it("builds and parses URLs for projects and the sample, round-tripping", () => {
    expect(workspaceHref({ kind: "project", id: "a--b" }, "graph", { focus: "fn:x", depth: "2" })).toBe("/p/a--b/graph?focus=fn%3Ax&depth=2");
    expect(workspaceHref({ kind: "sample" }, "impact")).toBe("/sample/impact");
    for (const scope of [{ kind: "sample" } as const, { kind: "project", id: "o--r.js" } as const]) {
      for (const w of WORKSPACES) {
        expect(parsePath(workspaceHref(scope, w.id))).toEqual({ page: "workspace", scope, workspace: w.id });
      }
    }
  });

  it("parses the other pages and rejects bad paths", () => {
    expect(parsePath("/projects")).toEqual({ page: "projects" });
    expect(parsePath("/settings")).toEqual({ page: "settings" });
    expect(parsePath("/p/x/nope")).toEqual({ page: "other" });
    expect(parsePath("/p/%E0%A4%A/graph")).toEqual({ page: "other" });
    expect(parsePath("/sample/graph/extra")).toEqual({ page: "other" });
    expect(parsePath("/")).toEqual({ page: "other" });
  });
});

describe("preferences", () => {
  it("clamps the sidebar width and handles non-numbers", () => {
    expect(clampSidebarWidth(50)).toBe(200);
    expect(clampSidebarWidth(9000)).toBe(400);
    expect(clampSidebarWidth(251.6)).toBe(252);
    expect(clampSidebarWidth(Number.NaN)).toBe(240);
  });

  it("keeps good fields and defaults bad ones individually", () => {
    expect(parsePrefs({ density: "touch", sidebarOpen: false, inspectorOpen: "yes", sidebarWidth: 5000 })).toEqual({
      density: "touch",
      sidebarOpen: false,
      inspectorOpen: true,
      sidebarWidth: 400,
    });
    expect(parsePrefs({ density: "huge" })).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(null)).toBeNull();
    expect(parsePrefs([])).toBeNull();
  });

  it("maps each density to a row height from the tokens", () => {
    expect([rowPx("dense"), rowPx("default"), rowPx("touch")]).toEqual([28, 32, 40]);
  });
});

describe("keyboard shortcuts", () => {
  it("Ctrl or Cmd+K opens the palette, even while typing", () => {
    const h = createShortcutMachine();
    expect(h(key("k", { ctrlKey: true, typing: true })).action).toEqual({ type: "palette" });
    expect(h(key("K", { metaKey: true })).action).toEqual({ type: "palette" });
  });

  it("g then a workspace key goes there, for every workspace", () => {
    for (const w of WORKSPACES) {
      const h = createShortcutMachine();
      expect(h(key("g"))).toEqual({ action: null, consumed: true });
      expect(h(key(w.key)).action).toEqual({ type: "go", workspace: w.id });
    }
  });

  it("the g sequence expires after one second and is cancelled by another key", () => {
    let t = 0;
    const h = createShortcutMachine(() => t);
    h(key("g"));
    t = 1500;
    expect(h(key("o")).action).toBeNull();
    t = 2000;
    h(key("g"));
    t = 2100;
    expect(h(key("x")).action).toBeNull();
    expect(h(key("o")).action).toBeNull();
  });

  it("a second g after g goes to the graph, and g then ? still opens help", () => {
    const h = createShortcutMachine();
    h(key("g"));
    expect(h(key("g")).action).toEqual({ type: "go", workspace: "graph" });
    h(key("g"));
    expect(h(key("?")).action).toEqual({ type: "help" });
  });

  it("single-key shortcuts", () => {
    const h = createShortcutMachine();
    expect(h(key("[")).action).toEqual({ type: "toggle-sidebar" });
    expect(h(key("]")).action).toEqual({ type: "toggle-inspector" });
    expect(h(key("/")).action).toEqual({ type: "focus-search" });
    expect(h(key("?", { shiftKey: true })).action).toEqual({ type: "help" });
    expect(h(key("q")).action).toBeNull();
  });

  it("plain keys are ignored while typing, in a modal, or with a modifier", () => {
    const h = createShortcutMachine();
    for (const extra of [{ typing: true }, { inModal: true }, { ctrlKey: true }, { altKey: true }]) {
      expect(h(key("[", extra)), JSON.stringify(extra)).toEqual({ action: null, consumed: false });
      expect(h(key("g", extra)).consumed).toBe(false);
    }
  });

  it("typing cancels a pending g sequence", () => {
    const h = createShortcutMachine();
    h(key("g"));
    h(key("a", { typing: true }));
    expect(h(key("o")).action).toBeNull();
  });

  it("Escape clears the selection, but is left to the modal inside one", () => {
    const h = createShortcutMachine();
    expect(h(key("Escape")).action).toEqual({ type: "clear" });
    expect(h(key("Escape", { typing: true })).action).toEqual({ type: "clear" });
    expect(h(key("Escape", { inModal: true })).action).toBeNull();
  });
});

describe("entity search", () => {
  const e = (name: string, path = "src/x.ts"): Entity => ({ id: name, kind: "function", name, path });

  it("ranks exact, then prefix, then substring, then path, then subsequence", () => {
    const list = [e("xcreateInvoicex"), e("createInvoice"), e("createInvoiceDraft"), e("other", "src/createInvoice/index.ts"), e("cInv")];
    expect(searchEntities(list, "createinvoice").map((x) => x.name)).toEqual(["createInvoice", "createInvoiceDraft", "xcreateInvoicex", "other"]);
    expect(scoreEntity(e("calculateTax"), "clt")).toBe(20);
    expect(scoreEntity(e("calculateTax"), "zz")).toBe(0);
  });

  it("is case-insensitive, trims, returns everything for an empty query, and honors the limit", () => {
    const list = [e("b"), e("a"), e("c")];
    expect(searchEntities(list, "  A ").map((x) => x.name)).toEqual(["a"]);
    expect(searchEntities(list, "").map((x) => x.name)).toEqual(["a", "b", "c"]);
    expect(searchEntities(list, "", 2)).toHaveLength(2);
  });

  it("does not apply fuzzy subsequence matching to very short queries", () => {
    expect(scoreEntity(e("calculateTax"), "ct")).toBe(0);
  });
});

describe("file tree", () => {
  it("nests folders, sorts folders first and files alphabetically, and keeps file ids", () => {
    const files: Entity[] = ["src/b.ts", "src/a/z.ts", "package.json", "src/a/y.ts"].map((p) => ({ id: `file:${p}`, kind: "file", name: p.split("/").pop()!, path: p }));
    const tree = buildFileTree(files);
    expect(tree.map((n) => n.label)).toEqual(["src", "package.json"]);
    const src = tree[0]!;
    expect(src.children!.map((n) => n.label)).toEqual(["a", "b.ts"]);
    expect(src.children![0]!.children!.map((n) => [n.label, n.id])).toEqual([["y.ts", "file:src/a/y.ts"], ["z.ts", "file:src/a/z.ts"]]);
  });

  it("ignores non-file entities", () => {
    expect(buildFileTree([{ id: "fn:x", kind: "function", name: "x", path: "src/x.ts" }])).toEqual([]);
  });
});

describe("sample fixture integrity", () => {
  const s = sampleSnapshot;
  if (s.kind !== "sample") throw new Error("fixture must be a sample snapshot");

  it("is labeled as sample data", () => {
    expect(s.kind).toBe("sample");
    expect(SAMPLE_NOTICE).toMatch(/^Sample data/);
    expect(SAMPLE_NOTICE).toMatch(/not the analysis of any repository/);
  });

  it("every edge satisfies the evidence model from graph-model", () => {
    for (const edge of s.edges) expect(EdgeSchema.safeParse(edge).success, edge.id).toBe(true);
  });

  it("covers all three evidence tiers, so the inspector can show each", () => {
    expect(new Set(s.edges.map((x) => x.resolution))).toEqual(new Set(["resolved", "inferred", "unresolved"]));
  });

  it("entity ids are unique, and every edge endpoint exists", () => {
    const ids = new Set(s.entities.map((x) => x.id));
    expect(ids.size).toBe(s.entities.length);
    for (const edge of s.edges) {
      expect(ids.has(edge.src), edge.id).toBe(true);
      if (edge.dst) expect(ids.has(edge.dst), edge.id).toBe(true);
    }
  });

  it("every entity path is a file in the fixture, and evidence lines exist in the source text", () => {
    const files = new Set(s.entities.filter((x) => x.kind === "file").map((x) => x.path));
    for (const ent of s.entities) expect(files.has(ent.path), ent.id).toBe(true);
    for (const edge of s.edges) {
      for (const ev of edge.evidence) {
        const text = s.source[ev.file];
        if (text !== undefined) expect(ev.startLine, `${edge.id} ${ev.file}`).toBeLessThanOrEqual(text.split("\n").length);
      }
    }
  });

  it("relationsOf returns incoming and outgoing edges with the other entity", () => {
    const rels = relationsOf(s, "fn:createInvoice");
    expect(rels.filter((r) => r.direction === "in").map((r) => r.other?.name).sort()).toEqual(["POST /api/invoices", "POST /api/invoices"]);
    expect(rels.filter((r) => r.direction === "out").map((r) => r.edge.relation).sort()).toEqual(["calls", "calls", "writes"]);
    expect(relationsOf({ kind: "none" }, "fn:createInvoice")).toEqual([]);
    expect(entitiesOf({ kind: "none" })).toEqual([]);
  });

  it("an unresolved edge has no destination entity", () => {
    const unresolved = relationsOf(s, "fn:listInvoices").find((r) => r.edge.resolution === "unresolved");
    expect(unresolved?.other).toBeNull();
    expect(unresolved?.edge.reason).toBeTruthy();
  });
});
