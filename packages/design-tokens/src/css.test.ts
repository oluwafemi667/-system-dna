import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateThemeCss, kebab } from "./css.js";
import { color, graphPalette, radius, typeScale } from "./tokens.js";

describe("generated theme css", () => {
  const css = generateThemeCss();

  it("kebab-cases token names", () => {
    expect(kebab("bg0")).toBe("bg-0");
    expect(kebab("text3")).toBe("text-3");
    expect(kebab("accentDim")).toBe("accent-dim");
    expect(kebab("line2")).toBe("line-2");
  });

  it("emits every color and graph color exactly once with its token value", () => {
    for (const [k, v] of Object.entries(color)) {
      const re = new RegExp(`--color-${kebab(k)}: ${v};`, "g");
      expect(css.match(re)?.length, k).toBe(1);
    }
    for (const [k, v] of Object.entries(graphPalette)) {
      expect(css).toContain(`--color-node-${kebab(k)}: ${v};`);
    }
  });

  it("clears Tailwind defaults so off-system colors, radii and shadows cannot exist", () => {
    expect(css).toContain("--color-*: initial;");
    expect(css).toContain("--radius-*: initial;");
    expect(css).toContain("--shadow-*: initial;");
    expect(css).toContain("--text-*: initial;");
  });

  it("has no radius above 6px and no hex outside the token values", () => {
    const radii = [...css.matchAll(/--radius-[a-z-]+: (\d+)px;/g)].map((m) => Number(m[1]));
    expect(radii.length).toBe(Object.keys(radius).length);
    expect(Math.max(...radii)).toBeLessThanOrEqual(6);
    const allowed = new Set([...Object.values(color), ...Object.values(graphPalette)].map((v) => v.toLowerCase()));
    for (const m of css.matchAll(/#[0-9a-fA-F]{6}\b/g)) expect(allowed.has(m[0].toLowerCase()), m[0]).toBe(true);
  });

  it("emits the full type scale with line heights", () => {
    for (const [k, v] of Object.entries(typeScale)) {
      expect(css).toContain(`--text-${kebab(k)}: ${v.size}px;`);
      expect(css).toContain(`--text-${kebab(k)}--line-height: ${v.line}px;`);
    }
  });

  it("matches the committed theme.css (run the build to regenerate)", () => {
    const committed = readFileSync(new URL("../theme.css", import.meta.url), "utf8");
    expect(committed).toBe(css);
  });
});
