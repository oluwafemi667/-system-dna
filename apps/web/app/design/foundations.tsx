import {
  color,
  contrast,
  duration,
  easing,
  font,
  graphPalette,
  iconSize,
  radius,
  rowHeight,
  shadow,
  spacing,
  typeScale,
} from "@system-dna/design-tokens";
import { ICON_NAMES, Icon, NodeGlyph, type NodeKind } from "@system-dna/ui";
import { Group } from "./demo";

const bg1 = color.bg1;

function ratio(fg: string, bg: string): string {
  return `${contrast(fg, bg).toFixed(2)}:1`;
}

/** Everything here is generated from the token source, so this page cannot drift from the code. */
export function Foundations() {
  const surfaces = ["bg0", "bg1", "bg2", "bg3", "line1", "line2"] as const;
  const text = ["text1", "text2", "text3"] as const;
  const accents = ["accent", "accentDim"] as const;
  const semantic = ["ok", "warn", "danger", "info"] as const;
  return (
    <>
      <Group id="color" title="Color" note="Dark only. Values come from the token source. Contrast is measured against the panel surface (bg1), and text needs 4.5:1.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[...surfaces, ...text, ...accents, ...semantic].map((k) => (
            <figure key={k} className="m-0 overflow-hidden rounded-panel border border-line-1">
              <div className="h-12" style={{ backgroundColor: color[k] }} />
              <figcaption className="flex flex-col gap-0.5 bg-bg-1 px-2 py-2 font-mono text-caption">
                <span className="text-text-1">{k}</span>
                <span className="text-text-2">{color[k]}</span>
                <span className="text-text-3">{k.startsWith("line") || k.startsWith("bg") ? "surface" : `${ratio(color[k], bg1)} on bg1`}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      </Group>

      <Group id="graph-palette" title="Graph palette" note="Node types are told apart by shape and color together, never color alone.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {(["module", "function", "service", "route", "table", "external", "type", "variable"] as NodeKind[]).map((k) => (
            <div key={k} className="flex items-center gap-3 rounded-panel border border-line-1 bg-bg-1 px-3 py-2">
              <NodeGlyph kind={k} size={16} />
              <div className="flex flex-col font-mono text-caption">
                <span className="text-text-1">{k}</span>
                <span className="text-text-3">{k in graphPalette ? graphPalette[k as keyof typeof graphPalette] : "shares the module color"}</span>
              </div>
            </div>
          ))}
        </div>
      </Group>

      <Group id="typography" title="Typography" note={`Interface: ${font.interface}. Technical: ${font.mono} with ligatures off and tabular figures. The largest page title is 20px.`}>
        <div className="overflow-hidden rounded-panel border border-line-1 bg-bg-1">
          {Object.entries(typeScale).map(([name, t]) => (
            <div key={name} className="flex items-baseline gap-4 border-b border-line-1 px-4 py-2 last:border-b-0">
              <span className="w-24 shrink-0 font-mono text-caption text-text-3">
                {name} {t.size}/{t.line}
              </span>
              <span style={{ fontSize: t.size, lineHeight: `${t.line}px` }} className="min-w-0 truncate text-text-1">
                Dependency graph of the billing module
              </span>
            </div>
          ))}
          <div className="flex items-baseline gap-4 px-4 py-2">
            <span className="w-24 shrink-0 font-mono text-caption text-text-3">mono 12/18</span>
            <span className="min-w-0 truncate font-mono text-meta text-text-1">src/server/billing/invoice.ts:42 {"=>"} 0123456789</span>
          </div>
        </div>
      </Group>

      <Group id="scale" title="Spacing, radius, shadow, density and motion">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="flex flex-col gap-2 rounded-panel border border-line-1 bg-bg-1 p-4">
            <h3 className="text-ui text-text-2">Spacing steps (px)</h3>
            {spacing.map((s) => (
              <div key={s} className="flex items-center gap-3 font-mono text-caption text-text-2">
                <span className="w-6 text-right tabular-nums">{s}</span>
                <span className="h-2 bg-accent-dim" style={{ width: s * 4 }} />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-4 rounded-panel border border-line-1 bg-bg-1 p-4">
            <div className="flex flex-wrap gap-4">
              {Object.entries(radius).map(([k, v]) => (
                <div key={k} className="flex flex-col items-start gap-1 font-mono text-caption text-text-2">
                  <span className="size-10 border border-line-2 bg-bg-3" style={{ borderRadius: v }} />
                  {k} {v}px
                </div>
              ))}
              <div className="flex flex-col items-start gap-1 font-mono text-caption text-text-2">
                <span className="size-10 rounded-panel border border-line-2 bg-bg-2 shadow-floating" />
                floating shadow
              </div>
            </div>
            <p className="font-mono text-caption text-text-3">shadow: {shadow.floating}</p>
            <p className="font-mono text-caption text-text-2">
              row heights: {Object.entries(rowHeight).map(([k, v]) => `${k} ${v}`).join(", ")}
            </p>
            <p className="font-mono text-caption text-text-2">
              durations (ms): {Object.entries(duration).map(([k, v]) => `${k} ${v}`).join(", ")}
            </p>
            <p className="font-mono text-caption text-text-2">easing: {easing}</p>
          </div>
        </div>
      </Group>

      <Group id="icons" title="Icons" note={`Lucide only, through one Icon component. Sizes ${iconSize.join(", ")}. Stroke 1.5.`}>
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-panel border border-line-1 bg-line-1 sm:grid-cols-4 lg:grid-cols-6">
          {ICON_NAMES.map((n) => (
            <div key={n} className="flex items-center gap-2 bg-bg-1 px-3 py-2 text-text-2">
              <Icon name={n} size={16} />
              <span className="min-w-0 truncate font-mono text-caption">{n}</span>
            </div>
          ))}
        </div>
        <div className="flex items-end gap-6 rounded-panel border border-line-1 bg-bg-1 p-4 text-text-2">
          {iconSize.map((s) => (
            <div key={s} className="flex flex-col items-center gap-1 font-mono text-caption">
              <Icon name="Network" size={s} />
              {s}
            </div>
          ))}
        </div>
      </Group>
    </>
  );
}
