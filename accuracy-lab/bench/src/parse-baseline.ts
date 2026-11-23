/**
 * First calibration baseline: how long does it take to READ and PARSE (syntax only) every TypeScript
 * and JavaScript file of a repository checkout?
 *
 * This is deliberately NOT the full analysis. There is no type checking, no symbol resolution and no
 * graph building here. It is a lower bound that tells us what the cheapest possible stage costs, so
 * the M4 numbers for the real analyzer can be judged against it.
 *
 * Usage: node src/parse-baseline.ts <repo-dir> [<repo-dir> ...]
 * Input directories are treated as untrusted data: files are only read and parsed, never executed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ts } from "ts-morph";
import { measure } from "./measure.ts";

const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface ParseBaseline {
  repo: string;
  files: number;
  skippedTooLarge: number;
  skippedUnreadable: number;
  bytes: number;
  lines: number;
  syntaxErrors: number;
  wallMs: number;
  filesPerSecond: number;
  peakRssMb: number;
}

export function listSourceFiles(repoDir: string): string[] {
  const out = execFileSync("git", ["-C", repoDir, "ls-files", "-z"], { maxBuffer: 256 * 1024 * 1024 });
  return out
    .toString("utf8")
    .split("\0")
    .filter((p) => p && SOURCE_EXT.test(p) && !p.endsWith(".d.ts"));
}

export async function parseBaseline(repoDir: string): Promise<ParseBaseline> {
  const files = listSourceFiles(repoDir);
  let parsed = 0;
  let skippedTooLarge = 0;
  let skippedUnreadable = 0;
  let bytes = 0;
  let lines = 0;
  let syntaxErrors = 0;

  const m = await measure(() => {
    for (const rel of files) {
      const abs = join(repoDir, rel);
      let text: string;
      try {
        if (statSync(abs).size > MAX_FILE_BYTES) {
          skippedTooLarge += 1;
          continue;
        }
        text = readFileSync(abs, "utf8");
      } catch {
        skippedUnreadable += 1;
        continue;
      }
      const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false);
      parsed += 1;
      bytes += text.length;
      lines += sf.getLineAndCharacterOfPosition(sf.end).line + 1;
      const diagnostics = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
      if (diagnostics && diagnostics.length > 0) syntaxErrors += 1;
    }
  });

  return {
    repo: repoDir,
    files: parsed,
    skippedTooLarge,
    skippedUnreadable,
    bytes,
    lines,
    syntaxErrors,
    wallMs: Math.round(m.wallMs),
    filesPerSecond: Math.round(parsed / (m.wallMs / 1000)),
    peakRssMb: Math.round(m.peakRssMb),
  };
}

async function main(): Promise<void> {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    process.stderr.write("usage: node src/parse-baseline.ts <repo-dir> [<repo-dir> ...]\n");
    process.exit(2);
  }
  const results: ParseBaseline[] = [];
  for (const dir of dirs) results.push(await parseBaseline(dir));
  process.stdout.write(`${JSON.stringify({ node: process.version, tsVersion: ts.version, results }, null, 2)}\n`);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await main();
}
