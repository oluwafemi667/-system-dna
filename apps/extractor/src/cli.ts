#!/usr/bin/env node
/**
 * Entry point inside the sandbox. Reads a .tar.gz from stdin, writes `tree/` and `manifest.json` under --out,
 * prints one JSON status line on stdout. No network, no environment, no arguments from the archive.
 *
 *   node cli.js --out /out [--limits-json '{"maxEntries":1000}']
 *
 * Limits given here can only be stricter than the defaults. Exit codes: 0 complete, 3 aborted, 4 internal error.
 */
import { extractArchive } from "./extract.js";
import { resolveLimits, type Limits } from "./limits.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const out = arg("out");
if (!out) {
  process.stderr.write("extractor: --out is required\n");
  process.exit(4);
}
let override: Partial<Limits> = {};
try {
  override = JSON.parse(arg("limits-json") ?? "{}") as Partial<Limits>;
  resolveLimits(override);
} catch {
  process.stderr.write("extractor: invalid --limits-json\n");
  process.exit(4);
}

try {
  const { manifest } = await extractArchive(process.stdin, out, override);
  // Counts and codes only. Paths and file contents never go to the log.
  process.stdout.write(
    JSON.stringify({
      ok: manifest.outcome === "complete",
      ...(manifest.abort ? { code: manifest.abort.code } : {}),
      files: manifest.files.length,
      skipped: manifest.skipped.length,
      findings: manifest.findings.length,
      compressedBytes: manifest.stats.compressedBytes,
      uncompressedBytes: manifest.stats.uncompressedBytes,
    }) + "\n",
  );
  process.exit(manifest.outcome === "complete" ? 0 : 3);
} catch (e) {
  process.stderr.write(`extractor: internal error (${(e as Error).name})\n`);
  process.exit(4);
}
