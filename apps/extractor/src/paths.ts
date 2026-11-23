import type { Limits } from "./limits.js";

export type PathReason =
  | "not_utf8"
  | "nul_byte"
  | "backslash"
  | "absolute"
  | "drive_prefix"
  | "dot_component"
  | "empty_component"
  | "control_chars"
  | "reserved_name"
  | "too_long"
  | "component_too_long"
  | "too_deep"
  | "outside_root"
  | "empty";

export type PathResult = { ok: true; path: string } | { ok: false; reason: PathReason };

const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
// C0, DEL, C1 controls; zero-width and bidirectional formatting characters that make names display as something else.
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

/**
 * Validate an archive entry name (spec 6.2). Returns the cleaned relative path or a reason code.
 * One function, used by the extractor when it reads the archive AND by the worker when it re-checks the manifest.
 */
export function validateEntryPath(raw: Uint8Array | string, limits: Pick<Limits, "maxDepth" | "maxPathBytes" | "maxComponentBytes">): PathResult {
  let name: string;
  if (typeof raw === "string") name = raw;
  else {
    if (raw.includes(0)) return { ok: false, reason: "nul_byte" };
    try {
      name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    } catch {
      return { ok: false, reason: "not_utf8" };
    }
  }
  if (name.length === 0) return { ok: false, reason: "empty" };
  if (name.includes("\0")) return { ok: false, reason: "nul_byte" };
  if (name.includes("\\")) return { ok: false, reason: "backslash" };
  if (Buffer.byteLength(name, "utf8") > limits.maxPathBytes) return { ok: false, reason: "too_long" };
  if (name.startsWith("/")) return { ok: false, reason: "absolute" };
  if (/^[A-Za-z]:/.test(name)) return { ok: false, reason: "drive_prefix" };
  const trimmed = name.endsWith("/") ? name.slice(0, -1) : name;
  const parts = trimmed.split("/");
  if (parts.length > limits.maxDepth) return { ok: false, reason: "too_deep" };
  for (const part of parts) {
    if (part === "") return { ok: false, reason: "empty_component" };
    if (part === "." || part === "..") return { ok: false, reason: "dot_component" };
    if (BAD_CHARS.test(part)) return { ok: false, reason: "control_chars" };
    if (Buffer.byteLength(part, "utf8") > limits.maxComponentBytes) return { ok: false, reason: "component_too_long" };
    if (RESERVED.test(part) || part.endsWith(".") || part.endsWith(" ")) return { ok: false, reason: "reserved_name" };
  }
  return { ok: true, path: parts.join("/") };
}

/** Key for collision detection: two paths with the same key could overwrite each other on some file systems. */
export function foldKey(path: string): string {
  return path.normalize("NFKC").toLowerCase();
}

/** Drop the archive's single top-level directory. Returns null when the entry is not inside it. */
export function stripRoot(path: string): { root: string; rel: string } | null {
  const i = path.indexOf("/");
  if (i < 0) return null;
  return { root: path.slice(0, i), rel: path.slice(i + 1) };
}
