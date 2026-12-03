import { mkdtemp, rm } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";

/**
 * A throwaway real PostgreSQL server (binaries from the embedded-postgres package).
 * Test-only. PostgreSQL refuses to run as root, so this must run as an ordinary user.
 */
export interface TestDb {
  port: number;
  /** Superuser connection string (used for setup and for simulating the web app role switch). */
  adminUrl: string;
  /** Connection string for the restricted worker login role. */
  workerUrl: string;
  /** Connection string for the restricted read-only web role (exists once migration 0004 is applied). */
  readerUrl: string;
  admin: pg.Client;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export async function startTestDb(opts: { migrations?: string[] } = {}): Promise<TestDb> {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    throw new Error("PostgreSQL cannot run as root. Run these tests as an unprivileged user.");
  }
  const dir = await mkdtemp(join(tmpdir(), "sd-pg-"));
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir: join(dir, "data"),
    user: "postgres",
    password: "postgres",
    port,
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  await server.createDatabase("sd");

  const adminUrl = `postgres://postgres:postgres@127.0.0.1:${port}/sd`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();

  const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
  for (const file of opts.migrations ?? ["0001_authz_spike.sql"]) {
    await admin.query(await readFile(join(migrationsDir, file), "utf8"));
  }
  // Give the worker login role a password so it can connect like a real deployment would.
  const hasWorker = await admin.query("select 1 from pg_roles where rolname = 'sd_worker'");
  if (hasWorker.rowCount) await admin.query(`alter role sd_worker with password 'worker-pw'`);

  const hasReader = await admin.query("select 1 from pg_roles where rolname = 'sd_web_reader'");
  if (hasReader.rowCount) await admin.query(`alter role sd_web_reader with password 'reader-pw'`);

  return {
    port,
    adminUrl,
    workerUrl: `postgres://sd_worker:worker-pw@127.0.0.1:${port}/sd`,
    readerUrl: `postgres://sd_web_reader:reader-pw@127.0.0.1:${port}/sd`,
    admin,
    async stop() {
      await admin.end().catch(() => {});
      await server.stop().catch(() => {});
      await rm(dir, { recursive: true, force: true });
    },
  };
}
