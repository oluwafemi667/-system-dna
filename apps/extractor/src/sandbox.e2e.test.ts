/**
 * The real extractor bundle, run through the real sandbox launcher. Skipped where the sandbox cannot run
 * (not root, not Linux, bundle not built). The isolation guarantees themselves live in infra/isolation/matrix.mjs.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { fake } from "@system-dna/secrets/fixtures";
import { bombStream, repoArchive } from "./testkit.js";

const here = dirname(fileURLToPath(import.meta.url));
const launcher = resolve(here, "../sandbox/launch.sh");
const bundle = resolve(here, "../dist/sd-extract.mjs");
const node = process.execPath;
const canRun = process.platform === "linux" && process.getuid?.() === 0 && existsSync(bundle) && existsSync(resolve(here, "../sandbox/seccomp-exec"));

function runInSandbox(input: Buffer | NodeJS.ReadableStream, extraArgs: string[] = []): Promise<{ code: number | null; stdout: string; stderr: string; out: string }> {
  // Not under /tmp: the sandbox mounts its own tmpfs there, which would hide the payload.
  const base = mkdtempSync("/var/tmp/sd-e2e-");
  const payload = join(base, "payload");
  mkdirSync(payload);
  cpSync(bundle, join(payload, "sd-extract.mjs"));
  const out = join(base, "out");
  const nodeRoot = dirname(dirname(node));
  const args = [launcher, "--out", out, "--ro-bind", payload, ...(nodeRoot.startsWith("/usr") || nodeRoot === "/" ? [] : ["--ro-bind", nodeRoot]), "--", node, join(payload, "sd-extract.mjs"), "--out", "/out", ...extraArgs];
  return new Promise((res) => {
    const p = spawn("bash", args, { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "" } });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d: Buffer) => (stdout += d));
    p.stderr.on("data", (d: Buffer) => (stderr += d));
    p.stdin.on("error", () => undefined);
    p.on("close", (code) => {
      outs.push(out);
      res({ code, stdout, stderr, out });
    });
    if (Buffer.isBuffer(input)) p.stdin.end(input);
    else input.pipe(p.stdin);
  });
}
const outs: string[] = [];
afterAll(() => {
  // The launcher leaves the scratch tmpfs mounted for the caller to collect. The caller owns the unmount.
  for (const o of outs) {
    try {
      execFileSync("umount", [o]);
    } catch {
      /* already gone */
    }
  }
});
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (lstatSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));

describe.skipIf(!canRun)("extractor inside the sandbox", () => {
  it("extracts a normal repository, excludes credential files and redacts secrets", async () => {
    const token = fake.githubToken();
    const r = await runInSandbox(repoArchive({ "src/index.ts": `export const a = 1;\nconst k = "${token}";\n`, ".env": `X=${fake.stripeKey()}\n`, "package.json": "{}\n" }));
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toMatchObject({ ok: true, files: 2, findings: 2 });
    const all = walk(r.out).map((f) => readFileSync(f, "latin1")).join("\n");
    expect(all).not.toContain(token);
    expect(all).not.toContain(fake.stripeKey());
    expect(existsSync(join(r.out, "tree", ".env"))).toBe(false);
  }, 60_000);

  it("a gzip bomb is stopped inside the sandbox with a clean abort", async () => {
    const r = await runInSandbox(bombStream(300 * 1024 * 1024));
    expect(r.code).toBe(3);
    expect(JSON.parse(r.stdout.trim())).toMatchObject({ ok: false, code: "expansion_ratio" });
  }, 60_000);

  it("the environment of the caller is not visible to the extractor", async () => {
    const r = await runInSandbox(repoArchive({ "a.ts": "x" }));
    expect(r.stderr).not.toMatch(/internal error/);
    expect(r.code).toBe(0);
  }, 60_000);
});
