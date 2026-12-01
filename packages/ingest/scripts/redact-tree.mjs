// Usage: node redact-tree.mjs <src dir> <out dir>
// Copies a tree, dropping credential-named files and replacing every secret-shaped string using the REAL scanner
// (packages/secrets), the same one the extractor applies. This is what the demo seeder uses for trusted input. It is NOT
// the sandbox: it adds no isolation. Prints counts by secret type only, never values.
import console from "node:console";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import { TextDecoder } from "node:util";
import { excludedByName, scanText } from "../../secrets/dist/index.js";

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error("usage: node redact-tree.mjs <src> <out>");
  process.exit(2);
}
const byType = {};
let excluded = 0;
const walk = (d) => {
  for (const n of readdirSync(d).sort()) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else {
      const rel = relative(src, p).split("\\").join("/");
      if (excludedByName(rel)) {
        excluded += 1;
        continue;
      }
      // Generated demo bundles are outputs of a previous run, not source. Files over the 5 MiB database limit are skipped,
      // as the real extractor skips them.
      if (rel.includes("/demo-data/") || statSync(p).size > 5_242_880) {
        excluded += 1;
        continue;
      }
      const buf = readFileSync(p);
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        continue; // binary: not copied, as the extractor skips it
      }
      const r = scanText(text, rel);
      for (const f of r.findings) byType[f.type] = (byType[f.type] ?? 0) + 1;
      mkdirSync(dirname(join(out, rel)), { recursive: true });
      writeFileSync(join(out, rel), r.redacted);
    }
  }
};
walk(src);
console.log(JSON.stringify({ excludedByName: excluded, redactedByType: byType }));
