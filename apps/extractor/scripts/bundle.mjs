/* global process */
// Bundles the extractor and its two runtime dependencies into ONE file, so the sandbox needs to see a single
// read-only file and nothing else from the repository.
import { rolldown } from "rolldown";

const bundle = await rolldown({ input: "dist/cli.js", platform: "node", external: [/^node:/] });
await bundle.write({ file: "dist/sd-extract.mjs", format: "esm", minify: false, sourcemap: false });
await bundle.close();
process.stdout.write("wrote dist/sd-extract.mjs\n");
