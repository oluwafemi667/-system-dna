"use client";

import { Badge, Button, EmptyState, EntityChip, Icon, StageStrip, StatTable, type NodeKind, type Stage } from "@system-dna/ui";
import Link from "next/link";
import { CodeBlock } from "@system-dna/ui";
import { entitiesOf, relationsOf, type Snapshot } from "./entities";
import { useHydrated, useProjects, useShell } from "./context";
import { WORKSPACES, type Scope, type WorkspaceId } from "./nav";
import { AnalysisBody } from "./analysis-workspaces";
import { useSnapshot } from "./analysis";
import { SAMPLE_NOTICE } from "./sample-fixture";

const PIPELINE: Stage[] = ["Fetch", "Extract", "Analyze", "Resolve", "Index"].map((name) => ({ name, status: "idle", detail: "Not started" }));

function SampleBanner() {
  return (
    <div role="note" className="flex items-start gap-2 border-b border-line-1 bg-bg-1 px-4 py-2 text-meta text-text-2">
      <span className="shrink-0 whitespace-nowrap">
        <Badge tone="warn">Sample data</Badge>
      </span>
      <span>{SAMPLE_NOTICE}</span>
    </div>
  );
}

function Header({ workspace }: { workspace: WorkspaceId }) {
  const w = WORKSPACES.find((x) => x.id === workspace)!;
  return (
    <header className="flex flex-col gap-1">
      <h1 className="flex items-center gap-2 text-page text-text-1">
        <Icon name={w.icon} size={20} />
        {w.label}
      </h1>
      <p className="text-ui text-text-2">{w.summary}</p>
    </header>
  );
}

function Rows({ snapshot, kind, describe }: { snapshot: Snapshot; kind: NodeKind; describe: (id: string) => string }) {
  const { selectedId, select } = useShell();
  const list = entitiesOf(snapshot).filter((e) => e.kind === kind);
  return (
    <ul className="flex flex-col divide-y divide-line-1 rounded-panel border border-line-1 bg-bg-1">
      {list.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            onClick={() => select(e.id)}
            aria-pressed={selectedId === e.id}
            className="flex w-full flex-col items-start gap-1 px-3 py-2 text-left hover:bg-bg-3 aria-pressed:bg-bg-3"
          >
            <EntityChip kind={e.kind as NodeKind} name={e.name} selected={selectedId === e.id} />
            <span className="text-meta text-text-2">{describe(e.id)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SampleBody({ snapshot, workspace }: { snapshot: Snapshot; workspace: WorkspaceId }) {
  const { selectedId } = useShell();
  if (snapshot.kind !== "sample") return null;
  const ents = entitiesOf(snapshot);
  const count = (k: string): number => ents.filter((e) => e.kind === k).length;
  const names = (id: string, rel: string, dir: "in" | "out"): string => {
    const n = relationsOf(snapshot, id)
      .filter((r) => r.edge.relation === rel && r.direction === dir && r.other)
      .map((r) => r.other!.name);
    return n.length ? n.join(", ") : "none";
  };

  switch (workspace) {
    case "overview": {
      const tier = (t: string): number => snapshot.edges.filter((e) => e.resolution === t).length;
      return (
        <StatTable
          caption="Inventory of the sample"
          rows={[
            { label: "Files", value: count("file") },
            { label: "Functions", value: count("function") },
            { label: "Routes", value: count("route") },
            { label: "Tables", value: count("table") },
            { label: "External services", value: count("external") },
            { label: "Relations", value: snapshot.edges.length },
            { label: "Resolved", value: tier("resolved") },
            { label: "Inferred", value: tier("inferred"), detail: "Certain that the relation exists, not what it points at" },
            { label: "Unresolved", value: tier("unresolved"), detail: "Listed with the reason, never hidden" },
          ]}
        />
      );
    }
    case "explore": {
      const sel = ents.find((e) => e.id === selectedId);
      const text = sel ? snapshot.source[sel.path] : undefined;
      return text && sel ? (
        <CodeBlock label={`Source of ${sel.path}`} code={text} {...(sel.line === undefined ? {} : { highlightLine: sel.line })} />
      ) : (
        <EmptyState headingLevel={2} icon="FolderTree" title={sel ? "No source in the sample for this file" : "Select a file"}>
          {sel ? "Only two sample files include text. Try invoice.ts or tax.ts." : "Choose a file or symbol in the sidebar to read its source here."}
        </EmptyState>
      );
    }
    case "data":
      return <Rows snapshot={snapshot} kind="table" describe={(id) => `Read by ${names(id, "reads", "in")}. Written by ${names(id, "writes", "in")}.`} />;
    case "api":
      return <Rows snapshot={snapshot} kind="route" describe={(id) => `Calls ${names(id, "calls", "out")}.`} />;
    case "graph":
      return (
        <EmptyState headingLevel={2} icon="Network" title="The graph view is not built yet">
          Relations and their evidence are already readable per entity in the inspector. Select something in the sidebar.
        </EmptyState>
      );
    case "impact":
      return (
        <EmptyState headingLevel={2} icon="Target" title="Impact analysis is not built yet">
          Nothing is computed here. It arrives in a later milestone and will use the same relations the inspector shows.
        </EmptyState>
      );
  }
}

export function WorkspaceView({ scope, workspace, snapshot }: { scope: Scope; workspace: WorkspaceId; snapshot: Snapshot }) {
  const hydrated = useHydrated();
  const { projects } = useProjects();
  const live = useSnapshot(scope.kind === "analysis" ? scope : null);

  if (scope.kind === "analysis") {
    return (
      <div className="flex max-w-4xl flex-col gap-4 p-4">
        <Header workspace={workspace} />
        {live.kind === "analysis" ? (
          <AnalysisBody snapshot={live} workspace={workspace} />
        ) : live.kind === "unavailable" ? (
          <EmptyState headingLevel={2} icon="CircleAlert" title="This analysis cannot be shown">
            {live.reason}
          </EmptyState>
        ) : (
          <p role="status" className="text-ui text-text-2">Loading the analysis.</p>
        )}
      </div>
    );
  }

  if (scope.kind === "project") {
    if (!hydrated) {
      return <div className="p-4 text-ui text-text-2" role="status">Loading your projects</div>;
    }
    const project = projects.find((p) => p.id === scope.id);
    if (!project) {
      return (
        <div className="flex max-w-xl flex-col gap-4 p-4">
          <EmptyState
            headingLevel={1}
            icon="Folders"
            title="This project is not in your list"
            action={
              <Button asChild variant="primary">
                <Link href="/projects">Go to projects</Link>
              </Button>
            }
          >
            Projects are stored in this browser only. It may have been removed, or it was added in a different browser.
          </EmptyState>
        </div>
      );
    }
    return (
      <div className="flex max-w-4xl flex-col gap-4 p-4">
        <Header workspace={workspace} />
        {workspace === "overview" ? <StageStrip label="Analysis pipeline" stages={PIPELINE} /> : null}
        <EmptyState headingLevel={2} icon="CircleDashed" title={`${project.owner}/${project.name} has not been analyzed`}>
          Nothing has been fetched or read from this repository. Analysis is not available in this build, so this workspace has nothing to show.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <SampleBanner />
      <div className="flex max-w-4xl flex-col gap-4 p-4">
        <Header workspace={workspace} />
        <SampleBody snapshot={snapshot} workspace={workspace} />
      </div>
    </div>
  );
}
