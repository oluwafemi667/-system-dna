import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { FetchError, GithubFetcher, GithubRepoVerifier, checkBase } from "./fetcher.js";
import type { RepoSpec } from "./ports.js";

/** Every test talks to a server started here, on loopback. No real GitHub request is ever made. */
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => (s.closeAllConnections(), s.close(() => r())))));
});

interface Hit {
  path: string;
}
async function serve(handler: (req: IncomingMessage, res: ServerResponse, hits: Hit[]) => void): Promise<{ url: string; hits: Hit[] }> {
  const hits: Hit[] = [];
  const s = createServer((req, res) => {
    hits.push({ path: req.url ?? "" });
    handler(req, res, hits);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, hits };
}

const SHA = "a".repeat(40);
const spec: RepoSpec = { owner: "acme", repo: "demo", sha: SHA, repoId: 42 };
const ctl = () => new AbortController();
const fetcher = (url: string, o: ConstructorParameters<typeof GithubFetcher>[0] = {}) => new GithubFetcher({ baseUrl: url, unsafeAllowLoopbackHttp: true, ...o });

async function drain(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const c of stream) out.push(c as Buffer);
  return Buffer.concat(out);
}
async function failure<T>(p: Promise<T>): Promise<FetchError> {
  try {
    await p;
  } catch (e) {
    return e as FetchError;
  }
  throw new Error("expected a failure");
}

describe("streaming a pinned tarball", () => {
  it("streams the exact bytes and asks for exactly the pinned path", async () => {
    const body = randomBytes(300_000);
    const { url, hits } = await serve((_q, res) => {
      res.writeHead(200, { "content-length": body.length });
      res.end(body);
    });
    const a = await fetcher(url).fetch(spec, { signal: ctl().signal });
    const got = await drain(a.stream);
    expect(got.equals(body)).toBe(true);
    expect(a.bytes()).toBe(body.length);
    expect(hits).toEqual([{ path: `/acme/demo/tar.gz/${SHA}` }]);
  });

  it("refuses by declared size before reading a single byte", async () => {
    const { url } = await serve((_q, res) => {
      res.writeHead(200, { "content-length": 10_000 });
      res.end(Buffer.alloc(10_000));
    });
    const e = await failure(fetcher(url, { maxBytes: 100 }).fetch(spec, { signal: ctl().signal }));
    expect(e).toMatchObject({ code: "too_large", retryable: false });
  });

  it("refuses by actual size when the server sends no length (chunked) and stops reading", async () => {
    let written = 0;
    const { url } = await serve((_q, res) => {
      res.writeHead(200);
      const t = setInterval(() => {
        if (res.destroyed) return clearInterval(t);
        written += 100;
        res.write(Buffer.alloc(100));
      }, 5);
      res.on("close", () => clearInterval(t));
    });
    const a = await fetcher(url, { maxBytes: 450 }).fetch(spec, { signal: ctl().signal });
    const e = await failure(drain(a.stream));
    expect(e).toMatchObject({ code: "too_large", retryable: false });
    await new Promise((r) => setTimeout(r, 100));
    const after = written;
    await new Promise((r) => setTimeout(r, 100));
    expect(written).toBe(after); // the connection was torn down, the server is no longer being read
    expect(a.bytes()).toBeLessThanOrEqual(900);
  });

  it("a malformed content-length is treated as too large", async () => {
    const { url } = await serve((_q, res) => {
      res.writeHead(200);
      res.end("x");
    });
    // Node rejects a bad header itself, so emulate through fetchImpl.
    const impl = (async () => new Response("x", { status: 200, headers: { "content-length": "12abc" } })) as unknown as typeof fetch;
    const e = await failure(new GithubFetcher({ baseUrl: url, unsafeAllowLoopbackHttp: true, fetchImpl: impl }).fetch(spec, { signal: ctl().signal }));
    expect(e.code).toBe("too_large");
  });
});

describe("timeouts", () => {
  it("no response headers: connect timeout, retryable", async () => {
    const { url } = await serve(() => undefined);
    const e = await failure(fetcher(url, { connectTimeoutMs: 150 }).fetch(spec, { signal: ctl().signal }));
    expect(e).toMatchObject({ code: "timeout", retryable: true });
  });

  it("a stream that stalls is cut by the idle timeout", async () => {
    const { url } = await serve((_q, res) => {
      res.writeHead(200);
      res.write(Buffer.alloc(10));
    });
    const a = await fetcher(url, { idleTimeoutMs: 150 }).fetch(spec, { signal: ctl().signal });
    const e = await failure(drain(a.stream));
    expect(e).toMatchObject({ code: "idle_timeout", retryable: true });
  });

  it("a stream that trickles forever is cut by the total timeout", async () => {
    const { url } = await serve((_q, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write(Buffer.alloc(1)), 20);
      res.on("close", () => clearInterval(t));
    });
    const a = await fetcher(url, { totalTimeoutMs: 300, idleTimeoutMs: 5000 }).fetch(spec, { signal: ctl().signal });
    const t0 = Date.now();
    const e = await failure(drain(a.stream));
    expect(e).toMatchObject({ code: "timeout", retryable: true });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("the caller can abort before and during the download", async () => {
    const { url, hits } = await serve((_q, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write(Buffer.alloc(1)), 20);
      res.on("close", () => clearInterval(t));
    });
    const pre = ctl();
    pre.abort();
    expect((await failure(fetcher(url).fetch(spec, { signal: pre.signal }))).code).toBe("aborted");
    expect(hits).toHaveLength(0);
    const mid = ctl();
    const a = await fetcher(url, { idleTimeoutMs: 5000 }).fetch(spec, { signal: mid.signal });
    setTimeout(() => mid.abort(), 100);
    expect(await failure(drain(a.stream))).toMatchObject({ code: "aborted", retryable: false });
  });
});

describe("redirects", () => {
  it("refuses a redirect to another origin and never contacts it", async () => {
    const other = await serve((_q, res) => {
      res.writeHead(200);
      res.end("should never be fetched");
    });
    const { url } = await serve((_q, res) => {
      res.writeHead(302, { location: `${other.url}/acme/demo/tar.gz/${SHA}` });
      res.end();
    });
    const e = await failure(fetcher(url).fetch(spec, { signal: ctl().signal }));
    expect(e).toMatchObject({ code: "redirect_refused", retryable: false });
    expect(other.hits).toHaveLength(0);
  });

  it("refuses an https to http downgrade style redirect and a redirect with no location", async () => {
    const { url } = await serve((req, res) => {
      if (req.url?.includes("nolocation")) {
        res.writeHead(302);
        return res.end();
      }
      res.writeHead(302, { location: "https://evil.example/x" });
      res.end();
    });
    expect((await failure(fetcher(url).fetch(spec, { signal: ctl().signal }))).code).toBe("redirect_refused");
    expect((await failure(fetcher(url).fetch({ ...spec, repo: "nolocation" }, { signal: ctl().signal }))).code).toBe("redirect_refused");
  });

  it("follows a same-origin redirect, but only a few times", async () => {
    const body = Buffer.from("tarball");
    const { url, hits } = await serve((req, res) => {
      if (req.url === "/moved") {
        res.writeHead(200);
        return res.end(body);
      }
      if (req.url?.includes("/loop/") || req.url === "/loop2") {
        res.writeHead(302, { location: "/loop2" });
        return res.end();
      }
      res.writeHead(301, { location: "/moved" });
      res.end();
    });
    const a = await fetcher(url).fetch(spec, { signal: ctl().signal });
    expect((await drain(a.stream)).equals(body)).toBe(true);
    expect(hits.map((h) => h.path)).toEqual([`/acme/demo/tar.gz/${SHA}`, "/moved"]);
    const e = await failure(fetcher(url, { maxRedirects: 2 }).fetch({ ...spec, repo: "loop" }, { signal: ctl().signal }));
    expect(e.code).toBe("redirect_refused");
  });
});

describe("only an immutable pinned commit is accepted", () => {
  it.each([
    ["a branch", "main"],
    ["HEAD", "HEAD"],
    ["a tag", "v1.2.3"],
    ["a short sha", "abc1234"],
    ["an uppercase sha", "A".repeat(40)],
    ["a sha with a suffix", `${SHA}^`],
    ["a ref path", "refs/heads/main"],
    ["a traversal", "../../etc/passwd"],
    ["an empty ref", ""],
    ["a 41 char sha", "a".repeat(41)],
    ["a 39 char sha", "a".repeat(39)],
    ["a query smuggle", `${SHA}?x=1`],
  ])("refuses %s without any network request", async (_n, sha) => {
    const { url, hits } = await serve((_q, res) => res.end());
    const e = await failure(fetcher(url).fetch({ ...spec, sha }, { signal: ctl().signal }));
    expect(e).toMatchObject({ code: "bad_ref", retryable: false });
    expect(hits).toHaveLength(0);
  });

  it.each([
    ["owner traversal", { owner: "../..", repo: "demo" }],
    ["owner with a slash", { owner: "a/b", repo: "demo" }],
    ["owner with a dot", { owner: "a.b", repo: "demo" }],
    ["repo dot", { owner: "acme", repo: "." }],
    ["repo dotdot", { owner: "acme", repo: ".." }],
    ["repo with a slash", { owner: "acme", repo: "a/b" }],
    ["repo with a query", { owner: "acme", repo: "a?b" }],
    ["repo with a space", { owner: "acme", repo: "a b" }],
    ["empty owner", { owner: "", repo: "demo" }],
  ])("refuses %s", async (_n, part) => {
    const { url, hits } = await serve((_q, res) => res.end());
    const e = await failure(fetcher(url).fetch({ ...spec, ...part }, { signal: ctl().signal }));
    expect(e).toMatchObject({ code: "bad_repo", retryable: false });
    expect(hits).toHaveLength(0);
  });

  it("refuses a bad repo id", async () => {
    const { url } = await serve((_q, res) => res.end());
    expect((await failure(fetcher(url).fetch({ ...spec, repoId: 0 }, { signal: ctl().signal }))).code).toBe("bad_repo");
    expect((await failure(fetcher(url).fetch({ ...spec, repoId: 1.5 }, { signal: ctl().signal }))).code).toBe("bad_repo");
  });
});

describe("HTTP status handling", () => {
  it.each([
    [404, false],
    [403, false],
    [401, false],
    [429, true],
    [500, true],
    [503, true],
  ])("status %i is an http_error with retryable=%s", async (status, retryable) => {
    const { url } = await serve((_q, res) => {
      res.writeHead(status);
      res.end("nope");
    });
    expect(await failure(fetcher(url).fetch(spec, { signal: ctl().signal }))).toMatchObject({ code: "http_error", retryable });
  });
  it("a connection refused is a retryable network error", async () => {
    const { url } = await serve((_q, res) => res.end());
    const dead = url.replace(/:\d+$/, ":1");
    expect(await failure(fetcher(dead).fetch(spec, { signal: ctl().signal }))).toMatchObject({ code: "network_error", retryable: true });
  });
});

describe("transport policy", () => {
  it("requires https, except loopback http that is explicitly allowed", () => {
    expect(() => checkBase("http://example.com", true)).toThrow(/https is required/);
    expect(() => checkBase("http://127.0.0.1:9", false)).toThrow(/https is required/);
    expect(() => checkBase("ftp://127.0.0.1", true)).toThrow();
    expect(() => checkBase("not a url", true)).toThrow();
    expect(() => new GithubFetcher({ baseUrl: "http://codeload.github.com" })).toThrow(/https is required/);
    expect(checkBase("https://codeload.github.com", false).hostname).toBe("codeload.github.com");
    expect(checkBase("http://127.0.0.1:9", true).port).toBe("9");
  });
  it("defaults to codeload over https", () => {
    expect(() => new GithubFetcher()).not.toThrow();
  });
});

describe("repository verifier (L6), against a local API double", () => {
  const api = (repoId: number, commitSha: string, commitStatus = 200) =>
    serve((req, res) => {
      res.writeHead(req.url?.includes("/commits/") ? commitStatus : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.url?.includes("/commits/") ? { sha: commitSha } : { id: repoId }));
    });
  const verifier = (url: string, o = {}) => new GithubRepoVerifier({ apiBaseUrl: url, unsafeAllowLoopbackHttp: true, ...o });

  it("accepts a matching repo id and commit", async () => {
    const { url, hits } = await api(42, SHA);
    await verifier(url).verify(spec, { signal: ctl().signal });
    expect(hits.map((h) => h.path)).toEqual(["/repos/acme/demo", `/repos/acme/demo/commits/${SHA}`]);
  });
  it("refuses when the name now belongs to a different repository id (rename or transfer)", async () => {
    const { url } = await api(7, SHA);
    expect(await failure(verifier(url).verify(spec, { signal: ctl().signal }))).toMatchObject({ code: "repo_mismatch", retryable: false });
  });
  it("refuses when the commit is not on this repository", async () => {
    const { url } = await api(42, "b".repeat(40));
    expect((await failure(verifier(url).verify(spec, { signal: ctl().signal }))).code).toBe("repo_mismatch");
    const missing = await api(42, SHA, 404);
    expect(await failure(verifier(missing.url).verify(spec, { signal: ctl().signal }))).toMatchObject({ code: "http_error", retryable: false });
  });
  it("does not follow redirects and caps the response size", async () => {
    const redirect = await serve((_q, res) => {
      res.writeHead(302, { location: "/elsewhere" });
      res.end();
    });
    expect((await failure(verifier(redirect.url).verify(spec, { signal: ctl().signal }))).code).toBe("redirect_refused");
    const big = await serve((_q, res) => {
      res.writeHead(200);
      res.end(Buffer.alloc(2 * 1024 * 1024, 0x20));
    });
    expect((await failure(verifier(big.url).verify(spec, { signal: ctl().signal }))).code).toBe("too_large");
  });
  it("times out on a silent server and validates the spec first", async () => {
    const silent = await serve(() => undefined);
    expect(await failure(verifier(silent.url, { timeoutMs: 150 }).verify(spec, { signal: ctl().signal }))).toMatchObject({ code: "timeout", retryable: true });
    expect((await failure(verifier(silent.url).verify({ ...spec, sha: "main" }, { signal: ctl().signal }))).code).toBe("bad_ref");
    expect(silent.hits.length).toBe(1);
  });
});
