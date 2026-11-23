"use client";

import { Badge, Button, EmptyState, Field, Icon, IconButton, Input, SegmentedControl, useToast } from "@system-dna/ui";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useHydrated, usePrefs, useProjects } from "./context";
import { DEFAULT_PREFS, DENSITIES } from "./prefs";
import { addProject, removeProject, type Project } from "./projects";

function PersistNotice({ persisted, corrupt }: { persisted: boolean; corrupt: boolean }) {
  if (persisted && !corrupt) return null;
  return (
    <p role="status" className="flex items-start gap-2 rounded-control border border-warn bg-bg-1 px-3 py-2 text-meta text-text-1">
      <Icon name="TriangleAlert" size={14} />
      {!persisted
        ? "This browser is blocking storage. Changes work for now but will be lost when you close the tab."
        : "Saved data in this browser could not be read and was ignored."}
    </p>
  );
}

export function ProjectsPage() {
  const hydrated = useHydrated();
  const { projects, setProjects, update, persisted, corrupt } = useProjects();
  const { toast } = useToast();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>();

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const r = addProject(projects, value, new Date());
    if (!r.ok) {
      setError(r.reason);
      return;
    }
    setError(undefined);
    setValue("");
    setProjects(r.projects);
    toast({ title: `Added ${r.project.owner}/${r.project.name}`, tone: "ok", description: "Only a reference was saved in this browser. Nothing was fetched." });
  };

  const remove = (p: Project): void => {
    const index = projects.findIndex((x) => x.id === p.id);
    setProjects(removeProject(projects, p.id));
    toast({
      title: `Removed ${p.owner}/${p.name}`,
      action: {
        label: "Undo",
        onAction: () =>
          update((cur) => {
            if (cur.some((x) => x.id === p.id)) return [...cur];
            const next = [...cur];
            next.splice(Math.min(index, next.length), 0, p);
            return next;
          }),
      },
    });
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6 p-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-page text-text-1">Projects</h1>
        <p className="text-ui text-text-2">Repositories you want to analyze. The list lives in this browser only.</p>
      </header>
      <PersistNotice persisted={persisted} corrupt={corrupt} />
      <form onSubmit={submit} className="flex flex-col gap-2" noValidate>
        <Field label="Repository" hint="owner/name or a GitHub URL. Only the name is checked. Nothing is contacted." {...(error ? { error } : {})}>
          {({ id, describedBy, invalid }) => (
            <div className="flex gap-2">
              <Input
                id={id}
                mono
                placeholder="calcom/cal.com"
                value={value}
                invalid={invalid}
                {...(describedBy ? { "aria-describedby": describedBy } : {})}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(undefined);
                }}
                autoComplete="off"
                spellCheck={false}
              />
              <Button type="submit" variant="primary" icon="Plus">
                Add
              </Button>
            </div>
          )}
        </Field>
      </form>
      {!hydrated ? (
        <p role="status" className="text-ui text-text-2">
          Loading your projects
        </p>
      ) : projects.length === 0 ? (
        <EmptyState
          headingLevel={2}
          icon="Folders"
          title="No projects yet"
          action={
            <Button asChild>
              <Link href="/sample/overview">Open the sample data</Link>
            </Button>
          }
        >
          Add a repository above. Until analysis is available you can look around the workbench with the labeled sample data.
        </EmptyState>
      ) : (
        <ul aria-label="Your projects" className="flex flex-col divide-y divide-line-1 rounded-panel border border-line-1 bg-bg-1">
          {projects.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-mono text-ui text-text-1">
                  {p.owner}/{p.name}
                </span>
                <span className="text-meta text-text-2">Added {p.addedAt.slice(0, 10)}</span>
              </div>
              <Badge tone="neutral">Not analyzed</Badge>
              <Button asChild size="sm">
                <Link href={`/p/${encodeURIComponent(p.id)}/overview`}>Open</Link>
              </Button>
              <IconButton icon="Trash2" label={`Remove ${p.owner}/${p.name}`} size="sm" onClick={() => remove(p)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SettingsPage() {
  const [prefs, setPrefs, status] = usePrefs();
  const hydrated = useHydrated();
  return (
    <div className="flex max-w-2xl flex-col gap-6 p-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-page text-text-1">Settings</h1>
        <p className="text-ui text-text-2">Preferences are saved in this browser. There are no accounts yet.</p>
      </header>
      {hydrated ? <PersistNotice persisted={status.persisted} corrupt={status.corrupt} /> : null}
      <section aria-labelledby="density" className="flex flex-col gap-2">
        <h2 id="density" className="text-section text-text-1">
          Density
        </h2>
        <p className="text-ui text-text-2">Sets the row height in lists and trees.</p>
        <div>
          <SegmentedControl label="Density" value={prefs.density} onValueChange={(density) => setPrefs({ density })} options={DENSITIES.map((d) => ({ value: d.value, label: d.label }))} />
        </div>
      </section>
      <section aria-labelledby="layout" className="flex flex-col gap-2">
        <h2 id="layout" className="text-section text-text-1">
          Layout
        </h2>
        <p className="text-ui text-text-2">Sidebar width, and whether the sidebar and inspector are open, are remembered.</p>
        <div>
          <Button onClick={() => setPrefs({ ...DEFAULT_PREFS, density: prefs.density })}>Reset layout</Button>
        </div>
      </section>
    </div>
  );
}
