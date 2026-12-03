"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "./icon";
import { cn } from "./utils";

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "accent";

const toneText: Record<Tone, string> = {
  neutral: "text-text-2",
  ok: "text-ok",
  warn: "text-warn",
  danger: "text-danger",
  info: "text-info",
  accent: "text-accent",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded-chip border border-line-2 bg-bg-2 px-2 text-caption font-medium uppercase tracking-[0.04em]", toneText[tone])}>
      {children}
    </span>
  );
}

export function Tag({ children, onRemove, removeLabel }: { children: ReactNode; onRemove?: () => void; removeLabel?: string }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-chip bg-bg-3 px-2 font-mono text-caption text-text-2">
      {children}
      {onRemove ? (
        <button type="button" aria-label={removeLabel ?? "Remove"} onClick={onRemove} className="text-text-3 transition-colors duration-hover hover:text-text-1">
          <Icon name="X" size={12} />
        </button>
      ) : null}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-chip border border-line-2 bg-bg-2 px-1 font-mono text-caption text-text-2">
      {children}
    </kbd>
  );
}

export function Separator({ orientation = "horizontal" }: { orientation?: "horizontal" | "vertical" }) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cn("shrink-0 bg-line-1", orientation === "horizontal" ? "h-px w-full" : "h-full w-px")}
    />
  );
}

export type Status = "idle" | "running" | "ok" | "warn" | "failed";
const statusLabel: Record<Status, string> = { idle: "Not started", running: "Running", ok: "Done", warn: "Done with warnings", failed: "Failed" };

/** A status is never color alone: each state has its own shape and an accessible label. */
export function StatusDot({ status, label }: { status: Status; label?: string }) {
  const text = label ?? statusLabel[status];
  return (
    <span role="img" aria-label={text} className="inline-flex size-3 items-center justify-center">
      {status === "idle" ? (
        <svg viewBox="0 0 12 12" className="size-3 text-text-3" aria-hidden><circle cx="6" cy="6" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      ) : status === "running" ? (
        <svg viewBox="0 0 12 12" className="size-3 animate-spin text-accent motion-reduce:animate-none" aria-hidden><path d="M6 1.5a4.5 4.5 0 1 1-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      ) : status === "ok" ? (
        <svg viewBox="0 0 12 12" className="size-3 text-ok" aria-hidden><circle cx="6" cy="6" r="4" fill="currentColor" /></svg>
      ) : status === "warn" ? (
        <svg viewBox="0 0 12 12" className="size-3 text-warn" aria-hidden><path d="M6 1.5 11 10.5H1Z" fill="currentColor" /></svg>
      ) : (
        <svg viewBox="0 0 12 12" className="size-3 text-danger" aria-hidden><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" /></svg>
      )}
    </span>
  );
}

export type Tier = "resolved" | "inferred" | "unresolved";
const tierCopy: Record<Tier, { label: string; hint: string; dash: string | undefined }> = {
  resolved: { label: "Resolved", hint: "Statically resolved to a definition", dash: undefined },
  inferred: { label: "Inferred", hint: "Inferred, with a stated reason", dash: "4 3" },
  unresolved: { label: "Unresolved", hint: "Could not be resolved, with a stated reason", dash: "1 3" },
};

/** The evidence tier of an edge or path. Solid, dashed and dotted line styles match the graph's edge language. */
export function TierBadge({ tier, compact }: { tier: Tier; compact?: boolean }) {
  const t = tierCopy[tier];
  return (
    <span className="inline-flex items-center gap-2 text-meta text-text-1" title={t.hint}>
      <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden className="text-text-2">
        <line x1="1" y1="4" x2="17" y2="4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" {...(t.dash ? { strokeDasharray: t.dash } : {})} />
      </svg>
      <span className={compact ? "sr-only" : undefined}>{t.label}</span>
    </span>
  );
}

export type NodeKind = "module" | "function" | "service" | "route" | "table" | "external" | "type" | "variable";
const kindLabel: Record<NodeKind, string> = { module: "Module", function: "Function", service: "Class or service", route: "API route", table: "Table", external: "External dependency", type: "Type, interface or enum", variable: "Variable" };

// Static class names, so Tailwind can see them at build time.
const nodeClass: Record<NodeKind, string> = {
  module: "text-node-module",
  function: "text-node-function",
  service: "text-node-service",
  route: "text-node-route",
  table: "text-node-table",
  external: "text-node-external",
  type: "text-node-module",
  variable: "text-node-module",
};

/** Graph node glyphs: shape and color together, never color alone (design strategy section 2). */
export function NodeGlyph({ kind, size = 12 }: { kind: NodeKind; size?: 12 | 14 | 16 }) {
  const c = nodeClass[kind];
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" role="img" aria-label={kindLabel[kind]} className={c}>
      {kind === "module" ? (
        <rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="currentColor" />
      ) : kind === "type" ? (
        <rect x="1.75" y="1.75" width="8.5" height="8.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      ) : kind === "variable" ? (
        <rect x="3" y="3" width="6" height="6" fill="currentColor" />
      ) : kind === "function" ? (
        <circle cx="6" cy="6" r="4.5" fill="currentColor" />
      ) : kind === "service" ? (
        <path d="M6 1 10.4 3.5v5L6 11 1.6 8.5v-5Z" fill="currentColor" />
      ) : kind === "route" ? (
        <path d="M6 1 11 6 6 11 1 6Z" fill="currentColor" />
      ) : kind === "table" ? (
        <>
          <rect x="1.25" y="2" width="9.5" height="8" fill="none" stroke="currentColor" strokeWidth="1.25" />
          <rect x="1.25" y="2" width="9.5" height="3" fill="currentColor" />
        </>
      ) : (
        <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      )}
    </svg>
  );
}

export function PathLabel({ path, className }: { path: string; className?: string }) {
  const i = path.lastIndexOf("/");
  const dir = i >= 0 ? path.slice(0, i + 1) : "";
  const file = i >= 0 ? path.slice(i + 1) : path;
  return (
    <span className={cn("inline-flex min-w-0 font-mono text-meta", className)} title={path}>
      {dir ? <span className="truncate text-text-3">{dir}</span> : null}
      <span className="shrink-0 text-text-1">{file}</span>
    </span>
  );
}

export function SourceRef({ path, line, href }: { path: string; line?: number; href?: string }) {
  const inner = (
    <>
      <PathLabel path={path} />
      {line === undefined ? null : <span className="font-mono text-meta text-text-3 tabular-nums">:{line}</span>}
    </>
  );
  const cls = "inline-flex min-w-0 max-w-full items-center rounded-chip text-text-1 transition-colors duration-hover";
  return href ? (
    <a href={href} className={cn(cls, "hover:bg-bg-3")}>
      {inner}
    </a>
  ) : (
    <span className={cls}>{inner}</span>
  );
}

/** Type glyph plus mono name, used wherever an analyzed entity is mentioned. */
export function EntityChip({ kind, name, selected }: { kind: NodeKind; name: string; selected?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 max-w-full items-center gap-2 rounded-chip border px-2 font-mono text-meta text-text-1",
        selected ? "border-accent bg-accent-dim" : "border-line-2 bg-bg-2",
      )}
    >
      <NodeGlyph kind={kind} size={12} />
      <span className="truncate">{name}</span>
    </span>
  );
}

export function KeyValueList({ items }: { items: ReadonlyArray<{ label: string; value: ReactNode; mono?: boolean }> }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-ui">
      {items.map((it) => (
        <div key={it.label} className="contents">
          <dt className="text-text-2">{it.label}</dt>
          <dd className={cn("min-w-0 text-text-1", it.mono && "font-mono text-meta tabular-nums")}>{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Read-only code with line numbers and an optional highlighted line. Syntax coloring arrives with the Explorer (CodeMirror). */
export function CodeBlock({ code, startLine = 1, highlightLine, label }: { code: string; startLine?: number; highlightLine?: number; label: string }) {
  const lines = code.split("\n");
  return (
    <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-panel border border-line-1 bg-bg-1 py-2 font-mono text-meta text-text-1">
      <code className="block min-w-max">
        {lines.map((text, i) => {
          const n = startLine + i;
          const hl = n === highlightLine;
          return (
            <span key={n} className={cn("flex", hl && "bg-accent-dim")}>
              <span aria-hidden className={cn("w-10 shrink-0 pr-3 text-right tabular-nums select-none", hl ? "text-text-1" : "text-text-3")}>
                {n}
              </span>
              <span className="whitespace-pre pr-3">{text || " "}</span>
            </span>
          );
        })}
      </code>
    </pre>
  );
}

export function StatTable({ rows, caption }: { rows: ReadonlyArray<{ label: string; value: number | string; detail?: string }>; caption: string }) {
  return (
    <table className="w-full border-collapse text-ui">
      <caption className="sr-only">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-b border-line-1 last:border-b-0">
            <th scope="row" className="h-7 py-0 pr-4 text-left font-normal text-text-2">
              {r.label}
            </th>
            <td className="h-7 text-right font-mono text-text-1 tabular-nums">{r.value}</td>
            <td className="h-7 pl-4 text-right font-mono text-meta text-text-3 tabular-nums">{r.detail ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface Stage {
  name: string;
  status: Status;
  detail?: string;
}

/** The analysis pipeline as a strip. Each stage reports its real state, and failures show their message. */
export function StageStrip({ stages, label }: { stages: ReadonlyArray<Stage>; label: string }) {
  return (
    <ol aria-label={label} className="flex flex-wrap gap-px overflow-hidden rounded-panel border border-line-1 bg-line-1">
      {stages.map((s, i) => (
        <li key={s.name} className="flex min-w-32 flex-1 flex-col gap-0.5 bg-bg-1 px-3 py-2" aria-current={s.status === "running" ? "step" : undefined}>
          <span className="flex items-center gap-2 text-ui text-text-1">
            <StatusDot status={s.status} />
            <span className="font-mono text-caption text-text-3 tabular-nums">{String(i + 1).padStart(2, "0")}</span>
            {s.name}
          </span>
          <span className={cn("text-meta", s.status === "failed" ? "text-danger" : "text-text-2")}>{s.detail ?? statusLabel[s.status]}</span>
        </li>
      ))}
    </ol>
  );
}

export function Surface({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-panel border border-line-1 bg-bg-1", className)} {...rest} />;
}
