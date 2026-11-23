/**
 * Secret-leak test: plant fake credentials in many places, extract, then scan EVERY sink for the raw values.
 * Sinks: every byte under the output directory (tree and manifest.json), the in-memory manifest, and anything
 * written to stdout, stderr or the console during the run.
 */
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { fake, privateKeyBodyLines, secretLines, secretValues } from "@system-dna/secrets/fixtures";
import { extractArchive } from "./extract.js";
import { gz, repoArchive, tar, tmp } from "./testkit.js";

function allBytes(dir: string): Buffer[] {
  const out: Buffer[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isDirectory()) out.push(...allBytes(p));
    else if (st.isFile()) out.push(readFileSync(p));
  }
  return out;
}

async function run(buf: Buffer) {
  const out = join(tmp("sd-leak-"), "out");
  const captured: string[] = [];
  const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void captured.push(a.map(String).join(" "))));
  const w1 = vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => (captured.push(String(c)), true));
  const w2 = vi.spyOn(process.stderr, "write").mockImplementation((c: unknown) => (captured.push(String(c)), true));
  let r;
  try {
    r = await extractArchive(Readable.from([buf]), out);
  } finally {
    for (const s of spies) s.mockRestore();
    w1.mockRestore();
    w2.mockRestore();
  }
  const sinks = [...allBytes(out).map((b) => b.toString("latin1")), JSON.stringify(r.manifest), ...captured];
  return { r, sinks, out };
}
const leaks = (sinks: string[], values: string[]) =>
  values.filter((v) => v.length > 0 && sinks.some((s) => s.includes(v))).map((v) => `${v} in sink ${sinks.findIndex((s) => s.includes(v))}: ${sinks[sinks.findIndex((s) => s.includes(v))]!.slice(Math.max(0, sinks[sinks.findIndex((s) => s.includes(v))]!.indexOf(v) - 40), sinks[sinks.findIndex((s) => s.includes(v))]!.indexOf(v) + 10)}`);

describe("no raw secret value reaches any sink", () => {
  const values = [...secretValues(), ...privateKeyBodyLines(), fake.privateKeyBlock().split("\n")[1]!];

  it("secrets in ordinary source, config, markdown, json and lock files", async () => {
    const lines = secretLines();
    const buf = repoArchive({
      "src/a.ts": lines.join("\n") + "\n",
      "src/b.ts": lines.map((l) => `// ${l}`).join("\r\n"),
      "README.md": "```\n" + lines.join("\n") + "\n```\n",
      "config.json": JSON.stringify({ k: lines }),
      // Lockfiles are exempt from the unlabelled high-entropy rule (integrity hashes), so that one shape is left out here. Known limit.
      "pnpm-lock.yaml": lines.filter((l) => !l.includes("const blob")).join("\n"),
      "key.ts": `const pem = \`${fake.privateKeyBlock()}\`;\n`,
      "trunc.txt": fake.truncatedPrivateKey(),
      "deep/er/c.ts": `\n\n${lines[3]}\n`,
    });
    const { r, sinks } = await run(buf);
    expect(r.manifest.outcome).toBe("complete");
    expect(leaks(sinks, values)).toEqual([]);
    expect(r.manifest.findings.length).toBeGreaterThan(10);
    for (const f of r.manifest.findings) expect(Object.keys(f).sort().every((k) => ["file", "type", "startLine", "endLine"].includes(k))).toBe(true);
  });

  it("credential files are excluded outright and their contents never appear", async () => {
    const buf = repoArchive({
      ".env": secretLines().join("\n"),
      ".env.production": secretLines().join("\n"),
      "id_rsa": fake.privateKeyBlock(),
      "certs/server.pem": fake.privateKeyBlock(),
      ".npmrc": `//registry.npmjs.org/:_authToken=${fake.npmToken()}`,
      ".aws/credentials": fake.awsSecretAssignment(),
      "src/ok.ts": "export const ok = 1;\n",
    });
    const { r, sinks } = await run(buf);
    expect(r.manifest.files.map((f) => f.path).sort()).toEqual([".npmrc", "src/ok.ts"]); // .npmrc is kept with its token redacted
    expect(leaks(sinks, values)).toEqual([]);
    expect(r.manifest.skipped.filter((s) => s.reason === "secret_file").length).toBeGreaterThanOrEqual(4);
  });

  it("secrets in UTF-16 and BOM-prefixed files", async () => {
    const line = fake.githubToken();
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`const t = "${line}";\n`, "utf16le")]);
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`const t = "${line}";\n`)]);
    const { sinks } = await run(repoArchive({ "u16.ts": u16, "bom.ts": bom }));
    expect(leaks(sinks, [line])).toEqual([]);
  });

  it("a secret on a very long single line (minified bundle)", async () => {
    const line = fake.stripeKey();
    const { sinks } = await run(repoArchive({ "min.js": `${"a=1;".repeat(20000)}var k="${line}";${"b=2;".repeat(20000)}` }));
    expect(leaks(sinks, [line])).toEqual([]);
  });

  it("a secret inside .gitmodules is redacted in what the extractor keeps", async () => {
    const url = fake.urlWithPassword();
    const { sinks } = await run(repoArchive({ ".gitmodules": `[submodule "x"]\n\tpath = x\n\turl = ${url}\n` }));
    expect(leaks(sinks, [url.match(/:\/\/[^:]+:([^@]+)@/)![1]!])).toEqual([]);
  });

  it("a secret placed in a file NAME does not reach the manifest paths", async () => {
    const tok = fake.githubToken();
    const { sinks, r } = await run(repoArchive({ [`src/${tok}.ts`]: "export {};\n", [`logs/${fake.awsAccessKey()}/x.ts`]: "export {};\n" }));
    expect(leaks(sinks, [tok, fake.awsAccessKey()]), JSON.stringify(r.manifest.files)).toEqual([]);
  });

  it("an archive that aborts after secrets were written leaves only redacted bytes behind", async () => {
    const lines = secretLines().join("\n");
    const buf = gz(tar([{ name: "o-r-1/", type: "5" }, { name: "o-r-1/a.ts", data: lines }, { name: "other/b.ts", data: lines }]));
    const { r, sinks } = await run(buf);
    expect(r.manifest.abort?.code).toBe("multiple_roots");
    expect(leaks(sinks, values)).toEqual([]);
  });

  it("an invalid path whose bytes hold a secret does not echo it", async () => {
    const tok = fake.githubToken();
    const buf = gz(tar([{ name: "o-r-1/", type: "5" }, { name: `o-r-1/../${tok}.ts`, data: "x" }, { name: "o-r-1/ok.ts", data: "x" }]));
    const { sinks } = await run(buf);
    expect(leaks(sinks, [tok])).toEqual([]);
  });
});
