import { randomBytes } from "node:crypto";
/** Test support: builds tar archives byte by byte, including malformed and hostile ones. Not part of the build. */
import { mkdtempSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import { createGzip, gzipSync } from "node:zlib";

export interface RawEntry {
  name: string | Buffer;
  /** Type flag character. Default "0". */
  type?: string;
  data?: Buffer | string;
  linkname?: string;
  /** Override the size written in the header (to lie about the body). */
  size?: number | bigint;
  /** Write the size as GNU base-256 instead of octal. */
  base256?: boolean;
  badChecksum?: boolean;
  /** Put this in the ustar prefix field and leave `name` as the short part. */
  prefix?: string;
  /** Do not write the body even though the header declares one. */
  omitBody?: boolean;
}

const pad = (n: number): number => (512 - (n % 512)) % 512;

export function header(e: RawEntry): Buffer {
  const h = Buffer.alloc(512);
  const nameBytes = typeof e.name === "string" ? Buffer.from(e.name) : e.name;
  nameBytes.copy(h, 0, 0, Math.min(100, nameBytes.length));
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  const body = typeof e.data === "string" ? Buffer.from(e.data) : (e.data ?? Buffer.alloc(0));
  const size = e.size ?? body.length;
  if (e.base256) {
    h[124] = 0x80;
    let v = BigInt(size);
    for (let i = 135; i > 124; i--) {
      h[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    h[124] = (h[124] ?? 0) | 0x80;
  } else h.write(`${BigInt(size).toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write(e.type ?? "0", 156);
  if (e.linkname) h.write(e.linkname, 157, 100);
  h.write("ustar\0", 257);
  h.write("00", 263);
  if (e.prefix) h.write(e.prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${(e.badChecksum ? sum + 1 : sum).toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}

export function tar(entries: RawEntry[], opts: { end?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    parts.push(header(e));
    if (e.omitBody) continue;
    const body = typeof e.data === "string" ? Buffer.from(e.data) : (e.data ?? Buffer.alloc(0));
    const t = e.type ?? "0";
    if (t === "0" || t === "x" || t === "g" || t === "L" || t === "K" || t === "7" || t === "S") {
      parts.push(body, Buffer.alloc(pad(body.length)));
    }
  }
  if (opts.end !== false) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export function pax(records: Record<string, string>, type: "x" | "g" = "x"): RawEntry {
  let body = "";
  for (const [k, v] of Object.entries(records)) {
    const rest = ` ${k}=${v}\n`;
    let len = rest.length + 1;
    while (String(len).length + rest.length !== len) len = String(len).length + rest.length;
    body += `${len}${rest}`;
  }
  return { name: "PaxHeader", type, data: body };
}

export const gz = (b: Buffer): Buffer => gzipSync(b, { level: 6 });

/** A GitHub-style archive: pax global header, then everything under one root directory. */
export function repoArchive(files: Record<string, string | Buffer>, root = "owner-repo-0123abc"): Buffer {
  const entries: RawEntry[] = [pax({ comment: "0123456789abcdef0123456789abcdef01234567" }, "g"), { name: `${root}/`, type: "5" }];
  for (const [p, data] of Object.entries(files)) entries.push({ name: `${root}/${p}`, data });
  return gz(tar(entries));
}

/** Stream a gzip-compressed tar holding one big file of repeated bytes, without building it in memory. */
export function bombStream(bytes: number, name = "owner-repo-0123abc/big.bin", fill = 0): Readable {
  const gen = async function* () {
    yield header({ name, size: bytes });
    const chunk = Buffer.alloc(1024 * 1024, fill);
    let left = bytes;
    while (left > 0) {
      const n = Math.min(left, chunk.length);
      yield n === chunk.length ? chunk : chunk.subarray(0, n);
      left -= n;
    }
    yield Buffer.alloc(pad(bytes) + 1024);
  };
  return Readable.from(gen()).pipe(createGzip({ level: 9 }));
}

/** Stream a tar with `count` tiny files. */
export function manyFilesStream(count: number, root = "owner-repo-0123abc"): Readable {
  const gen = async function* () {
    for (let i = 0; i < count; i++) {
      yield header({ name: `${root}/d${i % 100}/${randomBytes(12).toString("hex")}-${i}.ts`, data: "" });
      if (i % 5000 === 0) await new Promise((r) => setImmediate(r));
    }
    yield Buffer.alloc(1024);
  };
  return Readable.from(gen()).pipe(createGzip({ level: 1 }));
}

/** A stream that sends `first`, then waits `stallMs` before sending anything else. */
export function slowStream(first: Buffer, rest: Buffer, stallMs: number): Readable {
  const r = new Readable({ read() {} });
  r.push(first);
  setTimeout(() => {
    r.push(rest);
    r.push(null);
  }, stallMs);
  return r;
}

export function tmp(prefix = "sd-ex-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** Walk the output tree and fail loudly if anything other than plain files and directories is there. */
export function auditTree(root: string): { files: string[]; dirs: string[] } {
  const files: string[] = [];
  const dirs: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`symlink in output: ${full}`);
      if (st.isDirectory()) {
        dirs.push(full.slice(root.length + 1));
        if (!realpathSync(full).startsWith(root + sep)) throw new Error(`directory outside root: ${full}`);
        walk(full);
      } else if (st.isFile()) {
        if (!realpathSync(full).startsWith(root + sep)) throw new Error(`file outside root: ${full}`);
        if ((st.mode & 0o111) !== 0) throw new Error(`executable bit set: ${full}`);
        files.push(full.slice(root.length + 1));
      } else throw new Error(`special file in output: ${full}`);
    }
  };
  walk(root);
  return { files: files.sort(), dirs: dirs.sort() };
}

export const read = (root: string, rel: string): string => readFileSync(join(root, rel), "utf8");
