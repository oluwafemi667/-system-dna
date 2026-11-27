import { getReader, json, notConfigured } from "../../../server/reader";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const reader = getReader();
  if (!reader) return notConfigured();
  try {
    return json({ analyses: await reader.listAnalyses() });
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
