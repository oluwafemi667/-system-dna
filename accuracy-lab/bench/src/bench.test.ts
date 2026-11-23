import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkBudget, measure } from "./measure.ts";
import { listSourceFiles, parseBaseline } from "./parse-baseline.ts";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sd-bench-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" });
  git("init", "-q");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\nexport function f(x: number) { return x + a; }\n");
  writeFileSync(join(dir, "src", "b.tsx"), "export const B = () => <div>hi</div>;\n");
  writeFileSync(join(dir, "src", "broken.ts"), "export const = ;\n");
  writeFileSync(join(dir, "src", "types.d.ts"), "declare const x: number;\n");
  writeFileSync(join(dir, "README.md"), "# not code\n");
  git("add", "-A");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("parse baseline", () => {
  it("lists only tracked source files and skips declaration files and docs", () => {
    expect(listSourceFiles(dir).sort()).toEqual(["src/a.ts", "src/b.tsx", "src/broken.ts"]);
  });

  it("counts files, lines and syntax errors exactly", async () => {
    const r = await parseBaseline(dir);
    expect(r.files).toBe(3);
    expect(r.syntaxErrors).toBe(1);
    // Each file ends with a newline, so the end position sits on a final empty line: 3 + 2 + 2.
    expect(r.lines).toBe(7);
    expect(r.skippedTooLarge).toBe(0);
    expect(r.filesPerSecond).toBeGreaterThan(0);
  });
});

describe("measure and checkBudget", () => {
  it("measures wall time of async work", async () => {
    const m = await measure(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return 7;
    });
    expect(m.value).toBe(7);
    expect(m.wallMs).toBeGreaterThanOrEqual(25);
    expect(m.peakRssMb).toBeGreaterThan(10);
  });

  it("reports breaches and stays silent within budget", () => {
    expect(checkBudget({ wallMs: 100, peakRssMb: 100 }, { maxWallMs: 200, maxPeakRssMb: 200 })).toEqual([]);
    expect(checkBudget({ wallMs: 300, peakRssMb: 300 }, { maxWallMs: 200, maxPeakRssMb: 200 })).toHaveLength(2);
  });
});
