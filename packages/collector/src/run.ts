/**
 * Runs the extractor bundle inside the sandbox launcher and reports a typed result. The scratch tmpfs holds RAM,
 * so it is ALWAYS unmounted: automatically when there is no usable output, and through `release()` (idempotent) when
 * the manifest must be read first. `extractAndCollect` does this in a finally block.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { Readable } from "node:stream";
import { promisify } from "node:util";
import { z } from "zod";
import { DEFAULT_LIMITS, type Limits } from "@system-dna/extractor";
import { collectOutput, type AbortedOutput, type CollectOptions, type Snapshot } from "./collect.js";
import { CollectError } from "./errors.js";

const execFileP = promisify(execFile);

export interface LauncherConfig {
  /** Absolute path of apps/extractor/sandbox/launch.sh (or its installed copy, e.g. /opt/sd/sandbox/launch.sh). */
  launchPath: string;
  /** Directory holding the bundle. Bound read-only into the sandbox. Must NOT be under /tmp (the sandbox mounts over it). */
  payloadDir: string;
  /** File name of the bundle inside payloadDir. Default `sd-extract.mjs`. */
  bundleName?: string;
  /** Absolute path of node. Default process.execPath. */
  nodePath?: string;
  memMb?: number;
  pids?: number;
  cpuSeconds?: number;
  /** Wall-clock limit enforced by the launcher, in seconds. Default 180. */
  timeoutSec?: number;
  /** Scratch tmpfs size in MiB. Default 1100. */
  outMb?: number;
}

export interface RunOptions {
  archive: Readable;
  /** A worker-owned directory that exists and is NOT under /tmp. One job directory is created inside it. */
  workDir: string;
  /** Limits can only be stricter than the defaults. Passed to the extractor and used when validating its output. */
  limits?: Partial<Limits>;
  launcher: LauncherConfig;
  /** Extra margin beyond the launcher timeout before the outer watchdog kills it, in ms. Default 15000. */
  outerMarginMs?: number;
}

export type RunKind = "complete" | "aborted" | "internal_error" | "timeout" | "setup_failed" | "unexpected";

const StatusLine = z
  .object({
    ok: z.boolean(),
    code: z.string().max(40).optional(),
    files: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    findings: z.number().int().nonnegative(),
    compressedBytes: z.number().int().nonnegative(),
    uncompressedBytes: z.number().int().nonnegative(),
  })
  .strict();
export type ExtractorStatus = z.infer<typeof StatusLine>;

export interface RunResult {
  kind: RunKind;
  exitCode: number | null;
  /** The extractor's one-line status. Untrusted until `collectOutput` validates the manifest. */
  status?: ExtractorStatus | undefined;
  /** Short, escaped, length-capped stderr tail for logs. Never parsed. */
  stderrTail: string;
  jobDir: string;
  /** The directory holding manifest.json and tree/. Valid only until `release()`. */
  outDir: string;
  limits: Limits;
  /** Unmount the scratch tmpfs. Idempotent. Returns true when nothing is left mounted. */
  release(): Promise<boolean>;
}

const MAX_CAPTURE = 64 * 1024;

function mapExit(code: number | null, timedOut: boolean): RunKind {
  if (timedOut) return "timeout";
  switch (code) {
    case 0:
      return "complete";
    case 3:
      return "aborted";
    case 4:
      return "internal_error";
    case 124:
      return "timeout";
    case 125:
      return "setup_failed";
    default:
      return "unexpected";
  }
}

function isMounted(path: string): boolean {
  try {
    const real = realpathSync(path);
    return (existsSync("/proc/self/mountinfo") ? readMountPoints() : []).includes(real);
  } catch {
    return false;
  }
}
function readMountPoints(): string[] {
  // mountinfo field 5 is the mount point, with spaces escaped as \040.
  const text = readTextSafe("/proc/self/mountinfo");
  return text
    .split("\n")
    .map((l) => l.split(" ")[4])
    .filter((x): x is string => !!x)
    .map((x) => x.replace(/\\040/g, " "));
}
function readTextSafe(p: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

async function unmount(outDir: string): Promise<boolean> {
  if (!isMounted(outDir)) return true;
  for (const args of [[outDir], ["-l", outDir]]) {
    try {
      await execFileP("umount", args, { timeout: 15000 });
    } catch {
      /* try the lazy form next */
    }
    if (!isMounted(outDir)) return true;
  }
  return false;
}

function validateConfig(o: RunOptions): void {
  const l = o.launcher;
  for (const [name, p] of [["workDir", o.workDir], ["launchPath", l.launchPath], ["payloadDir", l.payloadDir]] as const) {
    if (!isAbsolute(p)) throw new CollectError("outdir_invalid", `${name} must be absolute`);
  }
  const real = (p: string): string => realpathSync(p);
  const under = (p: string, root: string): boolean => p === root || p.startsWith(root + "/");
  if (under(real(l.payloadDir), "/tmp") || under(real(o.workDir), "/tmp")) throw new CollectError("outdir_invalid", "workDir and payloadDir must not be under /tmp (the sandbox mounts over it)");
  if (!lstatSync(o.workDir).isDirectory()) throw new CollectError("outdir_invalid", "workDir is not a directory");
}

/**
 * Run one extraction. Never throws for sandbox outcomes (they are typed in `kind`). It throws only for invalid
 * configuration, and in that case nothing was mounted.
 */
export async function runExtraction(options: RunOptions): Promise<RunResult> {
  validateConfig(options);
  const l = options.launcher;
  const limits = { ...DEFAULT_LIMITS, ...options.limits } as Limits;
  // Limits may only tighten. The extractor enforces this too; refusing here gives a clear error earlier.
  for (const k of Object.keys(DEFAULT_LIMITS) as Array<keyof Limits>) {
    if (limits[k] > DEFAULT_LIMITS[k]) throw new CollectError("outdir_invalid", `limit ${k} may not exceed the default`);
  }
  const jobDir = mkdtempSync(join(realpathSync(options.workDir), "job-"));
  const outDir = join(jobDir, "out");
  mkdirSync(outDir);

  const node = l.nodePath ?? process.execPath;
  const nodeRoot = dirname(dirname(node));
  const bundle = join(l.payloadDir, l.bundleName ?? "sd-extract.mjs");
  const args = [
    "--out", outDir,
    "--out-mb", String(l.outMb ?? 1100),
    "--mem-mb", String(l.memMb ?? 2048),
    "--pids", String(l.pids ?? 64),
    "--cpu-seconds", String(l.cpuSeconds ?? 120),
    "--timeout", String(l.timeoutSec ?? 180),
    "--ro-bind", l.payloadDir,
    ...(nodeRoot === "/usr" || nodeRoot === "/" ? [] : ["--ro-bind", nodeRoot]),
    "--", node, bundle, "--out", "/out", "--limits-json", JSON.stringify(options.limits ?? {}),
  ];

  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let exitCode: number | null = null;
  let spawnFailed = false;
  await new Promise<void>((done) => {
    // Scrubbed environment: only PATH, so the launcher can find util-linux. No credentials reach the child.
    const child = spawn(l.launchPath, args, { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" }, detached: true });
    const killTree = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const watchdog = setTimeout(
      () => {
        timedOut = true;
        killTree();
      },
      ((l.timeoutSec ?? 180) * 1000) + (options.outerMarginMs ?? 15000),
    );
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString("utf8");
    });
    child.on("error", () => {
      spawnFailed = true;
      clearTimeout(watchdog);
      done();
    });
    child.on("close", (code) => {
      clearTimeout(watchdog);
      exitCode = code;
      done();
    });
    child.stdin.on("error", () => undefined); // the sandbox may exit before reading everything (limits, timeouts)
    options.archive.on("error", () => {
      child.stdin.destroy();
    });
    options.archive.pipe(child.stdin);
  });

  let status: ExtractorStatus | undefined;
  const line = stdout.trim().split("\n").pop() ?? "";
  if (line) {
    try {
      const p = StatusLine.safeParse(JSON.parse(line));
      if (p.success) status = p.data;
    } catch {
      /* untrusted output that is not JSON is simply ignored */
    }
  }
  let kind: RunKind = spawnFailed ? "setup_failed" : mapExit(exitCode, timedOut);
  // A claimed success without a valid status line is not a success.
  if (kind === "complete" && !status?.ok) kind = "unexpected";
  if (kind === "aborted" && status?.ok) kind = "unexpected";

  let released: Promise<boolean> | undefined;
  const release = (): Promise<boolean> => (released ??= unmount(outDir));
  // Runs with no usable output free the scratch space immediately. "complete" and "aborted" both leave a manifest
  // the caller must read, so for those the caller (or extractAndCollect) must call release().
  if (kind !== "complete" && kind !== "aborted") await release();

  return {
    kind,
    exitCode,
    status,
    stderrTail: JSON.stringify(stderr.slice(-400)).slice(1, -1),
    jobDir,
    outDir,
    limits,
    release,
  };
}

export type ExtractionOutcome =
  | { kind: "complete"; run: RunResult; snapshot: Snapshot }
  | { kind: "aborted"; run: RunResult; aborted: AbortedOutput }
  | { kind: Exclude<RunKind, "complete" | "aborted">; run: RunResult }
  | { kind: "untrusted_output"; run: RunResult; error: CollectError };

/**
 * Run, collect and validate, hand the validated snapshot to `use` while the scratch is still mounted, then ALWAYS
 * unmount (also when `use` throws). `unmounted` reports whether the unmount succeeded.
 */
export async function extractAndCollect<T>(
  options: RunOptions & { collect?: CollectOptions },
  use: (snapshot: Snapshot, run: RunResult) => Promise<T> | T,
): Promise<{ outcome: ExtractionOutcome; value?: T; unmounted: boolean }> {
  const run = await runExtraction(options);
  try {
    if (run.kind === "complete" || run.kind === "aborted") {
      let collected: Snapshot | AbortedOutput;
      try {
        collected = collectOutput(run.outDir, { limits: run.limits, ...options.collect });
      } catch (e) {
        if (e instanceof CollectError) return { outcome: { kind: "untrusted_output", run, error: e }, unmounted: await run.release() };
        throw e;
      }
      if (collected.outcome === "aborted") return { outcome: { kind: "aborted", run, aborted: collected }, unmounted: await run.release() };
      if (run.kind === "aborted") return { outcome: { kind: "untrusted_output", run, error: new CollectError("manifest_invalid", "exit code says aborted, manifest says complete") }, unmounted: await run.release() };
      const value = await use(collected, run);
      return { outcome: { kind: "complete", run, snapshot: collected }, value, unmounted: await run.release() };
    }
    return { outcome: { kind: run.kind, run } as ExtractionOutcome, unmounted: await run.release() };
  } finally {
    await run.release();
  }
}
