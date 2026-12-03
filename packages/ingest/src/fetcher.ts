/**
 * Public-GitHub tarball fetcher. It hands raw compressed bytes to the extractor and nothing else.
 *
 *  - Only a lowercase 40-hex commit sha is accepted. Branches, tags, short shas, `HEAD` and anything with path
 *    characters are refused before any request is made, so the content can never move under a pinned job.
 *  - Redirects are followed only within the same origin (scheme, host and port), a few times at most. A redirect
 *    anywhere else is refused.
 *  - Hard caps on bytes (declared and actual), total time, idle time and time to first byte.
 *  - Streaming only. Nothing is buffered beyond one chunk and nothing is written to disk.
 *  - HTTPS only, except loopback HTTP when the caller opts in explicitly (tests).
 */
import { Readable, Transform } from "node:stream";
import type { FetchedArchive, Fetcher, RepoSpec, RepoVerifier } from "./ports.js";

export type FetchErrorCode =
  | "bad_ref"
  | "bad_repo"
  | "insecure_base"
  | "too_large"
  | "timeout"
  | "idle_timeout"
  | "http_error"
  | "redirect_refused"
  | "network_error"
  | "aborted"
  | "repo_mismatch";

export class FetchError extends Error {
  constructor(
    public readonly code: FetchErrorCode,
    public readonly retryable: boolean,
    message: string = code,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;

export function validateSpec(spec: RepoSpec): void {
  if (!OWNER.test(spec.owner)) throw new FetchError("bad_repo", false, "invalid owner");
  if (!REPO.test(spec.repo) || spec.repo === "." || spec.repo === "..") throw new FetchError("bad_repo", false, "invalid repo");
  if (!SHA.test(spec.sha)) throw new FetchError("bad_ref", false, "only a full lowercase 40-hex commit sha is accepted");
  if (!Number.isSafeInteger(spec.repoId) || spec.repoId <= 0) throw new FetchError("bad_repo", false, "invalid repo id");
}

export interface GithubFetcherOptions {
  baseUrl?: string;
  /** Compressed bytes cap. Default 250 MB, the extractor's own compressed cap. */
  maxBytes?: number;
  totalTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** Time until response headers arrive. */
  connectTimeoutMs?: number;
  maxRedirects?: number;
  /** Tests only: permit plain HTTP to a loopback address. */
  unsafeAllowLoopbackHttp?: boolean;
  fetchImpl?: typeof fetch;
}

const DEFAULTS = {
  baseUrl: "https://codeload.github.com",
  maxBytes: 250 * 1024 * 1024,
  totalTimeoutMs: 180_000,
  idleTimeoutMs: 30_000,
  connectTimeoutMs: 30_000,
  maxRedirects: 3,
};

export function checkBase(baseUrl: string, allowLoopbackHttp: boolean): URL {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new FetchError("insecure_base", false, "invalid base url");
  }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && loopback && allowLoopbackHttp) return u;
  throw new FetchError("insecure_base", false, "https is required");
}

function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
}

function classifyStatus(status: number): FetchError {
  const retryable = status === 429 || status >= 500 || status === 408;
  return new FetchError("http_error", retryable, `unexpected HTTP status ${status}`);
}

/** Follows same-origin redirects only. Returns the final response; the body is not read. */
async function request(
  impl: typeof fetch,
  start: URL,
  base: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  maxRedirects: number,
): Promise<Response> {
  let url = start;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await impl(url, { method: "GET", headers, redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!loc) throw new FetchError("redirect_refused", false, "redirect without a location");
      let next: URL;
      try {
        next = new URL(loc, url);
      } catch {
        throw new FetchError("redirect_refused", false, "invalid redirect location");
      }
      if (!sameOrigin(next, base)) throw new FetchError("redirect_refused", false, "redirect to another origin refused");
      url = next;
      continue;
    }
    return res;
  }
  throw new FetchError("redirect_refused", false, "too many redirects");
}

function wrapNetwork(e: unknown, signal: AbortSignal, timeoutFlag: { hit: boolean }): FetchError {
  if (e instanceof FetchError) return e;
  if (timeoutFlag.hit) return new FetchError("timeout", true, "request timed out");
  if (signal.aborted) return new FetchError("aborted", false, "aborted by caller");
  return new FetchError("network_error", true, "network error");
}

export class GithubFetcher implements Fetcher {
  private readonly o: Required<Omit<GithubFetcherOptions, "fetchImpl">> & { fetchImpl: typeof fetch };
  private readonly base: URL;

  constructor(options: GithubFetcherOptions = {}) {
    this.o = {
      baseUrl: options.baseUrl ?? DEFAULTS.baseUrl,
      maxBytes: options.maxBytes ?? DEFAULTS.maxBytes,
      totalTimeoutMs: options.totalTimeoutMs ?? DEFAULTS.totalTimeoutMs,
      idleTimeoutMs: options.idleTimeoutMs ?? DEFAULTS.idleTimeoutMs,
      connectTimeoutMs: options.connectTimeoutMs ?? DEFAULTS.connectTimeoutMs,
      maxRedirects: options.maxRedirects ?? DEFAULTS.maxRedirects,
      unsafeAllowLoopbackHttp: options.unsafeAllowLoopbackHttp ?? false,
      fetchImpl: options.fetchImpl ?? fetch,
    };
    this.base = checkBase(this.o.baseUrl, this.o.unsafeAllowLoopbackHttp);
  }

  async fetch(spec: RepoSpec, opts: { signal: AbortSignal }): Promise<FetchedArchive> {
    validateSpec(spec);
    const url = new URL(`/${spec.owner}/${spec.repo}/tar.gz/${spec.sha}`, this.base);
    const ctl = new AbortController();
    const flag = { hit: false };
    const onAbort = (): void => ctl.abort();
    if (opts.signal.aborted) throw new FetchError("aborted", false, "aborted by caller");
    opts.signal.addEventListener("abort", onAbort, { once: true });
    const total = setTimeout(() => {
      flag.hit = true;
      ctl.abort();
    }, this.o.totalTimeoutMs);
    const connect = setTimeout(() => {
      flag.hit = true;
      ctl.abort();
    }, this.o.connectTimeoutMs);
    const cleanup = (): void => {
      clearTimeout(total);
      clearTimeout(connect);
      opts.signal.removeEventListener("abort", onAbort);
    };

    let res: Response;
    try {
      res = await request(this.o.fetchImpl, url, this.base, { accept: "application/x-gzip, application/octet-stream", "user-agent": "system-dna-ingest" }, ctl.signal, this.o.maxRedirects);
    } catch (e) {
      cleanup();
      throw wrapNetwork(e, opts.signal, flag);
    }
    clearTimeout(connect);

    if (res.status !== 200 || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      cleanup();
      throw classifyStatus(res.status);
    }
    const declared = res.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > this.o.maxBytes)) {
      await res.body.cancel().catch(() => undefined);
      cleanup();
      throw new FetchError("too_large", false, "declared size exceeds the cap");
    }

    let received = 0;
    let idle: NodeJS.Timeout | undefined;
    const armIdle = (target: Transform): void => {
      clearTimeout(idle);
      idle = setTimeout(() => target.destroy(new FetchError("idle_timeout", true, "no data received")), this.o.idleTimeoutMs);
    };
    const counter = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        received += chunk.length;
        if (received > this.o.maxBytes) {
          cb(new FetchError("too_large", false, "download exceeded the cap"));
          return;
        }
        armIdle(counter);
        cb(null, chunk);
      },
      flush: (cb) => cb(),
    });
    const finish = (): void => {
      clearTimeout(idle);
      cleanup();
    };
    counter.once("close", () => {
      finish();
      ctl.abort();
    });
    armIdle(counter);
    const source = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>);
    source.once("error", (e) => counter.destroy(wrapNetwork(e, opts.signal, flag)));
    // The total timeout, or the caller aborting, tears down BOTH ends with a typed error. Destroying only the source
    // would leave the consumer waiting forever for an end that never comes.
    ctl.signal.addEventListener(
      "abort",
      () => {
        source.destroy();
        counter.destroy(flag.hit ? new FetchError("timeout", true, "download timed out") : new FetchError("aborted", false, "aborted by caller"));
      },
      { once: true },
    );
    source.pipe(counter);
    return { stream: counter, bytes: () => received };
  }
}

export interface GithubVerifierOptions {
  apiBaseUrl?: string;
  timeoutMs?: number;
  unsafeAllowLoopbackHttp?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * L6: confirms, before fetching, that `owner/repo` currently has the bound numeric id and that the pinned commit
 * exists on it. Catches renames, transfers and a repository name reused by someone else. Public API, no token.
 */
export class GithubRepoVerifier implements RepoVerifier {
  private readonly base: URL;
  private readonly timeoutMs: number;
  private readonly impl: typeof fetch;

  constructor(options: GithubVerifierOptions = {}) {
    this.base = checkBase(options.apiBaseUrl ?? "https://api.github.com", options.unsafeAllowLoopbackHttp ?? false);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.impl = options.fetchImpl ?? fetch;
  }

  private async getJson(path: string, signal: AbortSignal): Promise<{ status: number; json: unknown }> {
    const ctl = new AbortController();
    const flag = { hit: false };
    const t = setTimeout(() => {
      flag.hit = true;
      ctl.abort();
    }, this.timeoutMs);
    const onAbort = (): void => ctl.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await request(this.impl, new URL(path, this.base), this.base, { accept: "application/vnd.github+json", "user-agent": "system-dna-ingest" }, ctl.signal, 0);
      const text = await readCapped(res, 1024 * 1024);
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json };
    } catch (e) {
      throw wrapNetwork(e, signal, flag);
    } finally {
      clearTimeout(t);
      signal.removeEventListener("abort", onAbort);
    }
  }

  async verify(spec: RepoSpec, opts: { signal: AbortSignal }): Promise<void> {
    validateSpec(spec);
    const repo = await this.getJson(`/repos/${spec.owner}/${spec.repo}`, opts.signal);
    if (repo.status !== 200) throw classifyStatus(repo.status);
    const id = (repo.json as { id?: unknown } | null)?.id;
    if (id !== spec.repoId) throw new FetchError("repo_mismatch", false, "repository id does not match the project binding");
    const commit = await this.getJson(`/repos/${spec.owner}/${spec.repo}/commits/${spec.sha}`, opts.signal);
    if (commit.status !== 200) throw classifyStatus(commit.status);
    if ((commit.json as { sha?: unknown } | null)?.sha !== spec.sha) throw new FetchError("repo_mismatch", false, "commit sha not found on this repository");
  }
}

async function readCapped(res: Response, cap: number): Promise<string> {
  if (!res.body) return "";
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>)) {
    n += (c as Buffer).length;
    if (n > cap) throw new FetchError("too_large", false, "response too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
