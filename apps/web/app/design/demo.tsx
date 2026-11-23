import type { ReactNode } from "react";

/**
 * One rendered example of one state of one component. The data attributes are what the state
 * coverage check reads: it compares them with the manifest in @system-dna/ui.
 * `data-demo-state` also drives the forced hover, active and focus appearance (see globals.css).
 */
export function Demo({
  component,
  state,
  children,
  tall,
  wide,
}: {
  component?: string;
  state: string;
  children: ReactNode;
  tall?: boolean;
  wide?: boolean;
}) {
  return (
    <figure
      {...(component ? { "data-demo-component": component } : {})}
      data-demo-state={state}
      className={`m-0 flex flex-col overflow-hidden rounded-panel border border-line-1 bg-bg-1 ${wide ? "sm:col-span-2" : ""}`}
    >
      <div className={`flex flex-1 items-start p-4 ${tall ? "min-h-44" : ""}`}>
        <div className="min-w-0 max-w-full flex-1">{children}</div>
      </div>
      <figcaption className="border-t border-line-1 px-3 py-1 font-mono text-caption text-text-3">{state}</figcaption>
    </figure>
  );
}

export function Group({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="flex flex-col gap-3 scroll-mt-16">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-h`} className="text-section text-text-1">
          {title}
        </h2>
        {note ? <p className="max-w-prose text-ui text-text-2">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function Grid({ children, cols = 3 }: { children: ReactNode; cols?: 2 | 3 | 4 }) {
  const c = cols === 2 ? "sm:grid-cols-2" : cols === 4 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2 lg:grid-cols-3";
  return <div className={`grid grid-cols-1 gap-3 ${c}`}>{children}</div>;
}
