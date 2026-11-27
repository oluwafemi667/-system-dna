"use client";

import { Button, CodeBlock, EmptyState, EntityChip, Icon, KeyValueList, PathLabel, SourceRef, TierBadge, type NodeKind } from "@system-dna/ui";
import { entitiesOf, relationsOf, type Entity, type Snapshot } from "./entities";
import { useShell } from "./context";
import { useSource } from "./analysis";
import { AskPanel } from "./ask";
import { workspaceHref } from "./nav";
import { useRouter } from "next/navigation";
import { useState } from "react";

function Chip({ e, selected }: { e: Entity; selected?: boolean }) {
  return e.kind === "file" ? (
    <span className="inline-flex min-w-0 items-center gap-1 text-text-1">
      <Icon name="FileText" size={12} />
      <PathLabel path={e.path} />
    </span>
  ) : (
    <EntityChip kind={e.kind as NodeKind} name={e.name} {...(selected === undefined ? {} : { selected })} />
  );
}

/** The one selection view shared by every workspace: identity, relations with their evidence, source. */
export function InspectorContent({ snapshot }: { snapshot: Snapshot }) {
  const { selectedId, select } = useShell();
  const router = useRouter();
  const [asking, setAsking] = useState<string | null>(null);
  const entity = entitiesOf(snapshot).find((e) => e.id === selectedId);
  const analysisId = snapshot.kind === "analysis" ? snapshot.id : null;
  const hasSource = snapshot.kind === "analysis" ? Boolean(entity && snapshot.files.find((f) => f.path === entity.path)?.hasSource) : false;
  const remote = useSource(analysisId, hasSource && entity ? entity.path : null);

  if (snapshot.kind === "loading" || snapshot.kind === "unavailable") {
    return (
      <div className="p-3" role="status">
        <EmptyState headingLevel={2} icon="CircleDashed" title={snapshot.kind === "loading" ? "Loading" : "Unavailable"}>
          {snapshot.kind === "loading" ? "Reading the stored graph." : snapshot.reason}
        </EmptyState>
      </div>
    );
  }

  if (snapshot.kind === "none") {
    return (
      <div className="p-3">
        <EmptyState headingLevel={2} icon="CircleDashed" title="Nothing to inspect">
          This repository has not been analyzed, so there are no entities to select.
        </EmptyState>
      </div>
    );
  }
  if (!entity) {
    return (
      <div className="p-3">
        <EmptyState headingLevel={2} icon="PanelRight" title="Nothing selected">
          Select a file or symbol in the sidebar to see what it connects to and where the evidence is.
        </EmptyState>
      </div>
    );
  }

  const relations = relationsOf(snapshot, entity.id);
  const text = snapshot.kind === "sample" ? snapshot.source[entity.path] : remote?.status === "ready" ? remote.content : undefined;
  return (
    <div className="flex flex-col gap-4 p-3">
      <section aria-label="Identity" className="flex flex-col gap-2">
        <h2 className="min-w-0 break-words font-mono text-section text-text-1">{entity.name}</h2>
        <KeyValueList
          items={[
            { label: "Kind", value: <Chip e={entity} /> },
            { label: "Location", value: <SourceRef path={entity.path} {...(entity.line === undefined ? {} : { line: entity.line })} />, mono: true },
            { label: "Relations", value: String(relations.length), mono: true },
          ]}
        />
      </section>

      <section aria-label="Relations" className="flex flex-col gap-2">
        <h3 className="text-meta font-medium text-text-2">Relations</h3>
        {relations.length === 0 ? (
          <p className="text-meta text-text-2">No relations were recorded for this entity.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {relations.map((r) => (
              <li key={r.edge.id} className="flex flex-col gap-1 rounded-control border border-line-1 bg-bg-1 p-2">
                <div className="flex flex-wrap items-center gap-2 text-meta text-text-2">
                  <span>{r.direction === "out" ? `${r.edge.relation} to` : `${r.edge.relation} from`}</span>
                  <TierBadge tier={r.edge.resolution} />
                </div>
                {r.other ? (
                  <button type="button" onClick={() => select(r.other!.id)} className="flex min-w-0 items-center rounded-chip text-left hover:bg-bg-3">
                    <Chip e={r.other} />
                  </button>
                ) : (
                  <span className="text-ui text-text-1">No target could be determined</span>
                )}
                {r.edge.reason ? <p className="text-meta text-text-2">{r.edge.reason}</p> : null}
                {r.edge.evidence.map((ev, i) => (
                  <SourceRef key={i} path={ev.file} line={ev.startLine} />
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Source" className="flex flex-col gap-2">
        <h3 className="text-meta font-medium text-text-2">Source</h3>
        {text ? (
          <CodeBlock label={`Source of ${entity.path}`} code={text} {...(entity.line === undefined ? {} : { highlightLine: entity.line })} />
        ) : (
          <p className="text-meta text-text-2">
            {snapshot.kind === "sample"
              ? "The sample does not include the text of this file."
              : !hasSource
                ? entity.kind === "external"
                  ? "External packages are not part of the analyzed source."
                  : "No source text is stored for this entity (file excluded, too large, or redacted)."
                : remote?.status === "loading" || remote === null
                  ? "Loading source."
                  : "The source could not be loaded."}
          </p>
        )}
      </section>

      <section aria-label="Actions" className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            icon="Target"
            disabled={snapshot.kind !== "analysis" || entity.kind === "external"}
            onClick={() => snapshot.kind === "analysis" && router.push(workspaceHref({ kind: "analysis", id: snapshot.id }, "impact"))}
          >
            Show impact
          </Button>
          <Button size="sm" icon="Info" disabled={snapshot.kind !== "analysis"} aria-pressed={asking === entity.id} onClick={() => setAsking(asking === entity.id ? null : entity.id)}>
            Ask about this
          </Button>
        </div>
        {snapshot.kind !== "analysis" ? (
          <p className="text-meta text-text-3">Show impact: impact analysis needs a real analysis. The sample is a hand-written fixture.</p>
        ) : null}
        {snapshot.kind !== "analysis" ? <p className="text-meta text-text-3">Ask about this: the assistant answers only for real analyses.</p> : null}
      </section>
      {snapshot.kind === "analysis" && asking === entity.id ? <AskPanel key={entity.id} analysisId={snapshot.id} entity={entity} /> : null}
    </div>
  );
}
