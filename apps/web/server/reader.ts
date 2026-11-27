/**
 * Server-only. The one place the web app obtains a database reader. The connection string must be for the restricted
 * `sd_web_reader` role: visibility is then enforced by row level security in the database, not by this code.
 */
import { createReader, type Reader } from "@system-dna/store-read";

const g = globalThis as { __sdReader?: Reader };

export function getReader(): Reader | null {
  const url = process.env.SD_READER_DATABASE_URL;
  if (!url) return null;
  g.__sdReader ??= createReader(url);
  return g.__sdReader;
}

export const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff" } as const;

export function json(body: unknown, status = 200, cache = "no-store"): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, "cache-control": cache } });
}

export const notConfigured = (): Response => json({ error: "not_configured", message: "No analysis database is configured for this deployment." }, 503);
