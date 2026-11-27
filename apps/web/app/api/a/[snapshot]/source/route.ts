import { isSnapshotId } from "@system-dna/store-read";
import { getReader, json, notConfigured } from "../../../../../server/reader";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ snapshot: string }> }): Promise<Response> {
  const { snapshot } = await ctx.params;
  const path = new URL(req.url).searchParams.get("path") ?? "";
  if (!isSnapshotId(snapshot) || path.length === 0 || path.length > 1024 || path.includes("\u0000")) return json({ error: "invalid_request" }, 400);
  const reader = getReader();
  if (!reader) return notConfigured();
  try {
    const src = await reader.loadSource(snapshot, path);
    return src ? json(src, 200, "private, max-age=300") : json({ error: "not_found" }, 404);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
