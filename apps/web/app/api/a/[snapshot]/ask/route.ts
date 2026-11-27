import { isSnapshotId } from "@system-dna/store-read";
import { ask, geminiModel } from "../../../../../server/assistant";
import { getReader, json, notConfigured } from "../../../../../server/reader";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Small in-process limiter per client address. A shared limiter (edge or database) is needed for multi-instance deploys.
const hits = new Map<string, number[]>();
const LIMIT = 10;
const WINDOW_MS = 60_000;
function limited(key: string): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

export async function POST(req: Request, ctx: { params: Promise<{ snapshot: string }> }): Promise<Response> {
  const { snapshot } = await ctx.params;
  if (!isSnapshotId(snapshot)) return json({ error: "invalid_id" }, 400);
  const reader = getReader();
  const key = process.env.GEMINI_API_KEY;
  if (!reader) return notConfigured();
  if (!key) return json({ error: "assistant_not_configured", message: "The assistant has no model key configured for this deployment." }, 503);
  if (limited(req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local")) return json({ error: "rate_limited" }, 429);
  const text = await req.text();
  if (text.length > 4000) return json({ error: "invalid_request" }, 400);
  let body: { question?: unknown; focusId?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  if (typeof body.question !== "string" || (body.focusId !== undefined && (typeof body.focusId !== "string" || body.focusId.length > 600))) return json({ error: "invalid_request" }, 400);
  try {
    const r = await ask({ reader, model: geminiModel(key), snapshotId: snapshot, question: body.question, ...(typeof body.focusId === "string" ? { focusId: body.focusId } : {}), signal: req.signal });
    return json(r, r.status === "model_error" ? 502 : 200);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
