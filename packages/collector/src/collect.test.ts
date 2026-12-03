import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "@system-dna/extractor";
import { fake } from "@system-dna/secrets/fixtures";
import { collectOutput } from "./collect.js";
import { CollectError, type CollectErrorCode } from "./errors.js";

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

interface Fx {
  out: string;
  base: string;
  manifest: Record<string, unknown> & { files: Array<Record<string, unknown>>; stats: Record<string, number> };
}
/** Build a well-formed extractor output by hand, then let each test corrupt it. */
function fixture(files: Record<string, string> = { "src/a.ts": "export const a = 1;\n", "package.json": "{}\n" }): Fx {
  const base = mkdtempSync(join(tmpdir(), "sd-col-"));
  made.push(base);
  const out = join(base, "out");
  mkdirSync(join(out, "tree"), { recursive: true });
  let total = 0;
  const list: Array<Record<string, unknown>> = [];
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(out, "tree", p)), { recursive: true });
    writeFileSync(join(out, "tree", p), c);
    total += Buffer.byteLength(c);
    list.push({ path: p, size: Buffer.byteLength(c), sha256: sha(c), language: p.endsWith(".json") ? "json" : "typescript", redacted: false, reencoded: false });
  }
  const manifest = {
    version: 1,
    outcome: "complete",
    limits: { ...DEFAULT_LIMITS },
    stats: { compressedBytes: 1000, uncompressedBytes: 5000, entries: list.length + 1, bytesWritten: total },
    files: list,
    skipped: [],
    findings: [],
  };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest));
  return { out, base, manifest: manifest as Fx["manifest"] };
}
const save = (fx: Fx): void => writeFileSync(join(fx.out, "manifest.json"), JSON.stringify(fx.manifest));
function code(fn: () => unknown): CollectErrorCode | "no error" {
  try {
    fn();
    return "no error";
  } catch (e) {
    if (e instanceof CollectError) return e.code;
    throw e;
  }
}

describe("a faithful output is accepted", () => {
  it("returns a validated snapshot and can read and materialize files", () => {
    const fx = fixture();
    const s = collectOutput(fx.out);
    if (s.outcome !== "complete") throw new Error("expected complete");
    expect(s.files.map((f) => f.path).sort()).toEqual(["package.json", "src/a.ts"]);
    expect(s.readFile("src/a.ts").toString()).toBe("export const a = 1;\n");
    expect(s.quarantined).toEqual([]);
    const dest = join(fx.base, "dest");
    s.materialize(dest);
    expect(readFileSync(join(dest, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(code(() => s.materialize(dest))).toBe("dest_invalid");
  });
  it("an aborted manifest is reported as aborted and its tree is never read", () => {
    const fx = fixture();
    fx.manifest.outcome = "aborted";
    fx.manifest.abort = { code: "expansion_ratio", detail: "x" };
    fx.manifest.files = [];
    fx.manifest.stats.bytesWritten = 0;
    save(fx);
    writeFileSync(join(fx.out, "tree", "evil"), "ignored");
    const r = collectOutput(fx.out);
    expect(r.outcome).toBe("aborted");
  });
});

describe("tampered output is rejected", () => {
  it("an extra file the manifest does not list", () => {
    const fx = fixture();
    writeFileSync(join(fx.out, "tree", "extra.ts"), "x");
    expect(code(() => collectOutput(fx.out))).toBe("file_unlisted");
  });
  it("a listed file that is missing", () => {
    const fx = fixture();
    rmSync(join(fx.out, "tree", "src", "a.ts"));
    expect(code(() => collectOutput(fx.out))).toBe("file_missing");
  });
  it("a size lie", () => {
    const fx = fixture();
    writeFileSync(join(fx.out, "tree", "src", "a.ts"), "export const a = 1;\n// longer than declared\n");
    expect(code(() => collectOutput(fx.out))).toBe("size_mismatch");
  });
  it("a hash lie with the right size", () => {
    const fx = fixture();
    writeFileSync(join(fx.out, "tree", "src", "a.ts"), "export const a = 2;\n");
    expect(code(() => collectOutput(fx.out))).toBe("hash_mismatch");
  });
  it("a symbolic link planted in the tree", () => {
    const fx = fixture();
    symlinkSync("/etc/hostname", join(fx.out, "tree", "link.ts"));
    expect(code(() => collectOutput(fx.out))).toBe("tree_invalid");
  });
  it("a symbolic link planted in place of a listed file", () => {
    const fx = fixture();
    writeFileSync(join(fx.base, "outside.ts"), "export const a = 1;\n");
    rmSync(join(fx.out, "tree", "src", "a.ts"));
    symlinkSync(join(fx.base, "outside.ts"), join(fx.out, "tree", "src", "a.ts"));
    expect(code(() => collectOutput(fx.out))).toBe("tree_invalid");
  });
  it("a hard link to a file outside the tree", () => {
    const fx = fixture();
    writeFileSync(join(fx.base, "secret.txt"), "outside");
    linkSync(join(fx.base, "secret.txt"), join(fx.out, "tree", "hl.ts"));
    expect(code(() => collectOutput(fx.out))).toBe("tree_invalid");
  });
  it("a listed file that has a second hard link", () => {
    const fx = fixture();
    linkSync(join(fx.out, "tree", "package.json"), join(fx.base, "alias"));
    expect(code(() => collectOutput(fx.out))).toBe("tree_invalid");
  });
  it("a FIFO in the tree", () => {
    const fx = fixture();
    execFileSync("mkfifo", [join(fx.out, "tree", "pipe")]);
    expect(code(() => collectOutput(fx.out))).toBe("tree_invalid");
  });
  it("the tree directory replaced by a symbolic link", () => {
    const fx = fixture();
    const elsewhere = join(fx.base, "elsewhere");
    mkdirSync(elsewhere);
    rmSync(join(fx.out, "tree"), { recursive: true });
    symlinkSync(elsewhere, join(fx.out, "tree"));
    expect(code(() => collectOutput(fx.out))).toBe("tree_invalid");
  });
  it("an oversized manifest is refused before parsing", () => {
    const fx = fixture();
    expect(code(() => collectOutput(fx.out, { maxManifestBytes: 100 }))).toBe("manifest_too_large");
  });
  it("a manifest that is not JSON", () => {
    const fx = fixture();
    writeFileSync(join(fx.out, "manifest.json"), "{not json");
    expect(code(() => collectOutput(fx.out))).toBe("manifest_invalid");
  });
  it("unknown manifest keys, at the top level and inside a file entry", () => {
    const a = fixture();
    a.manifest.extra = true;
    save(a);
    expect(code(() => collectOutput(a.out))).toBe("manifest_invalid");
    const b = fixture();
    b.manifest.files[0]!.mode = 0o777;
    save(b);
    expect(code(() => collectOutput(b.out))).toBe("manifest_invalid");
  });
  it.each(["../escape.ts", "/etc/passwd", "a/../../b.ts", "a\\b.ts", "con.ts"])("a manifest path that tries to escape: %s", (p) => {
    const fx = fixture();
    fx.manifest.files[0]!.path = p;
    save(fx);
    expect(code(() => collectOutput(fx.out))).toBe("manifest_invalid");
  });
  it("a manifest that claims looser limits than the caller enforces", () => {
    const fx = fixture();
    (fx.manifest.limits as Record<string, number>).maxEntries = DEFAULT_LIMITS.maxEntries * 10;
    save(fx);
    expect(code(() => collectOutput(fx.out))).toBe("manifest_invalid");
  });
  it("a manifest whose sizes do not add up", () => {
    const fx = fixture();
    fx.manifest.stats.bytesWritten += 5;
    save(fx);
    expect(code(() => collectOutput(fx.out))).toBe("manifest_invalid");
  });
  it("an unexpected entry beside the manifest and the tree", () => {
    const fx = fixture();
    writeFileSync(join(fx.out, "notes.txt"), "x");
    expect(code(() => collectOutput(fx.out))).toBe("unexpected_entry");
  });
  it("a missing manifest, and a symlinked manifest", () => {
    const a = fixture();
    rmSync(join(a.out, "manifest.json"));
    expect(code(() => collectOutput(a.out))).toBe("manifest_invalid");
    const b = fixture();
    writeFileSync(join(b.base, "m.json"), readFileSync(join(b.out, "manifest.json")));
    rmSync(join(b.out, "manifest.json"));
    symlinkSync(join(b.base, "m.json"), join(b.out, "manifest.json"));
    expect(code(() => collectOutput(b.out))).toBe("manifest_invalid");
  });
  it("an output directory that is a symbolic link or does not exist", () => {
    const fx = fixture();
    symlinkSync(fx.out, join(fx.base, "outlink"));
    expect(code(() => collectOutput(join(fx.base, "outlink")))).toBe("outdir_invalid");
    expect(code(() => collectOutput(join(fx.base, "nope")))).toBe("outdir_invalid");
  });
});

describe("second secret scan", () => {
  it("quarantines a file that still holds a secret, records no value, and withholds the content", () => {
    const token = fake.githubToken();
    const fx = fixture({ "src/a.ts": `export const a = 1;\nconst k = "${token}";\n`, "src/b.ts": "export const b = 2;\n" });
    const s = collectOutput(fx.out);
    if (s.outcome !== "complete") throw new Error("expected complete");
    expect(s.quarantined).toHaveLength(1);
    expect(s.quarantined[0]).toMatchObject({ file: "src/a.ts", type: "github_token", startLine: 2 });
    expect(JSON.stringify(s.quarantined)).not.toContain(token);
    expect(s.files.find((f) => f.path === "src/a.ts")?.quarantined).toBe(true);
    expect(code(() => s.readFile("src/a.ts"))).toBe("quarantined");
    expect(s.readFile("src/b.ts").toString()).toContain("b = 2");
    const dest = join(fx.base, "dest");
    s.materialize(dest);
    expect(() => readFileSync(join(dest, "src", "a.ts"))).toThrow();
  });
  it("already redacted content is not flagged again", () => {
    const fx = fixture({ "src/a.ts": 'const k = "[REDACTED:github_token]";\n' });
    const s = collectOutput(fx.out);
    if (s.outcome !== "complete") throw new Error("expected complete");
    expect(s.quarantined).toEqual([]);
  });
});
