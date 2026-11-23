"use client";

import type { ReactNode } from "react";
import { Icon } from "./icon";
import { cn } from "./utils";

export interface Crumb {
  label: string;
  href?: string;
  mono?: boolean;
}

/** Location trail. The last item is the current page and is not a link. */
export function Breadcrumb({ items, label = "Breadcrumb", renderLink }: { items: ReadonlyArray<Crumb>; label?: string; renderLink?: (c: Crumb, children: ReactNode) => ReactNode }) {
  return (
    <nav aria-label={label} className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-ui">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          const text = <span className={cn("truncate", c.mono && "font-mono text-meta")}>{c.label}</span>;
          return (
            <li key={`${i}-${c.label}`} className={cn("flex min-w-0 items-center gap-1", last && "text-text-1")}>
              {i > 0 ? (
                <span className="text-text-3">
                  <Icon name="ChevronRight" size={12} />
                </span>
              ) : null}
              {last || !c.href ? (
                <span {...(last ? { "aria-current": "page" as const } : {})} className={cn("min-w-0 truncate", last ? "text-text-1" : "text-text-2")}>
                  {text}
                </span>
              ) : renderLink ? (
                renderLink(c, text)
              ) : (
                <a href={c.href} className="min-w-0 rounded-chip text-text-2 transition-colors duration-hover hover:text-text-1">
                  {text}
                </a>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
