/**
 * Selects which validated, redacted files have their text stored for the workbench and for evidence quotes.
 * Only text the collector already approved is read (`readFile` re-checks size and hash). Binary and invalid UTF-8 are
 * skipped, never stored lossily. Limits mirror the database CHECKs so a rejected batch cannot happen by surprise.
 */
import type { SnapshotView } from "./ports.js";

export const MAX_SOURCE_CHARS = 262_144;
export const MAX_TOTAL_SOURCE_CHARS = 50_000_000;

export interface SourceRecord {
  path: string;
  content: string;
}

export interface SourceSelection {
  records: SourceRecord[];
  skipped: { binary: number; tooLarge: number; unreadable: number };
  /** True when the total cap stopped selection early. The graph still covers the files, but some source is not stored. */
  capped: boolean;
}

export function selectSources(snapshot: SnapshotView, paths: readonly string[]): SourceSelection {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const records: SourceRecord[] = [];
  const skipped = { binary: 0, tooLarge: 0, unreadable: 0 };
  let total = 0;
  let capped = false;
  for (const path of paths) {
    let buf: Buffer;
    try {
      buf = snapshot.readFile(path);
    } catch {
      skipped.unreadable += 1;
      continue;
    }
    if (buf.length > MAX_SOURCE_CHARS * 4) {
      skipped.tooLarge += 1;
      continue;
    }
    let text: string;
    try {
      text = decoder.decode(buf);
    } catch {
      skipped.binary += 1;
      continue;
    }
    if (text.includes("\u0000")) {
      skipped.binary += 1;
      continue;
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.length > MAX_SOURCE_CHARS) {
      skipped.tooLarge += 1;
      continue;
    }
    if (total + text.length > MAX_TOTAL_SOURCE_CHARS) {
      capped = true;
      break;
    }
    total += text.length;
    records.push({ path, content: text });
  }
  return { records, skipped, capped };
}
