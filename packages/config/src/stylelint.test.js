import stylelint from "stylelint";
import { describe, expect, it } from "vitest";
import config from "./stylelint.config.js";

async function lint(code) {
  const r = await stylelint.lint({ code, config, codeFilename: "fixture.css" });
  return r.results[0].warnings.map((w) => w.rule);
}

describe("stylelint preset", () => {
  it("accepts token-only CSS, including Tailwind 4 at-rules", async () => {
    const css = `
      @import "tailwindcss";
      @custom-variant hover { &:hover { @slot; } }
      .a { color: var(--color-text-1); padding: 8px 12px; margin: 0; gap: var(--space-2); border-radius: 4px; }
    `;
    expect(await lint(css)).toEqual([]);
  });

  it("rejects raw hex and color functions", async () => {
    expect(await lint(".a { color: #5eead4; }")).toContain("color-no-hex");
    expect(await lint(".a { background: rgb(1 2 3); }")).toContain("function-disallowed-list");
    expect(await lint(".a { background: oklch(0.7 0.1 180); }")).toContain("function-disallowed-list");
  });

  it("rejects border radius above 6px in any unit form", async () => {
    for (const v of ["8px", "12px", "9999px", "0.5rem", "1rem", "50%"]) {
      expect(await lint(`.a { border-radius: ${v}; }`), v).toContain("declaration-property-value-disallowed-list");
    }
    for (const v of ["0", "2px", "4px", "6px"]) {
      expect(await lint(`.a { border-radius: ${v}; }`), v).toEqual([]);
    }
  });

  it("rejects off-scale spacing, including multi-value shorthands", async () => {
    for (const decl of ["padding: 10px", "margin: 5px 8px", "gap: 6px", "padding-left: 20px", "margin-block: 7px"]) {
      expect(await lint(`.a { ${decl}; }`), decl).toContain("declaration-property-value-allowed-list");
    }
    for (const decl of ["padding: 4px 8px 12px 16px", "margin: 0 auto", "gap: 1px", "padding-inline: 48px"]) {
      expect(await lint(`.a { ${decl}; }`), decl).toEqual([]);
    }
  });

  it("rejects !important", async () => {
    expect(await lint(".a { color: var(--c) !important; }")).toContain("declaration-no-important");
  });
});
