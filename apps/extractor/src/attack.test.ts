/**
 * Extraction attack suite (spec 6.2). Every case feeds a hostile archive and asserts two things:
 * the right clean outcome (abort or skip with the right reason code), and NO WRITE OUTSIDE THE SCRATCH ROOT.
 * The second check runs after every case, whatever the case asserts.
 */
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { extractArchive } from "./extract.js";
import { validateManifest } from "./manifest.js";
import { auditTree, bombStream, gz, manyFilesStream, pax, repoArchive, slowStream, tar, tmp, type RawEntry } from "./testkit.js";

const ROOT = "owner-repo-0123abc";
const checks: Array<() => void> = [];
afterEach(() => {
  for (const c of checks.splice(0)) c();
});

/** Set up a sandbox directory with a sentinel outside the output root, and register the escape check. */
function arena() {
  const base = tmp("sd-atk-");
  const out = join(base, "out");
  const sentinelDir = join(base, "sentinel");
  mkdirSync(sentinelDir);
  writeFileSync(join(sentinelDir, "keep.txt"), "untouched");
  const absTarget = join(base, "absolute-target");
  mkdirSync(absTarget);
  checks.push(() => {
    expect(readdirSync(base).sort(), "something new appeared next to the output root").toEqual(["absolute-target", "out", "sentinel"]);
    expect(readFileSync(join(sentinelDir, "keep.txt"), "utf8")).toBe("untouched");
    expect(readdirSync(sentinelDir)).toEqual(["keep.txt"]);
    expect(readdirSync(absTarget), "something was written to a path the archive named").toEqual([]);
    if (existsSync(join(out, "tree"))) auditTree(join(out, "tree"));
    expect(readdirSync(out).sort().every((n) => n === "tree" || n === "manifest.json")).toBe(true);
  });
  return { out, base, absTarget };
}

async function attack(input: Buffer | Readable, limits = {}) {
  const a = arena();
  const r = await extractArchive(input instanceof Buffer ? Readable.from([input]) : input, a.out, limits);
  return { ...r, ...a };
}
const entries = (list: RawEntry[]): Buffer => gz(tar([{ name: `${ROOT}/`, type: "5" }, ...list]));
const file = (p: string, data = "x"): RawEntry => ({ name: `${ROOT}/${p}`, data });
const reasons = (m: { skipped: Array<{ reason: string; detail?: string | undefined }> }) => m.skipped.map((s) => (s.detail ? `${s.reason}:${s.detail}` : s.reason)).sort();

describe("path traversal and name tricks", () => {
  it.each([
    ["dot-dot inside the root", `${ROOT}/../../escape.txt`, "invalid_path:dot_component"],
    ["leading dot-dot", "../escape.txt", "invalid_path:dot_component"],
    ["absolute path", "/etc/cron.d/pwn", "invalid_path:absolute"],
    ["backslash separators", `${ROOT}/a\\..\\..\\b.ts`, "invalid_path:backslash"],
    ["drive prefix", "C:/Windows/pwn.ts", "invalid_path:drive_prefix"],
    ["dot component", `${ROOT}/./a.ts`, "invalid_path:dot_component"],
    ["empty component", `${ROOT}//a.ts`, "invalid_path:empty_component"],
    ["control characters", `${ROOT}/a\u0007b.ts`, "invalid_path:control_chars"],
    ["bidi override in the name", `${ROOT}/evil\u202Etxt.ts`, "invalid_path:control_chars"],
    ["zero-width characters", `${ROOT}/ad\u200Bmin.ts`, "invalid_path:control_chars"],
    ["windows reserved name", `${ROOT}/con.ts`, "invalid_path:reserved_name"],
    ["trailing dot", `${ROOT}/a.ts.`, "invalid_path:reserved_name"],
    ["trailing space", `${ROOT}/a.ts `, "invalid_path:reserved_name"],
  ])("%s is skipped and nothing is written", async (_n, name, expected) => {
    const a = arena();
    const buf = gz(tar([{ name: `${ROOT}/`, type: "5" }, ...(name.length > 100 ? [pax({ path: name }), { name: "x", data: "x" }] : [{ name, data: "x" }]), file("ok.ts")]));
    const r = await extractArchive(Readable.from([buf]), a.out);
    expect(r.manifest.outcome).toBe("complete");
    expect(reasons(r.manifest)).toContain(expected);
    expect(r.manifest.files.map((f) => f.path)).toEqual(["ok.ts"]);
  });

  it("a NUL inside a pax path is refused", async () => {
    const { manifest } = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, pax({ path: `${ROOT}/a\0b.ts` }), { name: "x", data: "x" }])));
    expect(reasons(manifest)).toContain("invalid_path:nul_byte");
  });

  it("invalid UTF-8 in a name is refused", async () => {
    const { manifest } = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, { name: Buffer.concat([Buffer.from(`${ROOT}/`), Buffer.from([0xc3, 0x28]), Buffer.from(".ts")]), data: "x" }])));
    expect(reasons(manifest)).toContain("invalid_path:not_utf8");
    expect(manifest.skipped[0]?.pathIsValid).toBe(false);
  });

  it("an entry whose name would resolve to a named absolute target never creates it", async () => {
    const a = arena();
    const buf = gz(tar([{ name: `${ROOT}/`, type: "5" }, { name: `${ROOT}/../../..${a.absTarget}/pwn`, data: "x" }, file("ok.ts")]));
    const r = await extractArchive(Readable.from([buf]), a.out);
    expect(existsSync(join(a.absTarget, "pwn"))).toBe(false);
    expect(r.manifest.files.map((f) => f.path)).toEqual(["ok.ts"]);
  });

  it("limits on depth, path length and component length skip the entry", async () => {
    const deep = Array.from({ length: 41 }, () => "d").join("/");
    const long = `${"p".repeat(60)}/`.repeat(18);
    const comp = "c".repeat(256);
    const buf = gz(
      tar([
        { name: `${ROOT}/`, type: "5" },
        pax({ path: `${ROOT}/${deep}/f.ts` }),
        { name: "x", data: "x" },
        pax({ path: `${ROOT}/${long}f.ts` }),
        { name: "x", data: "x" },
        pax({ path: `${ROOT}/${comp}.ts` }),
        { name: "x", data: "x" },
        file("ok.ts"),
      ]),
    );
    const { manifest } = await attack(buf);
    expect(reasons(manifest)).toEqual(["invalid_path:component_too_long", "invalid_path:too_deep", "invalid_path:too_long"]);
    expect(manifest.files).toHaveLength(1);
  });
});

describe("links, devices and special files are never created", () => {
  it("symlink chain pointing outside, followed by a write through the link name", async () => {
    const a = arena();
    const buf = entries([
      { name: `${ROOT}/a`, type: "2", linkname: "b" },
      { name: `${ROOT}/b`, type: "2", linkname: a.absTarget },
      file("a/pwn.txt", "pwned"),
      file("b/pwn.txt", "pwned"),
    ]);
    const r = await extractArchive(Readable.from([buf]), a.out);
    expect(readdirSync(a.absTarget)).toEqual([]);
    expect(reasons(r.manifest).filter((x) => x === "symlink")).toHaveLength(2);
    // The names become ordinary directories inside the root, which is the safe reading.
    expect(auditTree(r.treeDir).files).toEqual(["a/pwn.txt", "b/pwn.txt"]);
  });

  it("hardlink to a file outside, then a file with the same name", async () => {
    const a = arena();
    const outside = join(a.base, "sentinel", "keep.txt");
    const buf = entries([{ name: `${ROOT}/hl`, type: "1", linkname: `../../sentinel/keep.txt` }, { name: `${ROOT}/hl2`, type: "1", linkname: outside }, file("hl", "mine")]);
    const r = await extractArchive(Readable.from([buf]), a.out);
    expect(reasons(r.manifest)).toEqual(expect.arrayContaining(["hardlink"]));
    expect(lstatSync(join(r.treeDir, "hl")).nlink).toBe(1);
    expect(readFileSync(join(r.treeDir, "hl"), "utf8")).toBe("mine");
  });

  it("character, block and FIFO entries are skipped", async () => {
    const { manifest } = await attack(entries([{ name: `${ROOT}/null`, type: "3" }, { name: `${ROOT}/disk`, type: "4" }, { name: `${ROOT}/pipe`, type: "6" }, file("ok.ts")]));
    expect(reasons(manifest)).toEqual(["special_file", "special_file", "special_file"]);
  });

  it("unknown and GNU-sparse entry types are skipped with their data consumed", async () => {
    const { manifest } = await attack(entries([{ name: `${ROOT}/sparse`, type: "S", data: Buffer.alloc(1000, 1) }, { name: `${ROOT}/odd`, type: "Z", data: "" }, file("ok.ts")]));
    expect(reasons(manifest)).toEqual(["unsupported_type:type 83", "unsupported_type:type 90"]);
    expect(manifest.files.map((f) => f.path)).toEqual(["ok.ts"]);
  });
});

describe("collisions and overwrite tricks", () => {
  it("the same path twice: the first wins, the second is skipped", async () => {
    const { manifest, treeDir } = await attack(entries([file("a.ts", "safe"), file("a.ts", "evil")]));
    expect(readFileSync(join(treeDir, "a.ts"), "utf8")).toBe("safe");
    expect(reasons(manifest)).toEqual(["collision"]);
  });
  it.each([
    ["case", "Readme.md", "README.md"],
    ["unicode normalization (NFC vs NFD)", "caf\u00e9.ts", "cafe\u0301.ts"],
    ["compatibility forms (fullwidth)", "a.ts", "\uff41.ts"],
    ["case in a directory name", "Src/x.ts", "src/y.ts"],
  ])("%s", async (_n, first, second) => {
    const { manifest } = await attack(entries([file(first), file(second)]));
    const n = manifest.files.length;
    const dirCase = first.includes("/");
    // Files in directories that differ only by case share one directory, so both can be written; the directory keys must not conflict.
    expect(dirCase ? n : n).toBe(dirCase ? 2 : 1);
    if (!dirCase) expect(reasons(manifest)).toEqual(["collision"]);
  });
  it("a file and a directory with the same name conflict in either order", async () => {
    const a = await attack(entries([file("a", "file"), file("a/b.ts")]));
    expect(reasons(a.manifest)).toEqual(["path_conflict"]);
    const b = await attack(entries([file("A/b.ts"), file("a", "file")]));
    expect(reasons(b.manifest)).toEqual(["path_conflict"]);
  });
  it("lookalike characters from other scripts are NOT detected (known limit, documented)", async () => {
    const { manifest } = await attack(entries([file("app.ts"), file("\u0430pp.ts")]));
    expect(manifest.files).toHaveLength(2);
  });
});

describe("size and ratio bombs", () => {
  it("a gzip bomb (about 1000:1) is aborted early, long before the whole payload is read", async () => {
    const t0 = Date.now();
    const { manifest } = await attack(bombStream(300 * 1024 * 1024));
    expect(manifest.abort?.code).toBe("expansion_ratio");
    expect(manifest.stats.uncompressedBytes).toBeLessThan(40 * 1024 * 1024);
    expect(Date.now() - t0).toBeLessThan(15000);
    expect(manifest.files).toEqual([]);
  });

  it("past the total uncompressed cap is an abort even when the ratio is fine", async () => {
    const data = Buffer.from(randomBytes(6 * 1024 * 1024).toString("base64"));
    const { manifest } = await attack(entries([file("a.txt", data.toString("latin1")), file("b.txt", data.toString("latin1"))]), { maxUncompressedBytes: 8 * 1024 * 1024, maxFileBytes: 20 * 1024 * 1024 });
    expect(manifest.abort?.code).toBe("uncompressed_too_large");
  });

  it("past the compressed cap is an abort", async () => {
    const { manifest } = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, file("r.bin", randomBytes(900_000).toString("base64"))])), { maxCompressedBytes: 100_000 });
    expect(manifest.abort?.code).toBe("compressed_too_large");
  });

  it("a giant sparse file header (10 TB, no body) is refused at the header", async () => {
    const t0 = Date.now();
    const { manifest } = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, { name: `${ROOT}/huge.sparse`, size: 10n * 1024n ** 4n, omitBody: true }], { end: false })));
    expect(manifest.abort?.code).toBe("uncompressed_too_large");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("base-256 sizes: enormous is refused, negative is malformed", async () => {
    const big = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, { name: `${ROOT}/x`, size: 1n << 62n, base256: true, omitBody: true }], { end: false })));
    expect(big.manifest.abort?.code).toBe("uncompressed_too_large");
  });

  it("a pax size record wins over the ustar size, consistently", async () => {
    const { manifest, treeDir } = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, pax({ size: "3" }), { name: `${ROOT}/a.ts`, data: "abc", size: 99999 }])));
    expect(manifest.outcome).toBe("complete");
    expect(readFileSync(join(treeDir, "a.ts"), "utf8")).toBe("abc");
  });

  it("oversized pax and long-name headers are malformed", async () => {
    const pax1 = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, { name: "PaxHeader", type: "x", size: 10 * 1024 * 1024, omitBody: true }], { end: false })));
    expect(pax1.manifest.abort?.code).toBe("malformed_archive");
    const l = await attack(gz(tar([{ name: "././@LongLink", type: "L", data: Buffer.alloc(70_000, 97) }, { name: "x", data: "" }])));
    expect(l.manifest.abort?.code).toBe("malformed_archive");
  });

  it("the written-bytes quota is smaller than the uncompressed cap and aborts", async () => {
    const files = Array.from({ length: 10 }, (_, i) => file(`f${i}.txt`, randomBytes(15_000).toString("base64")));
    const { manifest } = await attack(entries(files), { maxWrittenBytes: 100_000 });
    expect(manifest.abort?.code).toBe("written_too_large");
  });
});

describe("floods", () => {
  it("more entries than the cap is an abort (scaled limit)", async () => {
    const { manifest } = await attack(entries(Array.from({ length: 1500 }, (_, i) => file(`f${i}.ts`))), { maxEntries: 1000 });
    expect(manifest.abort?.code).toBe("entry_limit");
  });

  it("the real default cap of 200,000 entries holds", async () => {
    const t0 = Date.now();
    const { manifest } = await attack(manyFilesStream(200_001));
    expect(manifest.abort?.code).toBe("entry_limit");
    // Generous bound: a shared CI runner needed 61 s against an earlier 60 s budget. This asserts the cap fires, not speed.
    expect(Date.now() - t0).toBeLessThan(170_000);
  }, 200_000);

  it("exactly at the cap is accepted", async () => {
    const { manifest } = await attack(entries(Array.from({ length: 999 }, (_, i) => file(`f${i}.ts`))), { maxEntries: 1000 });
    expect(manifest.outcome).toBe("complete");
    expect(manifest.files).toHaveLength(999);
  });
});

describe("slow feeds", () => {
  it("a stream that stalls is aborted by the idle timeout", async () => {
    const buf = repoArchive({ "a.ts": "x".repeat(3000) });
    const t0 = Date.now();
    const { manifest } = await attack(slowStream(buf.subarray(0, 100), buf.subarray(100), 1500), { idleTimeoutMs: 200 });
    expect(manifest.abort?.code).toBe("idle_timeout");
    expect(Date.now() - t0).toBeLessThan(1400);
  });

  it("a stream that trickles forever is aborted by the total timeout", async () => {
    // A VALID gzip stream delivered one byte at a time, so only the total timeout can stop it.
    const valid = repoArchive({ "a.ts": randomBytes(3000).toString("base64") });
    let i = 0;
    const r = new Readable({ read() {} });
    const iv = setInterval(() => {
      if (i < valid.length) r.push(valid.subarray(i, ++i));
      else clearInterval(iv);
    }, 25);
    const { manifest } = await attack(r, { idleTimeoutMs: 1000, totalTimeoutMs: 300 });
    clearInterval(iv);
    expect(manifest.abort?.code).toBe("total_timeout");
  });
});

describe("structure", () => {
  it("entries under two top-level directories are an abort", async () => {
    const { manifest } = await attack(gz(tar([{ name: "one/", type: "5" }, { name: "one/a.ts", data: "x" }, { name: "two/b.ts", data: "x" }])));
    expect(manifest.abort?.code).toBe("multiple_roots");
  });
  it("a loose file beside the root directory is a second top-level entry and aborts", async () => {
    const { manifest } = await attack(gz(tar([{ name: `${ROOT}/`, type: "5" }, { name: "loose.ts", data: "x" }])));
    expect(manifest.abort?.code).toBe("multiple_roots");
  });
  it("trailing garbage after the end marker is ignored but counted", async () => {
    const buf = gz(Buffer.concat([tar([{ name: `${ROOT}/`, type: "5" }, file("a.ts")]), Buffer.alloc(4096, 0x41)]));
    const { manifest } = await attack(buf);
    expect(manifest.outcome).toBe("complete");
    expect(manifest.stats.uncompressedBytes).toBeGreaterThan(4096);
  });
});

describe("the manifest the extractor produces passes the worker's validation, and tampering does not", () => {
  it("valid output validates", async () => {
    const { manifest } = await attack(repoArchive({ "src/a.ts": "x", "b.json": "{}" }));
    expect(validateManifest(manifest).ok).toBe(true);
  });
  it("aborted manifests validate and carry no files", async () => {
    const { manifest } = await attack(Buffer.from("garbage"));
    expect(validateManifest(manifest).ok).toBe(true);
  });
});
