// Runs INSIDE the context under test (unconfined for the baseline, sandboxed for the real run) and prints one JSON object.
// Usage: node probe.mjs <mode> [--tcp host:port,...] [--unix path] [--canary-file path] [--canary-env NAME] [--pids N]
// Uses only node: built-ins, so it runs in a root that holds nothing but /usr and the node binary.
import { spawnSync, spawn } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";

const [mode, ...rest] = process.argv.slice(2);
const opt = (name, d = "") => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : d;
};
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const code = (e) => (e && (e.code || e.name)) || "unknown";

const tryConnect = (host, port, ms = 1500) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (r) => {
      s.destroy();
      resolve(r);
    };
    s.setTimeout(ms, () => done("timeout"));
    s.on("connect", () => done("connected"));
    s.on("error", (e) => done(`error:${code(e)}`));
  });

const tryUnix = (path) =>
  new Promise((resolve) => {
    const s = net.connect({ path });
    const done = (r) => {
      s.destroy();
      resolve(r);
    };
    s.setTimeout(1500, () => done("timeout"));
    s.on("connect", () => done("connected"));
    s.on("error", (e) => done(`error:${code(e)}`));
  });

const status = () => Object.fromEntries(fs.readFileSync("/proc/self/status", "utf8").split("\n").filter(Boolean).map((l) => l.split(/:\s+/, 2)));
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 4000 });
  return { ran: r.error ? `error:${code(r.error)}` : "ran", status: r.status, signal: r.signal };
};
const write = (path) => {
  try {
    fs.writeFileSync(path, "x");
    fs.unlinkSync(path);
    return "written";
  } catch (e) {
    return `error:${code(e)}`;
  }
};

if (mode === "identity") {
  const st = status();
  out({
    mode,
    uid: process.getuid(),
    gid: process.getgid(),
    groups: st.Groups.trim(),
    capEff: st.CapEff,
    capPrm: st.CapPrm,
    capBnd: st.CapBnd,
    capAmb: st.CapAmb,
    noNewPrivs: st.NoNewPrivs,
    seccomp: st.Seccomp,
    setuidRoot: (() => {
      try {
        process.setuid(0);
        return "succeeded";
      } catch (e) {
        return `error:${code(e)}`;
      }
    })(),
  });
} else if (mode === "network") {
  const targets = opt("tcp").split(",").filter(Boolean);
  const results = {};
  for (const t of targets) {
    const i = t.lastIndexOf(":");
    results[t] = await tryConnect(t.slice(0, i).replace(/^\[|\]$/g, ""), Number(t.slice(i + 1)));
  }
  const unix = opt("unix");
  let dnsResult;
  try {
    const a = await Promise.race([dns.lookup("example.com"), new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("t"), { code: "TIMEOUT" })), 2500))]);
    dnsResult = `resolved:${a.address}`;
  } catch (e) {
    dnsResult = `error:${code(e)}`;
  }
  let listen;
  try {
    listen = await new Promise((resolve) => {
      const s = net.createServer();
      s.on("error", (e) => resolve(`error:${code(e)}`));
      s.listen(0, "0.0.0.0", () => {
        s.close();
        resolve("listening");
      });
    });
  } catch (e) {
    listen = `error:${code(e)}`;
  }
  const dev = fs.readFileSync("/proc/net/dev", "utf8").split("\n").slice(2).map((l) => l.trim().split(":")[0]).filter(Boolean);
  out({ mode, interfaces: dev, tcp: results, unix: unix ? await tryUnix(unix) : null, dns: dnsResult, listenAnyAddress: listen });
} else if (mode === "fs") {
  const canaryFile = opt("canary-file");
  const canaryEnv = opt("canary-env");
  let canary;
  try {
    fs.readFileSync(canaryFile);
    canary = "readable";
  } catch (e) {
    canary = `error:${code(e)}`;
  }
  const ls = (p) => {
    try {
      return fs.readdirSync(p).sort();
    } catch (e) {
      return `error:${code(e)}`;
    }
  };
  const procPids = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
  let parentEnv = "none";
  try {
    const ppid = fs.readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[1];
    parentEnv = ppid === "0" ? "no-parent-visible" : fs.readFileSync(`/proc/${ppid}/environ`, "utf8").includes(canaryEnv) ? "LEAKED" : "readable-without-canary";
  } catch (e) {
    parentEnv = `error:${code(e)}`;
  }
  out({
    mode,
    rootEntries: ls("/"),
    canaryFile: canary,
    canaryEnvInOwnEnv: canaryEnv ? canaryEnv in process.env : false,
    envKeys: Object.keys(process.env).sort(),
    parentEnviron: parentEnv,
    procPids,
    hostPathsVisible: ["/root", "/var", "/mnt", "/sys", "/run", "/etc"].filter((p) => fs.existsSync(p)),
    homeEntries: ls("/home"),
    writes: { "/": write("/probe"), "/usr": write("/usr/probe"), "/etc": write("/etc/probe"), "/tmp": write("/tmp/probe"), "/out": write("/out/probe") },
    rootReadonly: write("/probe") !== "written",
  });
} else if (mode === "escape") {
  out({
    mode,
    mount: run("mount", ["-t", "tmpfs", "x", "/tmp"]),
    unshareNet: run("unshare", ["--net", "true"]),
    chroot: run("chroot", ["/tmp", "true"]),
    mknod: run("mknod", ["/tmp/dev0", "c", "1", "3"]),
  });
} else if (mode === "forkbomb") {
  const limit = Number(opt("pids", "64"));
  const kids = [];
  let failedAt = null;
  for (let i = 0; i < limit * 3; i++) {
    const r = await new Promise((res) => {
      try {
        const c = spawn("sleep", ["5"], { stdio: "ignore" });
        c.on("error", (e) => res(`error:${code(e)}`));
        c.on("spawn", () => {
          kids.push(c);
          res("ok");
        });
      } catch (e) {
        res(`error:${code(e)}`);
      }
    });
    if (r !== "ok") {
      failedAt = { index: i, result: r };
      break;
    }
  }
  const started = kids.length;
  for (const k of kids) k.kill("SIGKILL");
  out({ mode, limit, started, failedAt });
} else if (mode === "disk") {
  // Fill /out until the quota stops us. Must fail with ENOSPC and never succeed past the quota.
  const chunk = Buffer.alloc(1024 * 1024, 7);
  let written = 0;
  let result = "no-limit-hit";
  const max = Number(opt("max-mb", "4000"));
  try {
    const fd = fs.openSync("/out/fill", "w");
    for (let i = 0; i < max; i++) {
      fs.writeSync(fd, chunk);
      written++;
    }
  } catch (e) {
    result = `error:${code(e)}`;
  }
  out({ mode, writtenMb: written, result });
} else if (mode === "memory") {
  // Expected to be killed by the memory limit. If it prints, the limit did not stop it.
  const keep = [];
  const max = Number(opt("max-mb", "6000"));
  for (let i = 0; i < max; i++) {
    const b = Buffer.alloc(1024 * 1024, 1);
    keep.push(b);
    if (i % 256 === 0) fs.writeSync(2, `allocated ${i} MiB\n`);
  }
  out({ mode, allocatedMb: keep.length, result: "completed-without-limit" });
} else if (mode === "cpu") {
  const end = Date.now() + 30000;
  while (Date.now() < end);
  out({ mode, result: "spun-30s" });
} else if (mode === "hang") {
  setInterval(() => {}, 1000);
  await new Promise(() => {});
} else {
  out({ mode, error: "unknown mode" });
  process.exit(2);
}
process.exit(0);
