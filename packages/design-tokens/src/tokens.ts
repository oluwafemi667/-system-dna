/**
 * Instrument design tokens: the single source of truth (design strategy sections 2 to 4b).
 * This is the only file in the repository where raw color values are allowed.
 * M0 scope: values and invariants only. M1 generates CSS variables, the Tailwind preset and docs from here.
 */

export const color = {
  bg0: "#0B0C0E",
  bg1: "#111317",
  bg2: "#171A1F",
  bg3: "#1E2229",
  line1: "#23272E",
  line2: "#2F353E",
  text1: "#E7EAEE",
  text2: "#A3AAB5",
  // Amended in M0: the strategy value #6F7783 measured 4.11:1 on bg1 and 3.53:1 on bg3, below 4.5:1.
  text3: "#838B98",
  accent: "#5EEAD4",
  accentDim: "#134E4A",
  ok: "#6EE7A0",
  warn: "#F5C451",
  danger: "#F26D6D",
  info: "#7AA2F7",
} as const;

export const graphPalette = {
  module: "#8FA3BF",
  function: "#5EEAD4",
  service: "#B79CFF",
  route: "#F5C451",
  table: "#7AA2F7",
  external: "#6F7783",
} as const;

export const spacing = [2, 4, 8, 12, 16, 24, 32, 48] as const;
export const radius = { chip: 2, control: 4, panel: 6 } as const;
export const iconSize = [12, 14, 16, 20] as const;
export const iconStroke = 1.5 as const;
export const rowHeight = { dense: 28, default: 32, touch: 40 } as const;
export const duration = { hover: 80, state: 140, panel: 220, camera: 320 } as const;
export const easing = "cubic-bezier(.2,.8,.2,1)" as const;
export const shadow = { floating: "0 8px 24px rgba(0,0,0,.45)" } as const;

export const font = {
  interface: "Hanken Grotesk",
  mono: "JetBrains Mono",
} as const;

/** px / line-height / weight. Maximum page title is 20 (empty-state hero may use 28). */
export const typeScale = {
  caption: { size: 11, line: 16 },
  meta: { size: 12, line: 18 },
  ui: { size: 13, line: 20 },
  body: { size: 14, line: 22 },
  section: { size: 16, line: 24 },
  page: { size: 20, line: 28 },
  hero: { size: 28, line: 34 },
} as const;
