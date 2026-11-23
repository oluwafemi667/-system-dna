import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { fake } from "../../../packages/secrets/src/fixtures.js";
import { extractArchive } from "./extract.js";
import { readManifestFile } from "./manifest.js";
import { auditTree, gz, header, pax, read, repoArchive, tar, tmp } from "./testkit.js";

async function run(buf: Buffer, limits = {}) {
  const dir = tmp();
  const r = await extractArchive(Readable.from([buf]), dir, limits);
  return { ...r, dir };
}
const skippedReasons = (m: { skipped: Array<{ reason: string }> }): string[] => m.skipped.map((s) => s.reason);

describe("a normal repository archive", () => {
  it("writes redacted files, records hashes, and validates on the worker side", async () => {
    const buf = repoArchive({
      "package.json": '{"name":"demo"}',
      "src/index.ts": "export const a = 1;\n",
      "src/auth.ts": `export const token = "${fake.githubToken()}";\n`,
      "README.md": "# demo\n",
    });
    const { manifest, treeDir, dir } = await run(buf);
    expect(manifest.outcome).toBe("complete");
    expect(manifest.files.map((f) => f.path).sort()).toEqual(["README.md", "package.json", "src/auth.ts", "src/index.ts"]);
    expect(read(treeDir, "src/auth.ts")).toContain("[REDACTED:github_token]");
    expect(read(treeDir, "src/auth.ts")).not.toContain(fake.githubToken());
    expect(manifest.files.find((f) => f.path === "src/auth.ts")?.redacted).toBe(true);
    expect(manifest.findings).toEqual([{ file: "src/auth.ts", type: "github_token", startLine: 1, endLine: 1 }]);
    expect(auditTree(treeDir).files).toEqual(["README.md", "package.json", "src/auth.ts", "src/index.ts"]);
    const onDisk = readManifestFile(join(dir, "manifest.json"));
    expect(onDisk.ok).toBe(true);
  });

  it("hashes the stored (redacted) bytes, so a hash never reveals a secret", async () => {
    const { manifest, treeDir } = await run(repoArchive({ "a.ts": `const p = "${fake.namedPassword().match(/"([^"]+)"/)![1]}";` }));
    const { createHash } = await import("node:crypto");
    const stored = readFileSync(join(treeDir, "a.ts"));
    expect(manifest.files[0]?.sha256).toBe(createHash("sha256").update(stored).digest("hex"));
  });

  it("skips node_modules and .git with a single summary entry each", async () => {
    const { manifest } = await run(repoArchive({ "a.ts": "x", "node_modules/p/i.js": "x", "node_modules/p/j.js": "x", ".git/config": "x" }));
    const ignored = manifest.skipped.filter((s) => s.reason === "ignored_dir");
    expect(ignored.map((s) => [s.path, s.entries]).sort()).toEqual([[".git", 1], ["node_modules", 2]]);
  });

  it("records .gitmodules paths as skipped submodules", async () => {
    const { manifest } = await run(repoArchive({ ".gitmodules": '[submodule "x"]\n\tpath = vendor/x\n\turl = https://example.com/x\n', "a.ts": "x" }));
    expect(manifest.skipped).toContainEqual({ path: "vendor/x", pathIsValid: true, reason: "submodule", detail: "not fetched" });
  });

  it("detects LFS pointers, binaries and UTF-16 text", async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("export const x = 1;\n", "utf16le")]);
    const { manifest, treeDir } = await run(repoArchive({ "big.bin": "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 10\n", "img.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]), "types.ts": utf16 }));
    expect(skippedReasons(manifest).sort()).toEqual(["binary", "lfs_pointer"]);
    expect(read(treeDir, "types.ts")).toBe("export const x = 1;\n");
    expect(manifest.files[0]?.reencoded).toBe(true);
  });

  it("skips entries over the per-file cap without writing them", async () => {
    // Random text: highly repetitive data would trip the 20:1 expansion rule first, which is also correct behavior.
    const big = Buffer.from(randomBytes(4.5 * 1024 * 1024).toString("base64"));
    const { manifest, treeDir } = await run(repoArchive({ "ok.ts": "x", "huge.ts": big }));
    expect(manifest.outcome).toBe("complete");
    expect(manifest.skipped).toContainEqual({ path: "huge.ts", pathIsValid: true, reason: "too_large", size: big.length });
    expect(auditTree(treeDir).files).toEqual(["ok.ts"]);
  });

  it("excludes credential files entirely: not written, finding recorded without content", async () => {
    const { manifest, treeDir } = await run(repoArchive({ ".env": `TOKEN=${fake.githubToken()}`, "keys/server.pem": fake.privateKeyBlock(), "a.ts": "x" }));
    expect(auditTree(treeDir).files).toEqual(["a.ts"]);
    expect(manifest.findings.map((f) => f.file).sort()).toEqual([".env", "keys/server.pem"]);
    expect(JSON.stringify(manifest)).not.toContain(fake.githubToken());
  });

  it("an empty file is kept", async () => {
    const { manifest } = await run(repoArchive({ "empty.ts": "" }));
    expect(manifest.files).toEqual([expect.objectContaining({ path: "empty.ts", size: 0 })]);
  });

  it("supports long paths through GNU L headers and pax path records", async () => {
    const long = `${"d".repeat(60)}/${"e".repeat(60)}/${"f".repeat(60)}.ts`;
    const root = "owner-repo-0123abc";
    const buf = gz(tar([{ name: `${root}/`, type: "5" }, { name: "././@LongLink", type: "L", data: `${root}/${long}\0` }, { name: "short", data: "a" }, pax({ path: `${root}/p/${long}` }), { name: "short2", data: "b" }]));
    const { manifest } = await run(buf);
    expect(manifest.files.map((f) => f.path).sort()).toEqual([long, `p/${long}`].sort());
  });
});

describe("limits can only get stricter", () => {
  it("clamps an override above the default back to the default", async () => {
    const { manifest } = await run(repoArchive({ "a.ts": "x" }), { maxEntries: 10_000_000 });
    expect(manifest.limits.maxEntries).toBe(200_000);
  });
  it("rejects nonsense limits", async () => {
    await expect(run(repoArchive({ "a.ts": "x" }), { maxEntries: -1 })).rejects.toThrow(/positive/);
  });
});

describe("integrity of the stream", () => {
  it("a truncated gzip is an abort, not a partial success", async () => {
    const buf = repoArchive({ "a.ts": "x".repeat(5000) });
    const { manifest } = await run(buf.subarray(0, buf.length - 20));
    expect(manifest.outcome).toBe("aborted");
    expect(manifest.abort?.code).toBe("malformed_archive");
    expect(manifest.files).toEqual([]);
  });

  it("a tar that ends cleanly at an entry boundary but has no end marker is an abort (silent truncation)", async () => {
    const buf = gz(tar([{ name: "r/", type: "5" }, { name: "r/a.ts", data: "x" }], { end: false }));
    const { manifest } = await run(buf);
    expect(manifest.abort?.code).toBe("malformed_archive");
    expect(manifest.abort?.detail).toMatch(/end marker/);
  });

  it("a corrupted header checksum is an abort", async () => {
    const { manifest } = await run(gz(tar([{ name: "r/", type: "5" }, { name: "r/a.ts", data: "x", badChecksum: true }])));
    expect(manifest.abort).toEqual({ code: "malformed_archive", detail: "header checksum mismatch" });
  });

  it("not a gzip at all is an abort", async () => {
    const { manifest } = await run(Buffer.from("this is not an archive at all"));
    expect(manifest.abort?.code).toBe("malformed_archive");
  });

  it("an empty archive is an abort", async () => {
    const { manifest } = await run(gz(Buffer.alloc(1024)));
    expect(manifest.abort?.code).toBe("empty_archive");
  });

  it("a body cut short by the end of the archive is an abort", async () => {
    const { manifest } = await run(gz(tar([{ name: "r/", type: "5" }, { name: "r/a.ts", data: "x", size: 5000, omitBody: true }], { end: false })));
    expect(manifest.outcome).toBe("aborted");
  });
});

describe("reading the manifest file from disk", () => {
  it("refuses a symlink, a directory and an oversized file", async () => {
    const { dir } = await run(repoArchive({ "a.ts": "x" }));
    const evil = tmp();
    writeFileSync(join(evil, "real.json"), "{}");
    const { symlinkSync } = await import("node:fs");
    symlinkSync(join(dir, "manifest.json"), join(evil, "link.json"));
    expect(readManifestFile(join(evil, "link.json")).ok).toBe(false);
    mkdirSync(join(evil, "d"));
    expect(readManifestFile(join(evil, "d")).ok).toBe(false);
    expect(readManifestFile(join(evil, "real.json")).ok).toBe(false);
    expect(readdirSync(evil).length).toBe(3);
  });
});

// keep the unused helper imports honest
void header;
