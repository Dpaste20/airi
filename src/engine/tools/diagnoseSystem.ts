import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import { cpus, freemem, loadavg, totalmem, uptime } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type Status = "ok" | "warn" | "critical" | "unknown";

export interface DiagnosisFinding {
  check: string;
  status: Status;
  summary: string;
  details?: Record<string, unknown>;
}

const ALL_CHECKS = ["cpu", "memory", "disk", "processes", "thermal", "network", "services"] as const;
type CheckName = (typeof ALL_CHECKS)[number];

const SEVERITY: Record<Status, number> = { ok: 0, unknown: 1, warn: 2, critical: 3 };

function grade(value: number, warnAt: number, criticalAt: number): Status {
  if (value >= criticalAt) return "critical";
  if (value >= warnAt) return "warn";
  return "ok";
}

function worst(...statuses: Status[]): Status {
  return statuses.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a), "ok" as Status);
}

function round(n: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

async function run(cmd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, {
    signal,
    encoding: "utf8",
    timeout: 8000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

// ---------- cpu ----------

async function checkCpu(): Promise<DiagnosisFinding> {
  const cores = Math.max(1, cpus().length);
  const [load1 = 0, load5 = 0, load15 = 0] = loadavg();
  if (process.platform === "win32") {
    return { check: "cpu", status: "unknown", summary: "Load average is not available on Windows." };
  }
  const perCore = load5 / cores;
  const status = grade(perCore, 1.0, 2.0);
  return {
    check: "cpu",
    status,
    summary: `Load ${round(load1, 2)} / ${round(load5, 2)} / ${round(load15, 2)} on ${cores} cores (5m load per core: ${round(perCore, 2)}).`,
    details: { cores, load1, load5, load15, loadPerCore5m: round(perCore, 2), model: cpus()[0]?.model },
  };
}

// ---------- memory ----------

async function readMeminfo(): Promise<Record<string, number>> {
  const raw = await readFile("/proc/meminfo", "utf8");
  const out: Record<string, number> = {};
  for (const line of raw.split("\n")) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (m) out[m[1]!] = Number(m[2]) * 1024;
  }
  return out;
}

async function macAvailableBytes(signal?: AbortSignal): Promise<number | null> {
  try {
    const out = await run("vm_stat", [], signal);
    const pageSize = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 4096);
    const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
    return (pages("Pages free") + pages("Pages inactive") + pages("Pages speculative")) * pageSize;
  } catch {
    return null;
  }
}

async function checkMemory(signal?: AbortSignal): Promise<DiagnosisFinding> {
  const total = totalmem();
  let available = freemem();
  let swapTotal = 0;
  let swapFree = 0;

  if (process.platform === "linux") {
    try {
      const mi = await readMeminfo();
      available = mi.MemAvailable ?? available;
      swapTotal = mi.SwapTotal ?? 0;
      swapFree = mi.SwapFree ?? 0;
    } catch {
      // fall back to os.freemem()
    }
  } else if (process.platform === "darwin") {
    available = (await macAvailableBytes(signal)) ?? available;
  }

  const usedPct = (1 - available / total) * 100;
  const memStatus = grade(usedPct, 85, 95);

  const swapUsed = swapTotal - swapFree;
  const swapPct = swapTotal > 0 ? (swapUsed / swapTotal) * 100 : 0;
  const swapStatus = swapTotal > 0 ? grade(swapPct, 50, 80) : "ok";

  const gb = (b: number) => round(b / 1024 ** 3, 2);
  return {
    check: "memory",
    status: worst(memStatus, swapStatus),
    summary:
      `RAM ${round(usedPct)}% used (${gb(total - available)} of ${gb(total)} GB)` +
      (swapTotal > 0 ? `; swap ${round(swapPct)}% used (${gb(swapUsed)} of ${gb(swapTotal)} GB).` : "; no swap."),
    details: {
      totalGB: gb(total),
      availableGB: gb(available),
      usedPercent: round(usedPct),
      swapTotalGB: gb(swapTotal),
      swapUsedPercent: round(swapPct),
    },
  };
}

// ---------- disk ----------

interface DfRow {
  mount: string;
  filesystem: string;
  usedPercent: number;
}

const IGNORED_FS = /^(tmpfs|devtmpfs|squashfs|overlay|efivarfs|udev|none|map |devfs)/;

function parseDf(out: string): DfRow[] {
  const rows: DfRow[] = [];
  for (const line of out.trim().split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const filesystem = parts[0]!;
    if (IGNORED_FS.test(filesystem)) continue;
    const pct = Number((parts[4] ?? "").replace("%", ""));
    if (!Number.isFinite(pct)) continue;
    rows.push({ filesystem, usedPercent: pct, mount: parts.slice(5).join(" ") });
  }
  return rows;
}

async function checkDisk(signal?: AbortSignal): Promise<DiagnosisFinding> {
  const space = parseDf(await run("df", ["-kP"], signal));
  let inodes: DfRow[] = [];
  if (process.platform === "linux") {
    try {
      inodes = parseDf(await run("df", ["-iP"], signal));
    } catch {
      // inode info is optional
    }
  }

  const spaceStatus = worst("ok", ...space.map((r) => grade(r.usedPercent, 85, 95)));
  const inodeStatus = worst("ok", ...inodes.map((r) => grade(r.usedPercent, 85, 95)));
  const hot = [
    ...space.filter((r) => r.usedPercent >= 85).map((r) => `${r.mount} ${r.usedPercent}% full`),
    ...inodes.filter((r) => r.usedPercent >= 85).map((r) => `${r.mount} ${r.usedPercent}% inodes`),
  ];

  return {
    check: "disk",
    status: worst(spaceStatus, inodeStatus),
    summary: hot.length > 0 ? `Pressure: ${hot.join(", ")}.` : `${space.length} filesystems checked, all under 85%.`,
    details: { filesystems: space, inodes },
  };
}

// ---------- processes ----------

async function checkProcesses(signal?: AbortSignal): Promise<DiagnosisFinding> {
  // No --sort flag: works on both GNU and BSD ps. Sorting happens in JS.
  const out = await run("ps", ["-Ao", "pid,pcpu,pmem,stat,comm"], signal);
  const procs = out
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => {
      const p = line.trim().split(/\s+/);
      return {
        pid: Number(p[0]),
        cpuPercent: Number(p[1]),
        memPercent: Number(p[2]),
        state: p[3] ?? "",
        command: p.slice(4).join(" "),
      };
    })
    .filter((p) => Number.isFinite(p.pid));

  const topCpu = [...procs].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, 5);
  const topMem = [...procs].sort((a, b) => b.memPercent - a.memPercent).slice(0, 5);
  const zombies = procs.filter((p) => p.state.startsWith("Z"));
  const hog = topCpu[0];

  const status = worst(
    hog ? grade(hog.cpuPercent, 80, 95) : "ok",
    topMem[0] ? grade(topMem[0].memPercent, 40, 60) : "ok",
    zombies.length > 0 ? (zombies.length >= 10 ? "warn" : "ok") : "ok",
  );

  return {
    check: "processes",
    status,
    summary:
      `${procs.length} processes. Top CPU: ${hog ? `${hog.command} (${hog.cpuPercent}%)` : "n/a"}; ` +
      `top memory: ${topMem[0] ? `${topMem[0].command} (${topMem[0].memPercent}%)` : "n/a"}; ` +
      `${zombies.length} zombie(s).`,
    details: { total: procs.length, topCpu, topMem, zombies: zombies.slice(0, 10) },
  };
}

// ---------- thermal ----------

async function checkThermal(): Promise<DiagnosisFinding> {
  if (process.platform !== "linux") {
    return { check: "thermal", status: "unknown", summary: "Thermal sensors are only read on Linux." };
  }
  const base = "/sys/class/thermal";
  let zones: string[];
  try {
    zones = (await readdir(base)).filter((n) => n.startsWith("thermal_zone"));
  } catch {
    return { check: "thermal", status: "unknown", summary: "No thermal zones exposed." };
  }

  const readings: Array<{ zone: string; type: string; celsius: number }> = [];
  for (const zone of zones) {
    try {
      const [temp, type] = await Promise.all([
        readFile(`${base}/${zone}/temp`, "utf8"),
        readFile(`${base}/${zone}/type`, "utf8"),
      ]);
      const celsius = Number(temp.trim()) / 1000;
      if (Number.isFinite(celsius) && celsius > 0) readings.push({ zone, type: type.trim(), celsius: round(celsius) });
    } catch {
      // skip unreadable zones
    }
  }
  if (readings.length === 0) {
    return { check: "thermal", status: "unknown", summary: "No readable temperature sensors." };
  }
  const max = readings.reduce((a, b) => (b.celsius > a.celsius ? b : a));
  return {
    check: "thermal",
    status: grade(max.celsius, 80, 90),
    summary: `Hottest sensor: ${max.type} at ${max.celsius}°C.`,
    details: { readings },
  };
}

// ---------- network ----------

function tcpProbe(host: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => {
      socket.destroy();
      resolve(Date.now() - started);
    });
    socket.once("timeout", () => {
      socket.destroy();
      reject(new Error("timeout"));
    });
    socket.once("error", (err) => {
      socket.destroy();
      reject(err);
    });
  });
}

async function checkNetwork(): Promise<DiagnosisFinding> {
  const [tcp, dns] = await Promise.allSettled([
    tcpProbe("1.1.1.1", 443, 3000),
    (async () => {
      const started = Date.now();
      await withTimeout(lookup("example.com"), 3000, "DNS lookup");
      return Date.now() - started;
    })(),
  ]);

  const tcpMs = tcp.status === "fulfilled" ? tcp.value : null;
  const dnsMs = dns.status === "fulfilled" ? dns.value : null;

  let status: Status;
  let summary: string;
  if (tcpMs === null && dnsMs === null) {
    status = "critical";
    summary = "No connectivity: both the TCP probe (1.1.1.1:443) and DNS lookup failed.";
  } else if (tcpMs !== null && dnsMs === null) {
    status = "critical";
    summary = `Internet reachable (${tcpMs}ms) but DNS resolution is failing.`;
  } else if (tcpMs === null) {
    status = "warn";
    summary = "DNS works but the TCP probe to 1.1.1.1:443 failed (possible firewall or captive portal).";
  } else {
    status = worst(grade(tcpMs, 300, 1000), grade(dnsMs ?? 0, 300, 1000));
    summary = `Online. TCP ${tcpMs}ms, DNS ${dnsMs}ms.`;
  }

  return {
    check: "network",
    status,
    summary,
    details: {
      tcpLatencyMs: tcpMs,
      dnsLatencyMs: dnsMs,
      tcpError: tcp.status === "rejected" ? String(tcp.reason?.message ?? tcp.reason) : undefined,
      dnsError: dns.status === "rejected" ? String(dns.reason?.message ?? dns.reason) : undefined,
    },
  };
}

// ---------- services ----------

async function checkServices(signal?: AbortSignal): Promise<DiagnosisFinding> {
  if (process.platform !== "linux") {
    return { check: "services", status: "unknown", summary: "Service check is only implemented for systemd on Linux." };
  }
  const out = await run("systemctl", ["--failed", "--plain", "--no-legend", "--no-pager"], signal);
  const failed = out
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((u): u is string => Boolean(u));

  return {
    check: "services",
    status: failed.length === 0 ? "ok" : failed.length >= 3 ? "critical" : "warn",
    summary: failed.length === 0 ? "No failed systemd units." : `${failed.length} failed unit(s): ${failed.join(", ")}.`,
    details: { failed },
  };
}

// ---------- tool ----------

export const diagnoseSystemTool = defineTool({
  name: "diagnose_system",
  label: "System Diagnosis",
  description:
    "Run a health check on the host machine and report graded findings (ok/warn/critical) for CPU load, memory and swap, disk space and inodes, top processes and zombies, thermals, network/DNS connectivity, and failed systemd services. Optionally limit to specific checks.",
  parameters: {
    type: "object",
    properties: {
      checks: {
        type: "array",
        items: { type: "string", enum: [...ALL_CHECKS] },
        description: "Checks to run. Omit to run all of them.",
      },
    },
    additionalProperties: false,
  } as const,
  async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
    const requested: CheckName[] = Array.isArray(params.checks)
      ? (params.checks as string[]).filter((c): c is CheckName => (ALL_CHECKS as readonly string[]).includes(c))
      : [];
    const selected = requested.length > 0 ? requested : [...ALL_CHECKS];

    const runners: Record<CheckName, () => Promise<DiagnosisFinding>> = {
      cpu: () => checkCpu(),
      memory: () => checkMemory(signal),
      disk: () => checkDisk(signal),
      processes: () => checkProcesses(signal),
      thermal: () => checkThermal(),
      network: () => checkNetwork(),
      services: () => checkServices(signal),
    };

    const findings = await Promise.all(
      selected.map(async (name): Promise<DiagnosisFinding> => {
        try {
          return await runners[name]();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { check: name, status: "unknown", summary: `Check failed: ${message}` };
        }
      }),
    );

    const overall = worst("ok", ...findings.map((f) => f.status));
    const issues = findings
      .filter((f) => f.status === "warn" || f.status === "critical")
      .sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status])
      .map((f) => `[${f.status}] ${f.check}: ${f.summary}`);

    const payload = {
      overall,
      platform: process.platform,
      uptimeHours: round(uptime() / 3600),
      checkedAt: new Date().toISOString(),
      issues,
      findings,
    };

    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      details: payload,
    };
  },
});
