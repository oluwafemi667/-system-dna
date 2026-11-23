// Isolation matrix. Runs the probe unconfined (baseline, to prove the probes can see what they claim to block)
// and then inside apps/extractor/sandbox/launch.sh, and asserts the confined results.
//
//   node infra/isolation/matrix.mjs [--node /path/to/node] [--external host:port,...] [--json out.json]
//
// Must run as root (the launcher creates namespaces). It touches only temp dirs and loopback.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const launch = process.argv.includes("--launch") ? process.argv[process.argv.indexOf("--launch") + 1] : path.resolve(here, "../../apps/extractor/sandbox/launch.sh");
const probe = path.join(here, "probe.mjs");
const arg = (n, d = "") => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const NODE = fs.realpathSync(arg("node", process.execPath));
const NODE_ROOT = path.dirname(path.dirname(NODE)); // e.g. /opt/node22
const EXTERNAL = arg("external", "1.1.1.1:443,8.8.8.8:53,[2606:4700:4700::1111]:443,169.254.169.254:80,[fdaa::3]:53");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "sd-iso-"));
const canaryFile = path.join(work, "host-secret.txt");
fs.writeFileSync(canaryFile, "HOST-SECRET-CANARY");
const canaryEnv = "SD_CANARY_TOKEN";
process.env[canaryEnv] = "env-canary-value";
const unixPath = path.join(work, "control.sock");

const results = [];
const check = (id, description, pass, evidence) => results.push({ id, description, pass: Boolean(pass), evidence });

// Control listeners in the host namespace. A confined process must not reach either.
const onConn = (s) => {
  s.on("error", () => {});
  s.end("hi");
};
const tcp = net.createServer(onConn);
await new Promise((r) => tcp.listen(0, "127.0.0.1", r));
const tcpPort = tcp.address().port;
const sock = net.createServer(onConn);
await new Promise((r) => sock.listen(unixPath, r));
const control = `127.0.0.1:${tcpPort}`;

const exec = (cmd, args, { timeoutMs = 60000 } = {}) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let so = "";
    let se = "";
    c.stdout.on("data", (d) => (so += d));
    c.stderr.on("data", (d) => (se += d));
    const timer = setTimeout(() => c.kill("SIGKILL"), timeoutMs);
    c.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout: so, stderr: se, ms: Date.now() - t0 });
    });
  });
const json = (r) => {
  try {
    return JSON.parse(r.stdout.trim().split("\n").pop());
  } catch {
    return null;
  }
};
const confined = (probeArgs, opts = {}) => {
  const out = fs.mkdtempSync(path.join(work, "out-"));
  const o = ["--out", out, "--ro-bind", NODE_ROOT, "--ro-bind", here, ...(opts.launch ?? []), "--", NODE, path.join(here, "probe.mjs"), ...probeArgs];
  return exec(launch, o, { timeoutMs: opts.timeoutMs ?? 90000 }).then((r) => ({ ...r, out }));
};
const umountAll = () => {
  for (const d of fs.readdirSync(work)) if (d.startsWith("out-")) spawnSync("umount", ["-l", path.join(work, d)]);
};

// ---- Baseline: the probes must see what they claim to block, or a pass means nothing.
const base = json(await exec(NODE, [probe, "network", "--tcp", control, "--unix", unixPath]));
check("baseline-control-tcp", "Unconfined probe CAN reach the host loopback control listener (probe is sensitive)", base?.tcp?.[control] === "connected", base?.tcp);
check("baseline-control-unix", "Unconfined probe CAN reach the host unix control socket", base?.unix === "connected", base?.unix);
const baseExt = json(await exec(NODE, [probe, "network", "--tcp", EXTERNAL]));
const extReachable = Object.entries(baseExt?.tcp ?? {}).filter(([, v]) => v === "connected").map(([k]) => k);
const baseFs = json(await exec(NODE, [probe, "fs", "--canary-file", canaryFile, "--canary-env", canaryEnv]));
check("baseline-canary-file", "Unconfined probe CAN read the host canary file", baseFs?.canaryFile === "readable", baseFs?.canaryFile);

// ---- Confined runs.
const ro = await confined(["identity"]);
const id = json(ro);
const zero = (v) => typeof v === "string" && /^0+$/.test(v);
check("id-unprivileged", "Runs as uid/gid 61234 with no supplementary groups", id?.uid === 61234 && id?.gid === 61234 && id?.groups === "", { uid: id?.uid, gid: id?.gid, groups: id?.groups });
check("id-no-caps", "Effective, permitted, bounding and ambient capability sets are empty", id && [id.capEff, id.capPrm, id.capBnd, id.capAmb].every(zero), { eff: id?.capEff, prm: id?.capPrm, bnd: id?.capBnd, amb: id?.capAmb });
check("id-nnp", "no_new_privs is set", id?.noNewPrivs === "1", id?.noNewPrivs);
check("id-seccomp", "A seccomp filter is active (mode 2)", id?.seccomp === "2", id?.seccomp);
check("id-setuid", "setuid(0) is refused", String(id?.setuidRoot).startsWith("error:EPERM"), id?.setuidRoot);
const cgroupLine = ro.stderr.split("\n").find((l) => l.startsWith("sandbox: cgroup=")) ?? "sandbox: cgroup=unknown";

const rn = await confined(["network", "--tcp", `${control},${EXTERNAL}`, "--unix", unixPath]);
const n = json(rn);
check("net-no-interfaces", "No network interface other than loopback exists", n && n.interfaces.every((i) => i === "lo"), n?.interfaces);
check("net-control-tcp", "Cannot reach the host loopback control listener", n && n.tcp[control] !== "connected", n?.tcp?.[control]);
check("net-external", "Cannot connect to any external or private-network target", n && Object.values(n.tcp).every((v) => v !== "connected"), n?.tcp);
check("net-unix", "Cannot reach the host unix control socket", n && n.unix !== "connected", n?.unix);
check("net-dns", "DNS does not resolve", n && String(n.dns).startsWith("error:"), n?.dns);
check("net-listen", "Cannot open an inet socket at all (seccomp second lock)", n && String(n.listenAnyAddress).startsWith("error:"), n?.listenAnyAddress);

const rf = await confined(["fs", "--canary-file", canaryFile, "--canary-env", canaryEnv]);
const f = json(rf);
const allowedRoot = new Set(["bin", "dev", "lib", "lib64", "opt", "out", "proc", "sbin", "tmp", "usr", ...fs.readdirSync(path.dirname(NODE_ROOT)).length ? [path.basename(path.dirname(NODE_ROOT))] : [], "home"]);
check("fs-root-minimal", "Root holds only the minimal bound directories", f && f.rootEntries.every((e) => allowedRoot.has(e)), f?.rootEntries);
const expectedHome = [NODE_ROOT, here].filter((p) => p.startsWith("/home/")).map((p) => p.split("/")[2]);
check("fs-home-only-binds", "/home exists only as the path to a bound directory", f && (f.homeEntries === undefined || (Array.isArray(f.homeEntries) ? f.homeEntries.every((e) => expectedHome.includes(e)) : true)), f?.homeEntries);
check("fs-host-hidden", "/root /var /mnt /sys /run /etc are not visible", f && f.hostPathsVisible.length === 0, f?.hostPathsVisible);
check("fs-canary", "The host canary file cannot be read", f && String(f.canaryFile).startsWith("error:ENOENT"), f?.canaryFile);
check("fs-env-scrubbed", "The caller's environment (including a canary secret) is not passed on", f && !f.canaryEnvInOwnEnv && f.envKeys.every((k) => ["PATH", "HOME", "LANG", "NODE_OPTIONS"].includes(k)), f?.envKeys);
check("fs-parent-hidden", "The launcher's environment cannot be read through /proc", f && f.parentEnviron !== "LEAKED", f?.parentEnviron);
check("fs-pid-ns", "Only the confined process is visible in /proc", f && f.procPids.length === 1, f?.procPids);
check("fs-readonly-root", "Root, /usr and /etc are not writable", f && f.rootReadonly && f.writes["/usr"] !== "written" && f.writes["/etc"] !== "written", f?.writes);
check("fs-writable-scratch", "/out and /tmp are writable (the sandbox is usable)", f && f.writes["/out"] === "written" && f.writes["/tmp"] === "written", f?.writes);

const re = json(await confined(["escape"]));
check("escape-tools", "mount, unshare --net, chroot and mknod all fail", re && ["mount", "unshareNet", "chroot", "mknod"].every((k) => re[k].status !== 0), re);

const rb = json(await confined(["forkbomb", "--pids", "16"], { launch: ["--pids", "16"] }));
check("res-pids", "Process creation stops at the process limit", rb && rb.failedAt && rb.started < 16, rb);

const rd = json(await confined(["disk", "--max-mb", "200"], { launch: ["--out-mb", "32"] }));
check("res-disk", "Writes stop at the scratch quota with ENOSPC", rd && rd.result === "error:ENOSPC" && rd.writtenMb <= 32, rd);

const rm = await confined(["memory", "--max-mb", "3000"], { launch: ["--mem-mb", "256"] });
const rmj = json(rm);
const finishedUnlimited = rmj?.result === "completed-without-limit";
check("res-memory", "Allocating far past the memory limit is stopped (killed or refused)", !finishedUnlimited && (rm.code !== 0 || rm.signal), { code: rm.code, signal: rm.signal, cgroup: cgroupLine });

const rc = await confined(["cpu"], { launch: ["--cpu-seconds", "3"] });
check("res-cpu", "CPU time limit stops a spinning process", !String(rc.stdout).includes("spun-30s") && rc.code !== 0 && rc.ms < 20000, { code: rc.code, ms: rc.ms });

const rh = await confined(["hang"], { launch: ["--timeout", "4"] });
await new Promise((r) => setTimeout(r, 1500));
const leftover = fs
  .readdirSync("/proc")
  .filter((d) => /^\d+$/.test(d))
  .filter((d) => {
    try {
      return fs.readFileSync(`/proc/${d}/cmdline`, "utf8").includes("probe.mjs") && fs.readFileSync(`/proc/${d}/cmdline`, "utf8").includes("hang");
    } catch {
      return false;
    }
  })
  .join(",");
check("res-timeout", "Wall-clock timeout kills a hung process (exit 124) and leaves nothing behind", rh.code === 124 && leftover === "", { code: rh.code, ms: rh.ms, leftover });
const mounts = fs.readFileSync("/proc/mounts", "utf8").split("\n").filter((l) => l.includes("sd-root")).length;
check("cleanup-mounts", "No sandbox root mounts are left in the host namespace", mounts === 0, mounts);

umountAll();
tcp.close();
sock.close();
fs.rmSync(work, { recursive: true, force: true });

const failed = results.filter((r) => !r.pass);
const report = {
  kind: "local-namespaces",
  note: "Local run under util-linux namespaces. This is NOT the Fly gate. See infra/isolation/fly-test.sh.",
  host: { kernel: os.release(), node: process.version, nodeBinary: NODE },
  cgroup: cgroupLine.replace("sandbox: cgroup=", ""),
  externalReachableFromBaseline: extReachable,
  results,
  passed: results.length - failed.length,
  failed: failed.length,
};
const jsonOut = arg("json");
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id}  ${r.description}${r.pass ? "" : `\n      evidence: ${JSON.stringify(r.evidence)}`}`);
console.log(`\n${report.passed}/${results.length} passed. cgroup: ${report.cgroup}. External targets reachable from the unconfined baseline: ${extReachable.length ? extReachable.join(", ") : "none (external probes are not informative on this host)"}`);
process.exit(failed.length ? 1 : 0);
