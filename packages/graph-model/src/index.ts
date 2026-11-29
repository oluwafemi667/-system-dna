import { z } from "zod";

/**
 * Evidence model (spec section 9).
 * An edge cannot exist without evidence. Inferred and unresolved edges must carry a reason.
 */

export const RESOLUTIONS = ["resolved", "inferred", "unresolved"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/** Higher number = stronger evidence. */
const STRENGTH: Record<Resolution, number> = { resolved: 2, inferred: 1, unresolved: 0 };

export const RELATIONS = [
  "calls",
  "imports",
  "reads",
  "writes",
  "handles",
  "extends",
  "references",
] as const;
export type Relation = (typeof RELATIONS)[number];

export const EvidenceSchema = z
  .object({
    file: z.string().min(1),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    snippetHash: z.string().regex(/^[0-9a-f]{16,64}$/),
    analyzer: z.string().min(1),
    analyzerVersion: z.string().min(1),
    rule: z.string().min(1),
  })
  .refine((e) => e.endLine >= e.startLine, { message: "endLine must be >= startLine" });
export type Evidence = z.infer<typeof EvidenceSchema>;

export const EdgeSchema = z
  .object({
    id: z.string().min(1),
    src: z.string().min(1),
    dst: z.string().min(1).nullable(),
    relation: z.enum(RELATIONS),
    resolution: z.enum(RESOLUTIONS),
    reason: z.string().min(1).optional(),
    evidence: z.array(EvidenceSchema).min(1, "an edge requires at least one evidence entry"),
  })
  .superRefine((edge, ctx) => {
    if (edge.resolution !== "resolved" && !edge.reason) {
      ctx.addIssue({
        code: "custom",
        message: `reason is mandatory for ${edge.resolution} edges`,
        path: ["reason"],
      });
    }
    if (edge.resolution === "resolved" && edge.dst === null) {
      ctx.addIssue({
        code: "custom",
        message: "a resolved edge must have a destination",
        path: ["dst"],
      });
    }
  });
export type Edge = z.infer<typeof EdgeSchema>;

/** The tier of a path is the weakest tier along it (spec 9.2). An empty path is trivially resolved. */
export function weakestTier(tiers: readonly Resolution[]): Resolution {
  let weakest: Resolution = "resolved";
  for (const t of tiers) {
    if (STRENGTH[t] < STRENGTH[weakest]) weakest = t;
  }
  return weakest;
}

export interface TierSplit {
  resolved: number;
  inferred: number;
  unresolved: number;
}

export function tierSplit(edges: readonly Pick<Edge, "resolution">[]): TierSplit {
  const split: TierSplit = { resolved: 0, inferred: 0, unresolved: 0 };
  for (const e of edges) split[e.resolution] += 1;
  return split;
}

/**
 * Node model (additive, M3b). Every node carries evidence, like every edge.
 * Ids are stable strings derived from content location, never random:
 *   file:<path>   sym:<path>#<qualifiedName>   route:<urlPath>   external:<package>
 */
export const NODE_KINDS = [
  "file",
  "function",
  "class",
  "interface",
  "type",
  "variable",
  "enum",
  "method",
  "route",
  "external",
  "table",
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const NodeSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(NODE_KINDS),
    name: z.string().min(1),
    qualifiedName: z.string().min(1),
    /** Absent only for `external` and `table` nodes, which live outside the analyzed source files. */
    file: z.string().min(1).optional(),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
    exported: z.boolean().optional(),
    /** Small, non-sensitive facts such as `{ entry: "page" }`. Never source text. */
    attrs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    evidence: z.array(EvidenceSchema).min(1, "a node requires at least one evidence entry"),
  })
  .superRefine((n, ctx) => {
    if (n.kind !== "external" && n.kind !== "table" && !n.file) {
      ctx.addIssue({ code: "custom", message: "only external and table nodes may omit file", path: ["file"] });
    }
    if (n.startLine !== undefined && n.endLine !== undefined && n.endLine < n.startLine) {
      ctx.addIssue({ code: "custom", message: "endLine must be >= startLine", path: ["endLine"] });
    }
  });
export type GraphNode = z.infer<typeof NodeSchema>;
export { impactOf, type Affected, type ImpactOptions, type ImpactResult } from "./impact.js";
