export type CollectErrorCode =
  | "outdir_invalid"
  | "unexpected_entry"
  | "manifest_invalid"
  | "manifest_too_large"
  | "tree_invalid"
  | "file_missing"
  | "file_unlisted"
  | "size_mismatch"
  | "hash_mismatch"
  | "quarantined"
  | "dest_invalid";

/** Thrown when sandbox output cannot be trusted. The message never contains names taken from the untrusted tree. */
export class CollectError extends Error {
  constructor(
    readonly code: CollectErrorCode,
    detail = "",
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "CollectError";
  }
}
