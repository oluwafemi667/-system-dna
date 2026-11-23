import { describe, expect, it } from "vitest";
import { color, graphPalette, iconSize, radius, spacing } from "./tokens.js";
import { contrast } from "./contrast.js";

const surfaces = ["bg0", "bg1", "bg2", "bg3"] as const;

describe("text on the accent-dim fill (selected rows, highlighted code lines)", () => {
  // Found by axe in M1: text3 measured 2.76:1 and text2 4.05:1 on accentDim. Only text1 passes.
  it("text1 reaches 4.5:1", () => {
    expect(contrast(color.text1, color.accentDim)).toBeGreaterThanOrEqual(4.5);
  });
  it("documents that text2 and text3 do not, so components must not use them there", () => {
    expect(contrast(color.text2, color.accentDim)).toBeLessThan(4.5);
    expect(contrast(color.text3, color.accentDim)).toBeLessThan(4.5);
  });
});

describe("text contrast (WCAG 1.4.3)", () => {
  // Measured in M0: text1 is 13.2 to 16.2 and text2 is 6.8 to 8.4 across the four surfaces.
  it.each(surfaces)("text1 reaches 13:1 on %s", (s) => {
    expect(contrast(color.text1, color[s])).toBeGreaterThanOrEqual(13);
  });
  it.each(surfaces)("text2 reaches 6.5:1 on %s", (s) => {
    expect(contrast(color.text2, color[s])).toBeGreaterThanOrEqual(6.5);
  });
  it.each(surfaces)("text3 reaches 4.5:1 on %s (metadata only)", (s) => {
    expect(contrast(color.text3, color[s])).toBeGreaterThanOrEqual(4.5);
  });
  it.each(["accent", "ok", "warn", "danger", "info"] as const)("%s reaches 4.5:1 on bg1", (k) => {
    expect(contrast(color[k], color.bg1)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("non-text contrast (WCAG 1.4.11)", () => {
  it.each(Object.entries(graphPalette))("graph %s node color reaches 3:1 on the canvas", (_k, hex) => {
    expect(contrast(hex, color.bg0)).toBeGreaterThanOrEqual(3);
  });
  it("accent focus ring reaches 3:1 on every surface", () => {
    for (const s of surfaces) expect(contrast(color.accent, color[s])).toBeGreaterThanOrEqual(3);
  });
});

describe("scale invariants", () => {
  it("radius never exceeds 6px", () => {
    expect(Math.max(...Object.values(radius))).toBeLessThanOrEqual(6);
  });
  it("spacing is strictly increasing and on a 2px grid", () => {
    spacing.forEach((v, i) => {
      expect(v % 2).toBe(0);
      if (i > 0) expect(v).toBeGreaterThan(spacing[i - 1] as number);
    });
  });
  it("icon sizes are the four approved values", () => {
    expect([...iconSize]).toEqual([12, 14, 16, 20]);
  });
});
