import { isSnapshotId } from "@system-dna/store-read";
import { getReader, json, notConfigured } from "../../../../../server/reader";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ snapshot: string }> }): Promise<Response> {
  const { snapshot } = await ctx.params;
  if (!isSnapshotId(snapshot)) return json({ error: "invalid_id" }, 400);
  const reader = getReader();
  if (!reader) return notConfigured();
  try {
    const graph = await reader.loadGraph(snapshot);
    // Not found and not visible are the same answer: nothing reveals whether a private snapshot exists.
    return graph ? json(graph, 200, "private, max-age=60") : json({ error: "not_found" }, 404);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
