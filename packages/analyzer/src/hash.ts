import { createHash } from "node:crypto";

/** 32 hex characters of SHA-256. Evidence stores this, never the text it was computed from. */
export function snippetHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
}

export function shortId(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);
}
