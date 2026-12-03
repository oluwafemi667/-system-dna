// Usage: SD_READER_DATABASE_URL=... node packages/store-read/scripts/export.mjs <out dir>
// Exports every analysis the restricted reader can see into a static bundle for a database-free demo deployment.
import console from "node:console";
import process from "node:process";
import { createReader, exportAnalyses } from "../dist/index.js";

const out = process.argv[2];
const url = process.env.SD_READER_DATABASE_URL;
if (!out || !url) {
  console.error("usage: SD_READER_DATABASE_URL=... node export.mjs <out dir>");
  process.exit(2);
}
const reader = createReader(url);
try {
  const list = await exportAnalyses(reader, out);
  for (const a of list) console.log(`${a.id} ${a.owner}/${a.repo}@${a.commit.slice(0, 8)} ${a.nodes} nodes ${a.edges} edges`);
} finally {
  await reader.close();
}
