"use client";

import {
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  DropdownMenu,
  EmptyState,
  EntityChip,
  ErrorState,
  Field,
  IconButton,
  InlineProgress,
  Input,
  Kbd,
  KeyValueList,
  NodeGlyph,
  PathLabel,
  Popover,
  SegmentedControl,
  Select,
  Separator,
  Skeleton,
  SkeletonRows,
  Slider,
  SourceRef,
  StageStrip,
  StatTable,
  StatusDot,
  Switch,
  Tabs,
  Tag,
  TierBadge,
  Tooltip,
  TooltipProvider,
  Dialog,
  Breadcrumb,
  CommandPalette,
  Sheet,
  ToastCard,
  Tree,
  type TreeNode,
  type Stage,
} from "@system-dna/ui";
import { useState } from "react";
import { Wordmark } from "../wordmark";
import { Demo, Grid, Group } from "./demo";
import { Foundations } from "./foundations";

const branches = [
  { value: "main", label: "main" },
  { value: "release", label: "release" },
];

function CheckboxDemo({ initial, label, disabled }: { initial: boolean | "indeterminate"; label: string; disabled?: boolean }) {
  const [c, setC] = useState<boolean | "indeterminate">(initial);
  return <Checkbox checked={c} onCheckedChange={setC} label={label} {...(disabled ? { disabled } : {})} />;
}

function SwitchDemo({ initial, label, disabled }: { initial: boolean; label: string; disabled?: boolean }) {
  const [c, setC] = useState(initial);
  return <Switch checked={c} onCheckedChange={setC} label={label} {...(disabled ? { disabled } : {})} />;
}

function SliderDemo({ disabled }: { disabled?: boolean }) {
  const [v, setV] = useState(2);
  return <Slider label="Neighborhood depth" min={1} max={4} value={v} onValueChange={setV} {...(disabled ? { disabled } : {})} />;
}

function SegmentedDemo() {
  const [v, setV] = useState<"both" | "up" | "down">("both");
  return (
    <SegmentedControl
      label="Direction"
      value={v}
      onValueChange={setV}
      options={[
        { value: "up", label: "Upstream" },
        { value: "down", label: "Downstream" },
        { value: "both", label: "Both" },
      ]}
    />
  );
}

function TabsDemo() {
  const [v, setV] = useState("callers");
  return (
    <Tabs
      label="Entity details"
      value={v}
      onValueChange={setV}
      tabs={[
        { value: "callers", label: "Callers", content: <p className="text-ui text-text-2">Sample tab content.</p> },
        { value: "callees", label: "Callees", content: <p className="text-ui text-text-2">Sample tab content.</p> },
        { value: "tables", label: "Tables", content: null, disabled: true },
      ]}
    />
  );
}

function SelectDemo({ invalid, disabled, value }: { invalid?: boolean; disabled?: boolean; value?: string }) {
  const [v, setV] = useState<string | undefined>(value);
  return (
    <Field label="Branch" {...(invalid ? { error: "Branch was not found" } : {})}>
      {({ id, describedBy }) => (
        <Select id={id} describedBy={describedBy} value={v} onValueChange={setV} options={branches} placeholder="Choose a branch" {...(invalid ? { invalid } : {})} {...(disabled ? { disabled } : {})} />
      )}
    </Field>
  );
}

function InputDemo({ state }: { state: "default" | "hover" | "focus" | "disabled" | "error" }) {
  return (
    <Field label="Repository" {...(state === "error" ? { error: "Enter the repository as owner/name" } : {})}>
      {({ id, describedBy, invalid }) => (
        <Input id={id} aria-describedby={describedBy} invalid={invalid} mono placeholder="owner/name" disabled={state === "disabled"} />
      )}
    </Field>
  );
}

const pipeline = (statuses: Stage["status"][], details: (string | undefined)[] = []): Stage[] =>
  ["Fetch", "Parse", "Resolve", "Link schema", "Index"].map((name, i) => {
    const detail = details[i];
    return { name, status: statuses[i] ?? "idle", ...(detail ? { detail } : {}) };
  });

const treeNodes: TreeNode[] = [
  {
    id: "src",
    label: "src",
    kind: "folder",
    meta: "3",
    children: [
      { id: "src/server", label: "server", kind: "folder", children: [{ id: "src/server/invoice.ts", label: "invoice.ts", kind: "file" }] },
      { id: "src/index.ts", label: "index.ts", kind: "file" },
    ],
  },
  { id: "package.json", label: "package.json", kind: "file" },
];

function TreeDemo({ expandedIds, selectedId }: { expandedIds: string[]; selectedId: string | null }) {
  const [expanded, setExpanded] = useState(new Set(expandedIds));
  const [sel, setSel] = useState<string | null>(selectedId);
  return <Tree label="Sample files" nodes={treeNodes} expanded={expanded} onExpandedChange={setExpanded} selectedId={sel} onSelect={(n) => setSel(n.id)} />;
}

const crumbs = [{ label: "Projects", href: "#data" }, { label: "sample/repository", href: "#data", mono: true }, { label: "Graph" }];

const sampleCode = `export async function createInvoice(input: InvoiceInput) {
  const customer = await getCustomer(input.customerId);
  return db.insert(invoices).values({ ...input, customer });
}`;

export function Showcase() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  return (
    <TooltipProvider>
      <header className="sticky top-0 z-30 flex h-10 items-center justify-between border-b border-line-1 bg-bg-0 px-4">
        <Wordmark />
        <nav aria-label="Reference sections" className="hidden items-center gap-4 text-meta text-text-2 md:flex">
          {[
            ["color", "Color"],
            ["typography", "Type"],
            ["icons", "Icons"],
            ["actions", "Actions"],
            ["forms", "Forms"],
            ["data", "Data"],
            ["navigation", "Navigation"],
            ["feedback", "Feedback"],
            ["overlays", "Overlays"],
          ].map(([id, label]) => (
            <a key={id} href={`#${id}`} className="rounded-chip transition-colors duration-hover hover:text-text-1">
              {label}
            </a>
          ))}
        </nav>
      </header>

      <main id="main" className="mx-auto flex max-w-6xl flex-col gap-12 px-4 py-8">
        <div className="flex flex-col gap-2">
          <h1 className="text-page text-text-1">Design system reference</h1>
          <p className="max-w-prose text-body text-text-2">
            Every component in every state it can be in. Colors, type and scale on this page are read from the token source. Text, paths and
            names inside examples are sample inputs for showing states. They are not analysis output and never appear in the product.
          </p>
        </div>

        <Foundations />

        <Group id="actions" title="Actions" note="Hover, focus and pressed appearances are forced on these examples so all states are visible together.">
          <Grid>
            <Demo component="Button" state="default"><Button variant="primary">Analyze</Button></Demo>
            <Demo component="Button" state="hover"><Button variant="primary">Analyze</Button></Demo>
            <Demo component="Button" state="focus"><Button variant="primary">Analyze</Button></Demo>
            <Demo component="Button" state="active"><Button variant="primary">Analyze</Button></Demo>
            <Demo component="Button" state="disabled"><Button variant="primary" disabled>Analyze</Button></Demo>
            <Demo component="Button" state="loading"><Button variant="primary" loading>Analyzing</Button></Demo>
          </Grid>
          <Demo state="variants and sizes" wide>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary">Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="danger">Delete project</Button>
              <Button size="sm" variant="secondary" icon="GitBranch">Small with icon</Button>
              <Button variant="secondary" icon="Search">Medium with icon</Button>
            </div>
          </Demo>
          <Grid>
            <Demo component="IconButton" state="default"><IconButton icon="Search" label="Search" /></Demo>
            <Demo component="IconButton" state="hover"><IconButton icon="Search" label="Search" /></Demo>
            <Demo component="IconButton" state="focus"><IconButton icon="Search" label="Search" /></Demo>
            <Demo component="IconButton" state="active"><IconButton icon="Search" label="Search" /></Demo>
            <Demo component="IconButton" state="disabled"><IconButton icon="Search" label="Search" disabled /></Demo>
            <Demo component="IconButton" state="selected"><IconButton icon="Network" label="Graph view" active /></Demo>
          </Grid>
        </Group>

        <Group id="forms" title="Forms">
          <Grid>
            <Demo component="Input" state="default"><InputDemo state="default" /></Demo>
            <Demo component="Input" state="hover"><InputDemo state="hover" /></Demo>
            <Demo component="Input" state="focus"><InputDemo state="focus" /></Demo>
            <Demo component="Input" state="disabled"><InputDemo state="disabled" /></Demo>
            <Demo component="Input" state="error"><InputDemo state="error" /></Demo>
          </Grid>
          <Grid>
            <Demo component="Select" state="default"><SelectDemo /></Demo>
            <Demo component="Select" state="hover"><SelectDemo value="main" /></Demo>
            <Demo component="Select" state="focus"><SelectDemo value="main" /></Demo>
            <Demo component="Select" state="disabled"><SelectDemo disabled value="main" /></Demo>
            <Demo component="Select" state="error"><SelectDemo invalid /></Demo>
          </Grid>
          <Grid>
            <Demo component="Checkbox" state="default"><CheckboxDemo initial={false} label="Hide external dependencies" /></Demo>
            <Demo component="Checkbox" state="checked"><CheckboxDemo initial label="Hide external dependencies" /></Demo>
            <Demo component="Checkbox" state="indeterminate"><CheckboxDemo initial="indeterminate" label="Some types shown" /></Demo>
            <Demo component="Checkbox" state="focus"><CheckboxDemo initial={false} label="Include tests" /></Demo>
            <Demo component="Checkbox" state="disabled"><CheckboxDemo initial={false} disabled label="Include tests" /></Demo>
          </Grid>
          <Grid>
            <Demo component="Switch" state="default"><SwitchDemo initial={false} label="Show unresolved" /></Demo>
            <Demo component="Switch" state="checked"><SwitchDemo initial label="Show unresolved" /></Demo>
            <Demo component="Switch" state="focus"><SwitchDemo initial={false} label="Show unresolved" /></Demo>
            <Demo component="Switch" state="disabled"><SwitchDemo initial={false} disabled label="Show unresolved" /></Demo>
          </Grid>
          <Grid>
            <Demo component="Slider" state="default"><SliderDemo /></Demo>
            <Demo component="Slider" state="hover"><SliderDemo /></Demo>
            <Demo component="Slider" state="focus"><SliderDemo /></Demo>
            <Demo component="Slider" state="disabled"><SliderDemo disabled /></Demo>
          </Grid>
          <Grid>
            <Demo component="SegmentedControl" state="default"><SegmentedDemo /></Demo>
            <Demo component="SegmentedControl" state="hover"><SegmentedDemo /></Demo>
            <Demo component="SegmentedControl" state="focus"><SegmentedDemo /></Demo>
            <Demo component="SegmentedControl" state="selected"><SegmentedDemo /></Demo>
          </Grid>
        </Group>

        <Group id="data" title="Data display" note="Evidence tiers use line style and a label, so they never depend on color.">
          <Grid>
            <Demo component="TierBadge" state="resolved"><TierBadge tier="resolved" /></Demo>
            <Demo component="TierBadge" state="inferred"><TierBadge tier="inferred" /></Demo>
            <Demo component="TierBadge" state="unresolved"><TierBadge tier="unresolved" /></Demo>
          </Grid>
          <Grid cols={4}>
            {(["idle", "running", "ok", "warn", "failed"] as const).map((s) => (
              <Demo key={s} component="StatusDot" state={s}>
                <span className="flex items-center gap-2 text-ui text-text-1"><StatusDot status={s} />{s}</span>
              </Demo>
            ))}
            {(["module", "function", "service", "route", "table", "external"] as const).map((k) => (
              <Demo key={k} component="NodeGlyph" state={k}>
                <span className="flex items-center gap-2 text-ui text-text-1"><NodeGlyph kind={k} size={16} />{k}</span>
              </Demo>
            ))}
          </Grid>
          <Grid>
            <Demo component="Badge" state="neutral"><Badge>Draft</Badge></Demo>
            <Demo component="Badge" state="ok"><Badge tone="ok">Resolved</Badge></Demo>
            <Demo component="Badge" state="warn"><Badge tone="warn">Inferred</Badge></Demo>
            <Demo component="Badge" state="danger"><Badge tone="danger">Failed</Badge></Demo>
            <Demo component="Badge" state="info"><Badge tone="info">Route</Badge></Demo>
            <Demo component="Badge" state="accent"><Badge tone="accent">Selected</Badge></Demo>
          </Grid>
          <Grid>
            <Demo component="Tag" state="default"><Tag>src/server</Tag></Demo>
            <Demo component="Tag" state="removable"><Tag onRemove={() => undefined} removeLabel="Remove path filter">src/server</Tag></Demo>
            <Demo component="Kbd" state="default"><span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span></Demo>
            <Demo component="Separator" state="horizontal"><Separator /></Demo>
            <Demo component="Separator" state="vertical"><div className="flex h-8 items-center gap-3 text-ui text-text-2">Left<Separator orientation="vertical" />Right</div></Demo>
          </Grid>
          <Grid>
            <Demo component="EntityChip" state="default"><EntityChip kind="function" name="createInvoice" /></Demo>
            <Demo component="EntityChip" state="selected"><EntityChip kind="route" name="POST /api/invoices" selected /></Demo>
            <Demo component="PathLabel" state="default"><PathLabel path="src/server/billing/invoice.ts" /></Demo>
            <Demo component="SourceRef" state="default"><SourceRef path="src/server/billing/invoice.ts" line={42} /></Demo>
            <Demo component="SourceRef" state="link"><SourceRef path="src/server/billing/invoice.ts" line={42} href="#data" /></Demo>
            <Demo component="SourceRef" state="hover"><SourceRef path="src/server/billing/invoice.ts" line={42} href="#data" /></Demo>
            <Demo component="SourceRef" state="focus"><SourceRef path="src/server/billing/invoice.ts" line={42} href="#data" /></Demo>
            <Demo component="KeyValueList" state="default">
              <KeyValueList items={[{ label: "Type", value: "Function" }, { label: "Callers", value: "14", mono: true }, { label: "File", value: <PathLabel path="src/server/billing/invoice.ts" /> }]} />
            </Demo>
            <Demo component="StatTable" state="default">
              <StatTable caption="Example inventory" rows={[{ label: "Files", value: 120, detail: "2 skipped" }, { label: "Edges", value: 940, detail: "812 resolved" }]} />
            </Demo>
          </Grid>
          <Grid cols={2}>
            <Demo component="CodeBlock" state="default"><CodeBlock label="Example source" code={sampleCode} startLine={38} /></Demo>
            <Demo component="CodeBlock" state="highlighted"><CodeBlock label="Example source with a highlighted line" code={sampleCode} startLine={38} highlightLine={40} /></Demo>
            <Demo component="CodeBlock" state="focus"><CodeBlock label="Example source focused" code={sampleCode} startLine={38} /></Demo>
          </Grid>
          <Grid cols={2}>
            <Demo component="StageStrip" state="pending" wide><StageStrip label="Pipeline, not started" stages={pipeline([])} /></Demo>
            <Demo component="StageStrip" state="running" wide><StageStrip label="Pipeline, running" stages={pipeline(["ok", "running"], ["1 archive", "340 of 1,204 files"])} /></Demo>
            <Demo component="StageStrip" state="complete" wide><StageStrip label="Pipeline, complete" stages={pipeline(["ok", "ok", "warn", "ok", "ok"], [undefined, undefined, "3 inferred"])} /></Demo>
            <Demo component="StageStrip" state="failed" wide><StageStrip label="Pipeline, failed" stages={pipeline(["ok", "ok", "failed"], [undefined, undefined, "tsconfig.json: not found"])} /></Demo>
          </Grid>
          <Demo component="Tabs" state="default" wide><TabsDemo /></Demo>
          <Grid cols={4}>
            <Demo component="Tabs" state="hover"><TabsDemo /></Demo>
            <Demo component="Tabs" state="focus"><TabsDemo /></Demo>
            <Demo component="Tabs" state="selected"><TabsDemo /></Demo>
            <Demo component="Tabs" state="disabled"><TabsDemo /></Demo>
          </Grid>
        </Group>

        <Group id="navigation" title="Navigation" note="The tree follows the ARIA tree pattern with one tab stop. Arrow keys move and expand, typing jumps.">
          <Grid>
            <Demo component="Tree" state="default"><TreeDemo expandedIds={[]} selectedId={null} /></Demo>
            <Demo component="Tree" state="hover"><TreeDemo expandedIds={["src"]} selectedId={null} /></Demo>
            <Demo component="Tree" state="focus"><TreeDemo expandedIds={["src"]} selectedId={null} /></Demo>
            <Demo component="Tree" state="selected"><TreeDemo expandedIds={["src"]} selectedId="src/index.ts" /></Demo>
            <Demo component="Tree" state="expanded"><TreeDemo expandedIds={["src", "src/server"]} selectedId={null} /></Demo>
            <Demo component="Tree" state="collapsed"><TreeDemo expandedIds={[]} selectedId={null} /></Demo>
          </Grid>
          <Grid cols={2}>
            <Demo component="Breadcrumb" state="default"><Breadcrumb label="Breadcrumb (default)" items={crumbs} /></Demo>
            <Demo component="Breadcrumb" state="link"><Breadcrumb label="Breadcrumb (link)" items={crumbs} /></Demo>
            <Demo component="Breadcrumb" state="hover"><Breadcrumb label="Breadcrumb (hover)" items={crumbs} /></Demo>
            <Demo component="Breadcrumb" state="focus"><Breadcrumb label="Breadcrumb (focus)" items={crumbs} /></Demo>
          </Grid>
        </Group>

        <Group id="feedback" title="Feedback" note="Empty states state a fact and offer one action. Errors say what failed, where, and what to do.">
          <Grid cols={2}>
            <Demo component="Skeleton" state="default" wide>
              <div className="flex flex-col gap-2"><Skeleton className="h-5 w-40" /><SkeletonRows rows={3} label="Loading rows" /></div>
            </Demo>
            <Demo component="EmptyState" state="default">
              <EmptyState icon="Database" title="No tables found" action={<Button size="sm">Choose migration paths</Button>}>
                No SQL migration files were found in the selected paths.
              </EmptyState>
            </Demo>
            <Demo component="ErrorState" state="default">
              <ErrorState title="Analysis stopped at Resolve" where="tsconfig.json" action={<Button size="sm" icon="ArrowRight">Retry stage</Button>}>
                The TypeScript project file was not found. Add its path to the analysis scope, then retry.
              </ErrorState>
            </Demo>
            <Demo component="InlineProgress" state="determinate"><InlineProgress label="Parsing files" value={62} /></Demo>
            <Demo component="InlineProgress" state="indeterminate"><InlineProgress label="Fetching archive" /></Demo>
          </Grid>
          <Grid cols={2}>
            <Demo component="Toast" state="neutral"><ToastCard item={{ title: "Link copied", description: "Copied the path to the clipboard." }} /></Demo>
            <Demo component="Toast" state="ok"><ToastCard item={{ title: "Project added", tone: "ok" }} /></Demo>
            <Demo component="Toast" state="danger"><ToastCard item={{ title: "Could not save settings", description: "Browser storage is blocked for this site.", tone: "danger" }} /></Demo>
            <Demo component="Toast" state="with-action"><ToastCard item={{ title: "Project removed", action: { label: "Undo", onAction: () => undefined } }} /></Demo>
          </Grid>
        </Group>

        <Group id="overlays" title="Overlays" note="The open Select and Dialog lock the page, so the Playwright flows exercise them. The others are shown open here.">
          <Grid>
            <Demo component="Tooltip" state="open" tall>
              <Tooltip open side="bottom" content="Fit graph to view"><IconButton icon="Target" label="Fit to view" /></Tooltip>
            </Demo>
            <Demo component="Popover" state="open" tall>
              <Popover open label="Graph filters" trigger={<Button variant="secondary">Filters</Button>}>
                <KeyValueList items={[{ label: "Types", value: "All" }, { label: "Confidence", value: "Any" }]} />
              </Popover>
            </Demo>
            <Demo component="DropdownMenu" state="open" tall>
              <DropdownMenu open trigger={<Button variant="secondary">Actions</Button>} items={[{ label: "Copy path", shortcut: "C" }, { label: "Show impact", shortcut: "I" }, { label: "Remove from view", danger: true }]} />
            </Demo>
          </Grid>
          <Demo state="modal: open it to inspect" wide>
            <div className="flex flex-wrap items-center gap-3">
              <Dialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                trigger={<Button variant="danger">Delete project</Button>}
                title="Delete this project?"
                description="This removes the project and its analysis data. This cannot be undone."
              >
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setDialogOpen(false)}>Cancel</Button>
                  <Button variant="danger" onClick={() => setDialogOpen(false)}>Delete</Button>
                </div>
              </Dialog>
              <Button variant="secondary" onClick={() => setSheetOpen(true)}>Open inspector sheet</Button>
              <Button variant="secondary" onClick={() => setPaletteOpen(true)}>Open command palette</Button>
              <span className="text-ui text-text-2">Select: open the Branch field above.</span>
            </div>
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen} side="bottom" title="Inspector" description="Details of the selected item">
              <div className="p-4"><KeyValueList items={[{ label: "Type", value: "Function" }, { label: "Callers", value: "14", mono: true }]} /></div>
            </Sheet>
            <CommandPalette
              open={paletteOpen}
              onOpenChange={setPaletteOpen}
              groups={[{ heading: "Sample actions", items: [{ id: "a", label: "Toggle sidebar", icon: "PanelLeft", shortcut: ["["], onSelect: () => undefined }, { id: "b", label: "Show shortcuts", icon: "Keyboard", shortcut: ["?"], onSelect: () => undefined }] }]}
            />
          </Demo>
        </Group>
      </main>
    </TooltipProvider>
  );
}
