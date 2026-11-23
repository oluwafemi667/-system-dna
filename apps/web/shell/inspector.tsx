"use client";

import { Button, CodeBlock, EmptyState, EntityChip, Icon, KeyValueList, PathLabel, SourceRef, TierBadge, type NodeKind } from "@system-dna/ui";
import { entitiesOf, relationsOf, type Entity, type Snapshot } from "./entities";
import { useShell } from "./context";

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
  const entity = entitiesOf(snapshot).find((e) => e.id === selectedId);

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
  const text = snapshot.source[entity.path];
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
          <p className="text-meta text-text-2">The sample does not include the text of this file.</p>
        )}
      </section>

      <section aria-label="Actions" className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon="Target" disabled aria-describedby="why-impact">
            Show impact
          </Button>
          <Button size="sm" icon="Info" disabled aria-describedby="why-ask">
            Ask about this
          </Button>
        </div>
        <p id="why-impact" className="text-meta text-text-3">
          Show impact: impact analysis is not built yet.
        </p>
        <p id="why-ask" className="text-meta text-text-3">
          Ask about this: AI explanations are not part of this release.
        </p>
      </section>
    </div>
  );
}
