import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deferred, interactiveStates, stateManifest } from "@system-dna/ui";
import { Showcase } from "./showcase";

/**
 * State coverage manifest (spec section 13): every state a component declares must have a rendered
 * example on /design, and the page may not show a state the component does not declare.
 */
const html = renderToStaticMarkup(<Showcase />);
const found = new Map<string, Set<string>>();
for (const m of html.matchAll(/<figure[^>]*data-demo-component="([^"]+)"[^>]*data-demo-state="([^"]+)"/g)) {
  const [, c, s] = m;
  if (!c || !s) continue;
  if (!found.has(c)) found.set(c, new Set());
  found.get(c)!.add(s);
}

describe("state coverage", () => {
  for (const [component, states] of Object.entries(stateManifest)) {
    it(`${component}: every declared state has an example`, () => {
      const have = found.get(component) ?? new Set<string>();
      const missing = states.filter((s) => !have.has(s));
      expect(missing, `missing examples for ${component}`).toEqual([]);
    });
  }

  it("the page shows no component or state the manifest does not declare", () => {
    const declared = stateManifest as Record<string, readonly string[]>;
    const undeclared: string[] = [];
    for (const [c, set] of found) {
      for (const s of set) if (!declared[c]?.includes(s)) undeclared.push(`${c}:${s}`);
    }
    expect(undeclared).toEqual([]);
  });

  it("components with modal states are listed as interactive and are not on the manifest twice", () => {
    for (const c of Object.keys(interactiveStates)) {
      for (const s of interactiveStates[c as keyof typeof interactiveStates]) {
        const declared = (stateManifest as Record<string, readonly string[]>)[c];
        expect(declared?.includes(s) ?? false, `${c}:${s}`).toBe(false);
      }
    }
  });

  it("every deferred component names the milestone that adds it", () => {
    for (const [name, note] of Object.entries(deferred)) expect(note, name).toMatch(/^M\d+/);
  });

  it("the page uses no emoji", () => {
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
