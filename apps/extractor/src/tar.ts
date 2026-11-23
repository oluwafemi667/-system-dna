/**
 * A streaming tar reader written for hostile input. It never touches the file system and never decides what
 * is safe to write: it parses headers, enforces framing, and hands entries to a handler.
 *
 * Supports ustar, GNU long names (L, K) and pax headers (x, g). Everything else is reported as an entry
 * with its type so the handler can skip it. Sizes use octal or GNU base-256; negative or unsafe sizes are
 * rejected here.
 */
export class TarError extends Error {
  constructor(
    public readonly code: "malformed_archive" | "uncompressed_too_large",
    public readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

export interface TarEntry {
  /** Name bytes after applying ustar prefix, GNU long name and pax `path`. Not validated. */
  nameBytes: Buffer;
  /** One-character type flag. */
  type: string;
  size: number;
}

export interface TarHandler {
  /** Called once per real entry. Return true to receive its data through `data`, false to have it discarded. */
  entry(e: TarEntry): boolean;
  data(chunk: Buffer): void;
  entryEnd(): void;
}

const BLOCK = 512;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function cstr(buf: Buffer): Buffer {
  const i = buf.indexOf(0);
  return i < 0 ? buf : buf.subarray(0, i);
}

export function parseNumber(buf: Buffer, field: string): number {
  if ((buf[0] ?? 0) & 0x80) {
    if (buf[0] === 0xff) throw new TarError("malformed_archive", `negative ${field}`);
    let v = BigInt((buf[0] ?? 0) & 0x7f);
    for (let i = 1; i < buf.length; i++) v = (v << 8n) | BigInt(buf[i] ?? 0);
    if (v > MAX_SAFE) throw new TarError("uncompressed_too_large", `${field} is larger than any supported archive`);
    return Number(v);
  }
  const s = cstr(buf).toString("latin1").trim();
  if (s === "") return 0;
  if (!/^[0-7]+$/.test(s)) throw new TarError("malformed_archive", `${field} is not octal`);
  const v = BigInt(`0o${s}`);
  if (v > MAX_SAFE) throw new TarError("uncompressed_too_large", `${field} is larger than any supported archive`);
  return Number(v);
}

function checksumOk(h: Buffer): boolean {
  const stored = parseNumber(h.subarray(148, 156), "checksum");
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : (h[i] ?? 0);
    unsigned += b;
    signed += b > 127 ? b - 256 : b;
  }
  return stored === unsigned || stored === signed;
}

function parsePax(data: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let pos = 0;
  while (pos < data.length) {
    const sp = data.indexOf(0x20, pos);
    if (sp < 0) throw new TarError("malformed_archive", "bad pax record");
    const lenStr = data.subarray(pos, sp).toString("latin1");
    if (!/^\d{1,7}$/.test(lenStr)) throw new TarError("malformed_archive", "bad pax length");
    const len = Number(lenStr);
    if (len < sp - pos + 3 || pos + len > data.length || data[pos + len - 1] !== 0x0a) throw new TarError("malformed_archive", "bad pax record bounds");
    const rec = data.subarray(sp + 1, pos + len - 1);
    const eq = rec.indexOf(0x3d);
    if (eq < 0) throw new TarError("malformed_archive", "pax record without =");
    out.set(rec.subarray(0, eq).toString("utf8"), rec.subarray(eq + 1));
    pos += len;
  }
  return out;
}

type State = "header" | "meta" | "data" | "pad" | "done";

export class TarReader {
  private state: State = "header";
  private hdr = Buffer.alloc(BLOCK);
  private hdrFill = 0;
  private remaining = 0;
  private pad = 0;
  private metaType = "";
  private metaChunks: Buffer[] = [];
  private zeroBlocks = 0;
  private pendingName: Buffer | null = null;
  private pendingSize: number | null = null;
  /** Bytes consumed from the stream, headers and padding included. */
  consumed = 0;

  constructor(
    private readonly handler: TarHandler,
    private readonly maxMetaBytes: number,
    private readonly maxTotalBytes: number,
  ) {}

  push(chunk: Buffer): void {
    let pos = 0;
    while (pos < chunk.length) {
      switch (this.state) {
        case "done":
          // Trailing bytes after the end marker are ignored, but they were already counted by the caller.
          return;
        case "header": {
          const take = Math.min(BLOCK - this.hdrFill, chunk.length - pos);
          chunk.copy(this.hdr, this.hdrFill, pos, pos + take);
          this.hdrFill += take;
          pos += take;
          this.consumed += take;
          if (this.hdrFill === BLOCK) {
            this.hdrFill = 0;
            this.onHeader();
          }
          break;
        }
        case "meta":
        case "data": {
          const take = Math.min(this.remaining, chunk.length - pos);
          const slice = chunk.subarray(pos, pos + take);
          pos += take;
          this.consumed += take;
          this.remaining -= take;
          if (this.state === "meta") this.metaChunks.push(slice);
          else if (this.collecting) this.handler.data(slice);
          if (this.remaining === 0) this.finishBody();
          break;
        }
        case "pad": {
          const take = Math.min(this.pad, chunk.length - pos);
          pos += take;
          this.consumed += take;
          this.pad -= take;
          if (this.pad === 0) this.state = "header";
          break;
        }
      }
    }
  }

  /** Call when the stream has ended. Throws if the archive stopped in the middle of something or had no end marker. */
  finish(): void {
    if (this.state === "done") return;
    if (this.state === "header" && this.hdrFill === 0 && this.zeroBlocks > 0) return;
    throw new TarError("malformed_archive", this.state === "header" && this.hdrFill === 0 ? "archive ends without an end marker (truncated)" : `archive ends inside ${this.state}`);
  }

  private beginBody(size: number, isMeta: boolean): void {
    this.pad = (BLOCK - (size % BLOCK)) % BLOCK;
    this.remaining = size;
    this.state = isMeta ? "meta" : "data";
    this.collecting = !isMeta;
    if (size === 0) this.finishBody();
  }

  private finishBody(): void {
    if (this.state === "meta") {
      const data = Buffer.concat(this.metaChunks);
      this.metaChunks = [];
      this.applyMeta(this.metaType, data);
    } else if (this.collecting) {
      this.handler.entryEnd();
    }
    this.state = this.pad > 0 ? "pad" : "header";
  }

  private applyMeta(type: string, data: Buffer): void {
    if (type === "L") this.pendingName = Buffer.from(cstr(data));
    else if (type === "x") {
      const p = parsePax(data);
      const path = p.get("path");
      if (path) this.pendingName = Buffer.from(path);
      const size = p.get("size");
      if (size) {
        const s = size.toString("latin1");
        if (!/^\d{1,16}$/.test(s)) throw new TarError("malformed_archive", "bad pax size");
        this.pendingSize = Number(s);
      }
    }
    // 'g' (global pax) and 'K' (GNU long link name) carry nothing we use.
  }

  private onHeader(): void {
    const h = this.hdr;
    if (h.every((b) => b === 0)) {
      this.zeroBlocks++;
      if (this.zeroBlocks >= 2) {
        this.state = "done";
      }
      return;
    }
    if (this.zeroBlocks > 0) throw new TarError("malformed_archive", "data after an end-of-archive block");
    if (!checksumOk(h)) throw new TarError("malformed_archive", "header checksum mismatch");

    const type = String.fromCharCode(h[156] === 0 ? 0x30 : (h[156] ?? 0x30));
    let size = parseNumber(h.subarray(124, 136), "size");

    if (type === "x" || type === "g" || type === "L" || type === "K") {
      if (size > this.maxMetaBytes) throw new TarError("malformed_archive", `${type} header of ${size} bytes is too large`);
      this.metaType = type;
      this.metaChunks = [];
      this.beginBody(size, true);
      return;
    }

    let name = cstr(h.subarray(0, 100));
    const magic = h.subarray(257, 262).toString("latin1");
    if (magic === "ustar") {
      const prefix = cstr(h.subarray(345, 500));
      if (prefix.length > 0) name = Buffer.concat([prefix, Buffer.from("/"), name]);
    }
    if (this.pendingName) name = this.pendingName;
    if (this.pendingSize !== null) size = this.pendingSize;
    this.pendingName = null;
    this.pendingSize = null;

    if (this.consumed + size > this.maxTotalBytes) throw new TarError("uncompressed_too_large", `entry declares ${size} bytes, past the total cap`);
    const wantData = this.handler.entry({ nameBytes: name, type, size });
    // Entries without file data (directories, links, devices) carry no body even when a size field is set.
    const hasBody = type === "0" || type === "7" || (type !== "5" && type !== "1" && type !== "2" && type !== "3" && type !== "4" && type !== "6");
    if (!hasBody) return;
    // Skipped entries still have to be consumed so the next header lines up. Their bytes are counted but not kept.
    if (!wantData) this.beginDiscard(size);
    else this.beginBody(size, false);
  }

  private beginDiscard(size: number): void {
    this.pad = (BLOCK - (size % BLOCK)) % BLOCK;
    this.remaining = size;
    this.state = "data";
    this.collecting = false;
    if (size === 0) this.finishBody();
  }

  private collecting = false;
}
