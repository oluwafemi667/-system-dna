import { afterEach, describe, expect, it } from "vitest";
import { GET as graph } from "../app/api/a/[snapshot]/graph/route";
import { GET as source } from "../app/api/a/[snapshot]/source/route";
import { GET as list } from "../app/api/analyses/route";

const ID = "00000000-0000-4000-8000-000000000000";
const ctx = (snapshot: string) => ({ params: Promise.resolve({ snapshot }) });
const saved = process.env.SD_READER_DATABASE_URL;
const savedDir = process.env.SD_DEMO_DATA_DIR;
afterEach(() => {
  if (savedDir === undefined) delete process.env.SD_DEMO_DATA_DIR;
  else process.env.SD_DEMO_DATA_DIR = savedDir;
  if (saved === undefined) delete process.env.SD_READER_DATABASE_URL;
  else process.env.SD_READER_DATABASE_URL = saved;
});

describe("analysis API without a configured database", () => {
  it("says not_configured (503) and never serves sample data", async () => {
    delete process.env.SD_READER_DATABASE_URL;
    delete process.env.SD_DEMO_DATA_DIR;
    const r = await list();
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: "not_configured" });
    expect((await graph(new Request("http://x/"), ctx(ID))).status).toBe(503);
  });

  it("rejects malformed ids and paths before touching the database", async () => {
    expect((await graph(new Request("http://x/"), ctx("not-a-uuid"))).status).toBe(400);
    expect((await source(new Request(`http://x/?path=`), ctx(ID))).status).toBe(400);
    expect((await source(new Request(`http://x/?path=${"a".repeat(2000)}`), ctx(ID))).status).toBe(400);
    expect((await source(new Request(`http://x/?path=a`), ctx("../../etc"))).status).toBe(400);
  });

  it("responses are not cacheable by shared caches and are not sniffable", async () => {
    const r = await list();
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
