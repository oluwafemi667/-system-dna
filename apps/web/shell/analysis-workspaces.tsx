"use client";

import { Badge, CodeBlock, EmptyState, EntityChip, Icon, SourceRef, StatTable, TierBadge, type NodeKind } from "@system-dna/ui";
import { impactOf } from "@system-dna/graph-model";
import { useMemo, useState } from "react";
import { useSource } from "./analysis";
import { forwardReach, handlersOf, mostImportedFiles, reasonCounts, tierCounts } from "./analysis-model";
import { useShell } from "./context";
import { relationsOf, type AnalysisSnapshot, type Entity } from "./entities";
import type { WorkspaceId } from "./nav";

const WINDOW = 400;

function Chip({ e }: { e: Entity }) {
  const { select } = useShell();
  return (
    <button type="button" onClick={() => select(e.id)} className="flex min-w-0 items-center rounded-chip text-left hover:bg-bg-3">
      {e.kind === "file" ? (
        <span className="inline-flex min-w-0 items-center gap-1 text-text-1">
          <Icon name="FileText" size={12} />
          <span className="truncate font-mono text-meta">{e.path}</span>
        </span>
      ) : (
        <EntityChip kind={e.kind as NodeKind} name={e.name} />
      )}
    </button>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h2 className="text-section text-text-1">{title}</h2>
      {children}
    </section>
  );
}

const when = (iso: string): string => iso.slice(0, 16).replace("T", " ") + " UTC";

function Overview({ s }: { s: AnalysisSnapshot }) {
  const tiers = tierCounts(s.edges);
  const kinds = new Map<string, number>();
  for (const e of s.entities) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
  const unresolved = reasonCounts(s.edges, "unresolved");
  const inferred = reasonCounts(s.edges, "inferred");
  const hubs = mostImportedFiles(s.edges, 8);
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  return (
    <div className="flex flex-col gap-6">
      <Section title="This analysis">
        <StatTable
          caption="Provenance"
          rows={[
            { label: "Repository", value: s.label },
            { label: "Commit", value: s.commit.slice(0, 12) },
            { label: "Analyzed", value: when(s.analyzedAt) },
            { label: "Analyzer", value: s.analyzerVersion },
            { label: "Completeness", value: s.graphStatus === "complete" ? "Complete" : "Partial", detail: s.graphStatus === "partial" ? "See limits below" : "Every file in scope was read" },
            { label: "Security findings", value: s.findings },
          ]}
        />
      </Section>
      <Section title="What was found">
        <StatTable
          caption="Inventory"
          rows={[
            ...["file", "function", "service", "type", "variable", "route", "table", "external"].map((k) => ({ label: k === "service" ? "Classes" : k === "function" ? "Functions and methods" : `${k[0]!.toUpperCase()}${k.slice(1)}s`, value: kinds.get(k) ?? 0 })),
            { label: "Relations", value: s.edges.length },
            { label: "Resolved", value: tiers.resolved, detail: "Confirmed by the TypeScript checker" },
            { label: "Inferred", value: tiers.inferred, detail: "The relation exists; the target is a best determination" },
            { label: "Unresolved", value: tiers.unresolved, detail: "Listed with the reason, never hidden" },
          ]}
        />
      </Section>
      {unresolved.length > 0 ? (
        <Section title="Why relations are unresolved">
          <StatTable caption="Unresolved reasons" rows={unresolved.slice(0, 8).map((r) => ({ label: r.reason, value: r.count }))} />
          <p className="text-meta text-text-2">
            Package sources such as node_modules are never extracted, so calls into dependencies often have no known type. They are reported here instead of guessed.
          </p>
        </Section>
      ) : null}
      {inferred.length > 0 ? (
        <Section title="Why relations are inferred">
          <StatTable caption="Inferred reasons" rows={inferred.slice(0, 8).map((r) => ({ label: r.reason, value: r.count }))} />
        </Section>
      ) : null}
      {s.partial.length > 0 ? (
        <Section title="Limits of this analysis">
          <ul className="flex flex-col gap-1">
            {s.partial.map((p, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 text-meta text-text-2">
                <Badge tone="warn">{p.reason}</Badge>
                <span>{p.detail}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {hubs.length > 0 ? (
        <Section title="Most imported files">
          <ul className="flex flex-col divide-y divide-line-1 rounded-panel border border-line-1 bg-bg-1">
            {hubs.map((h) => {
              const e = byId.get(h.id);
              return e ? (
                <li key={h.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <Chip e={e} />
                  <span className="shrink-0 font-mono text-meta text-text-2">{h.importers} importers</span>
                </li>
              ) : null;
            })}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

function Explore({ s }: { s: AnalysisSnapshot }) {
  const { selectedId } = useShell();
  const sel = s.entities.find((e) => e.id === selectedId);
  const file = sel ? s.files.find((f) => f.path === sel.path) : undefined;
  const src = useSource(s.id, file?.hasSource ? file.path : null);
  if (!sel) {
    return (
      <EmptyState headingLevel={2} icon="FolderTree" title="Select a file or symbol">
        Choose something in the sidebar to read its source here, with the declaration highlighted.
      </EmptyState>
    );
  }
  if (!file?.hasSource) {
    return (
      <EmptyState headingLevel={2} icon="FileText" title="No source text for this entity">
        {sel.kind === "external" ? "External packages are not part of the analyzed source." : "The file was excluded, too large to store, or redacted. Its relations are still available in the inspector."}
      </EmptyState>
    );
  }
  if (!src || src.status === "loading") return <p role="status" className="text-ui text-text-2">Loading source.</p>;
  if (src.status !== "ready") return <p role="alert" className="text-ui text-text-2">The source could not be loaded.</p>;
  const lines = src.content.split("\n");
  const focus = sel.line ?? 1;
  const windowed = lines.length > WINDOW * 2;
  const start = windowed ? Math.max(1, Math.min(focus - WINDOW / 2, lines.length - WINDOW + 1)) : 1;
  const code = windowed ? lines.slice(start - 1, start - 1 + WINDOW).join("\n") : src.content;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-meta text-text-2">
        <span className="font-mono text-text-1">{file.path}</span>
        {file.redacted ? <Badge tone="warn">Contains redacted values</Badge> : null}
        {windowed ? <span>Showing lines {start} to {start + WINDOW - 1} of {lines.length}</span> : null}
      </div>
      <CodeBlock label={`Source of ${file.path}`} code={code} startLine={start} {...(sel.line === undefined ? {} : { highlightLine: sel.line })} />
    </div>
  );
}

function Neighborhood({ s }: { s: AnalysisSnapshot }) {
  const { selectedId } = useShell();
  const sel = s.entities.find((e) => e.id === selectedId);
  const rel = useMemo(() => (sel ? relationsOf(s, sel.id) : []), [s, sel]);
  if (!sel) {
    return (
      <EmptyState headingLevel={2} icon="Network" title="Select an entity">
        Its direct relations appear here, incoming on the left and outgoing on the right, each with its evidence tier.
      </EmptyState>
    );
  }
  const col = (dir: "in" | "out") => rel.filter((r) => r.direction === dir);
  const List = ({ items, title }: { items: ReturnType<typeof col>; title: string }) => (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <h2 className="text-meta font-medium text-text-2">{title} ({items.length})</h2>
      {items.length === 0 ? <p className="text-meta text-text-3">None recorded.</p> : null}
      <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        {items.slice(0, 200).map((r) => (
          <li key={r.edge.id} className="flex flex-col gap-1 rounded-control border border-line-1 bg-bg-1 p-2" style={{ borderStyle: r.edge.resolution === "unresolved" ? "dashed" : r.edge.resolution === "inferred" ? "dotted" : "solid" }}>
            <div className="flex flex-wrap items-center gap-2 text-meta text-text-2">
              <span>{r.edge.relation}</span>
              <TierBadge tier={r.edge.resolution} />
            </div>
            {r.other ? <Chip e={r.other} /> : <span className="text-meta text-text-2">{r.edge.reason ?? "No target could be determined"}</span>}
          </li>
        ))}
      </ul>
      {items.length > 200 ? <p className="text-meta text-text-3">Showing 200 of {items.length}.</p> : null}
    </div>
  );
  return (
    <div className="flex flex-col gap-3 md:flex-row">
      <List items={col("in")} title="Used by" />
      <div className="flex shrink-0 items-start justify-center md:w-56">
        <div className="rounded-panel border border-line-2 bg-bg-2 p-3">
          <Chip e={sel} />
        </div>
      </div>
      <List items={col("out")} title="Uses" />
    </div>
  );
}

function Api({ s }: { s: AnalysisSnapshot }) {
  const { selectedId, select } = useShell();
  const routes = s.entities.filter((e) => e.kind === "route");
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  if (routes.length === 0) {
    return (
      <EmptyState headingLevel={2} icon="Route" title="No routes detected">
        The analyzer detects Next.js app and pages router entries. None were found in this repository, and nothing is guessed for other frameworks.
      </EmptyState>
    );
  }
  return (
    <ul className="flex flex-col divide-y divide-line-1 rounded-panel border border-line-1 bg-bg-1">
      {routes.map((r) => {
        const handlers = handlersOf(s.edges, r.id);
        const roots = handlers.map((h) => h.src);
        const { reached, unresolvedOnPath } = forwardReach(s.edges, roots, 3);
        return (
          <li key={r.id} className="flex flex-col gap-1 px-3 py-2">
            <button type="button" onClick={() => select(r.id)} aria-pressed={selectedId === r.id} className="flex flex-wrap items-center gap-2 text-left">
              <EntityChip kind="route" name={r.name} selected={selectedId === r.id} />
              {r.detail ? <span className="font-mono text-meta text-text-2">{r.detail}</span> : null}
            </button>
            {handlers.map((h) => {
              const e = byId.get(h.src);
              return e ? (
                <div key={h.id} className="flex flex-wrap items-center gap-2 text-meta text-text-2">
                  <span>handled by</span>
                  <Chip e={e} />
                  <TierBadge tier={h.resolution} />
                  {h.evidence[0] ? <SourceRef path={h.evidence[0].file} line={h.evidence[0].startLine} /> : null}
                </div>
              ) : null;
            })}
            <span className="text-meta text-text-2">
              Reaches {reached.length} functions within 3 calls{unresolvedOnPath > 0 ? `; ${unresolvedOnPath} calls on the way could not be followed` : ""}.
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Data({ s }: { s: AnalysisSnapshot }) {
  const { selectedId, select } = useShell();
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  const tables = s.entities.filter((e) => e.kind === "table");
  if (tables.length === 0) {
    return (
      <EmptyState headingLevel={2} icon="Database" title="No data access detected">
        The analyzer looks for query-builder calls such as <code className="font-mono">client.from("table").select()</code> with a literal table name. None were found in this repository. Nothing is inferred from names or guessed from imports.
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta text-text-2">
        Tables are inferred from query-builder calls with a literal table name. The package types are not available, so each relation is marked inferred, never resolved. Dynamic table names are not guessed.
      </p>
      <ul className="flex flex-col divide-y divide-line-1 rounded-panel border border-line-1 bg-bg-1">
        {tables.map((t) => {
          const uses = s.edges.filter((e) => e.dst === t.id && (e.relation === "reads" || e.relation === "writes"));
          return (
            <li key={t.id} className="flex flex-col gap-1 px-3 py-2">
              <button type="button" onClick={() => select(t.id)} aria-pressed={selectedId === t.id} className="flex items-center gap-2 text-left">
                <EntityChip kind="table" name={t.name} selected={selectedId === t.id} />
                <span className="text-meta text-text-2">{uses.length} {uses.length === 1 ? "access" : "accesses"}</span>
              </button>
              {uses.slice(0, 20).map((u) => {
                const who = byId.get(u.src);
                return who ? (
                  <div key={u.id} className="flex flex-wrap items-center gap-2 text-meta text-text-2">
                    <span className="w-20 shrink-0">{u.relation === "reads" ? "read by" : "written by"}</span>
                    <Chip e={who} />
                    <TierBadge tier={u.resolution} />
                    {u.evidence[0] ? <SourceRef path={u.evidence[0].file} line={u.evidence[0].startLine} /> : null}
                  </div>
                ) : null;
              })}
              {uses.length > 20 ? <p className="text-meta text-text-3">Showing 20 of {uses.length}.</p> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Impact({ s }: { s: AnalysisSnapshot }) {
  const { selectedId } = useShell();
  const [depth, setDepth] = useState(3);
  const sel = s.entities.find((e) => e.id === selectedId);
  const byId = useMemo(() => new Map(s.entities.map((e) => [e.id, e])), [s]);
  const result = useMemo(() => (sel && s.nodes.some((n) => n.id === sel.id) ? impactOf({ nodes: s.nodes, edges: s.edges }, sel.id, { maxDepth: depth }) : null), [s, sel, depth]);
  if (!sel) {
    return (
      <EmptyState headingLevel={2} icon="Target" title="Select what you would change">
        Pick a file or symbol in the sidebar. Impact lists what depends on it, following stored relations only.
      </EmptyState>
    );
  }
  if (!result) {
    return (
      <EmptyState headingLevel={2} icon="Target" title="Not part of the graph">
        This entity has no node in the evidence graph, so no impact can be computed for it.
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Chip e={sel} />
        <label className="flex items-center gap-2 text-meta text-text-2" htmlFor="impact-depth">
          Depth
          <select id="impact-depth" value={depth} onChange={(e) => setDepth(Number(e.target.value))} className="h-7 rounded-control border border-line-2 bg-bg-1 px-2 text-ui text-text-1">
            {[1, 2, 3, 5, 8].map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </label>
      </div>
      <p role="status" className="text-ui text-text-1">
        {result.affected.length} affected{result.truncated ? " (list truncated)" : ""}; {result.unresolvedInScope.length} unresolved relations in scope that the analysis could not follow.
      </p>
      {result.affected.length === 0 ? (
        <p className="text-meta text-text-2">Nothing in the graph depends on this within {depth} steps.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line-1 rounded-panel border border-line-1 bg-bg-1">
          {result.affected.slice(0, 300).map((a) => {
            const e = byId.get(a.id);
            return e ? (
              <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <Chip e={e} />
                <span className="flex shrink-0 items-center gap-2 text-meta text-text-2">
                  <span className="font-mono">{a.depth} away</span>
                  <TierBadge tier={a.tier} />
                </span>
              </li>
            ) : null;
          })}
        </ul>
      )}
      {result.unresolvedInScope.length > 0 ? (
        <p className="text-meta text-text-2">Treat this list as a lower bound: unresolved relations may hide further dependents.</p>
      ) : null}
    </div>
  );
}

export function AnalysisBody({ snapshot, workspace }: { snapshot: AnalysisSnapshot; workspace: WorkspaceId }) {
  switch (workspace) {
    case "overview":
      return <Overview s={snapshot} />;
    case "explore":
      return <Explore s={snapshot} />;
    case "graph":
      return <Neighborhood s={snapshot} />;
    case "data":
      return <Data s={snapshot} />;
    case "api":
      return <Api s={snapshot} />;
    case "impact":
      return <Impact s={snapshot} />;
  }
}
