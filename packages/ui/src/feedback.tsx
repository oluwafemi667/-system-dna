"use client";

import type { ReactNode } from "react";
import { Icon, type IconName } from "./icon";
import { cn } from "./utils";

/** Skeletons take the same height and width as the content they stand in for, so nothing jumps on load. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-control bg-bg-3 motion-reduce:animate-none", className)} />;
}

export function SkeletonRows({ rows, label }: { rows: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-px">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8" />
      ))}
    </div>
  );
}

/** One line of fact and one action, per the design strategy. Never a promise of something that does not exist yet. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  headingLevel = 3,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** Pick the level that fits the page outline. A page's only empty state is its h1. */
  headingLevel?: 1 | 2 | 3;
}) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="flex flex-col items-start gap-3 rounded-panel border border-dashed border-line-2 bg-bg-1 p-6">
      <span className="text-text-2">
        <Icon name={icon} size={20} />
      </span>
      <div className="flex flex-col gap-1">
        <Heading className="text-section text-text-1">{title}</Heading>
        {children ? <p className="max-w-prose text-ui text-text-2">{children}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** What failed, where, and what to do. Never a generic message. */
export function ErrorState({ title, where, children, action }: { title: string; where?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-panel border border-danger bg-bg-1 p-4">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 text-danger">
          <Icon name="CircleAlert" size={16} />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-section text-text-1">{title}</h3>
          {where ? <p className="font-mono text-meta text-text-2">{where}</p> : null}
          <p className="max-w-prose text-ui text-text-2">{children}</p>
        </div>
      </div>
      {action}
    </div>
  );
}

/** Determinate when value is given, indeterminate otherwise. */
export function InlineProgress({ value, label }: { value?: number; label: string }) {
  const determinate = value !== undefined;
  const pct = determinate ? Math.max(0, Math.min(100, value)) : undefined;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(pct === undefined ? {} : { "aria-valuenow": pct })}
      className="relative h-1 w-full overflow-hidden rounded-chip bg-bg-3"
    >
      {determinate ? (
        <div className="h-full bg-accent transition-[width] duration-state ease-instrument" style={{ width: `${pct}%` }} />
      ) : (
        <div className="absolute h-full w-1/3 animate-[sd-indeterminate_1.2s_var(--ease-instrument)_infinite] bg-accent motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-40" />
      )}
    </div>
  );
}
