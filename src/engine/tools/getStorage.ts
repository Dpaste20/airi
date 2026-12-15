import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface FilesystemInfo {
  filesystem: string;
  type: string | null;
  mount: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
  total: string;
  used: string;
  available: string;
}

export interface BlockDevice {
  name: string;
  type: string;
  size: string;
  sizeBytes: number;
  fsType: string | null;
  mount: string | null;
  model: string | null;
  kind: "ssd" | "hdd" | "unknown";
  removable: boolean;
}

export interface DirUsage {
  path: string;
  bytes: number;
  size: string;
}

const PSEUDO_FS = /^(tmpfs|devtmpfs|squashfs|overlay|efivarfs|udev|none|devfs|map )/;
const PSEUDO_TYPES = new Set(["tmpfs", "devtmpfs", "squashfs", "overlay", "efivarfs", "devfs", "autofs"]);

function human(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${i === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}

async function run(cmd: string, args: string[], signal?: AbortSignal, timeout = 8000): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, {
    signal,
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

async function readFilesystems(
  includeAll: boolean,
  target: string | undefined,
  signal?: AbortSignal,
): Promise<FilesystemInfo[]> {
  const withType = process.platform === "linux";
  const args = withType ? ["-kPT"] : ["-kP"];
  if (target) args.push(target);

  const out = await run("df", args, signal);
  const rows: FilesystemInfo[] = [];

  for (const line of out.trim().split(/\r?\n/).slice(1)) {
    const p = line.trim().split(/\s+/);
    const offset = withType ? 1 : 0;
    if (p.length < 6 + offset) continue;

    const filesystem = p[0]!;
    const type = withType ? p[1]! : null;
    const totalKb = Number(p[1 + offset]);
    const usedKb = Number(p[2 + offset]);
    const availKb = Number(p[3 + offset]);
    const mount = p.slice(5 + offset).join(" ");
    if (![totalKb, usedKb, availKb].every(Number.isFinite)) continue;

    if (!includeAll && !target) {
      if (PSEUDO_FS.test(filesystem)) continue;
      if (type && PSEUDO_TYPES.has(type)) continue;
      if (totalKb === 0) continue;
    }

    const totalBytes = totalKb * 1024;
    const usedBytes = usedKb * 1024;
    const availableBytes = availKb * 1024;
    // Same definition df uses: used / (used + available), so it matches `df` output.
    const denom = usedBytes + availableBytes;
    const usedPercent = denom > 0 ? Math.round((usedBytes / denom) * 1000) / 10 : 0;

    rows.push({
      filesystem,
      type,
      mount,
      totalBytes,
      usedBytes,
      availableBytes,
      usedPercent,
      total: human(totalBytes),
      used: human(usedBytes),
      available: human(availableBytes),
    });
  }
  return rows;
}

interface LsblkNode {
  name: string;
  size: number | string | null;
  type: string;
  fstype: string | null;
  mountpoint: string | null;
  model: string | null;
  rota: boolean | string | number | null;
  rm: boolean | string | number | null;
  children?: LsblkNode[];
}

async function readBlockDevices(signal?: AbortSignal): Promise<BlockDevice[] | null> {
  if (process.platform !== "linux") return null;
  try {
    const out = await run(
      "lsblk",
      ["-J", "-b", "-o", "NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT,MODEL,ROTA,RM"],
      signal,
    );
    const parsed = JSON.parse(out) as { blockdevices?: LsblkNode[] };
    const devices: BlockDevice[] = [];

    const walk = (node: LsblkNode, parentKind: BlockDevice["kind"], parentModel: string | null) => {
      if (node.type === "loop" || node.type === "rom") return;
      const sizeBytes = Number(node.size ?? 0);
      const rota = node.rota === true || node.rota === "1" || node.rota === 1;
      const notRota = node.rota === false || node.rota === "0" || node.rota === 0;
      const kind: BlockDevice["kind"] =
        node.type === "disk" ? (rota ? "hdd" : notRota ? "ssd" : "unknown") : parentKind;
      const model = node.model?.trim() || parentModel;
      devices.push({
        name: node.name,
        type: node.type,
        sizeBytes,
        size: human(sizeBytes),
        fsType: node.fstype,
        mount: node.mountpoint,
        model: model || null,
        kind,
        removable: node.rm === true || node.rm === "1" || node.rm === 1,
      });
      for (const child of node.children ?? []) walk(child, kind, model);
    };

    for (const node of parsed.blockdevices ?? []) walk(node, "unknown", null);
    return devices;
  } catch {
    return null;
  }
}

async function readTopDirs(path: string, limit: number, signal?: AbortSignal): Promise<DirUsage[]> {
  let out = "";
  try {
    out = await run("du", ["-kd", "1", path], signal, 20000);
  } catch (error) {
    // du exits non-zero on permission errors but still prints what it could read.
    const partial = (error as { stdout?: string }).stdout;
    if (typeof partial !== "string" || partial.length === 0) throw error;
    out = partial;
  }

  const entries: DirUsage[] = [];
  for (const line of out.trim().split(/\r?\n/)) {
    const m = /^(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const bytes = Number(m[1]) * 1024;
    const entryPath = m[2]!;
    if (entryPath === path) continue; // the directory's own total
    entries.push({ path: entryPath, bytes, size: human(bytes) });
  }
  return entries.sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}

export const getStorageTool = defineTool({
  name: "get_storage",
  label: "Storage Info",
  description:
    "Report storage: mounted filesystems with total/used/available space, physical disks and partitions (Linux: type SSD/HDD, model, mount), and overall totals. Optionally inspect one path's filesystem, or list the largest subdirectories of a directory to find what is using space.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Optional path. Reports only the filesystem that contains it.",
      },
      includeAll: {
        type: "boolean",
        description: "Include pseudo filesystems such as tmpfs, overlay and squashfs (default false).",
      },
      largestIn: {
        type: "string",
        description: "Optional directory. Lists its largest immediate subdirectories (depth 1; may take a few seconds).",
      },
      limit: {
        type: "number",
        description: "Max subdirectories to return for largestIn (1-30, default 10).",
      },
    },
    additionalProperties: false,
  } as const,
  async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
    if (process.platform === "win32") {
      const errorPayload = { error: "Storage info is not implemented for Windows." };
      return { content: [{ type: "text", text: JSON.stringify(errorPayload) }], details: errorPayload };
    }

    const target = params.path?.trim() ? resolve(params.path.trim()) : undefined;
    const largestIn = params.largestIn?.trim() ? resolve(params.largestIn.trim()) : undefined;
    const limit = Math.min(30, Math.max(1, Math.round(params.limit ?? 10)));
    const includeAll = params.includeAll === true;

    try {
      const [filesystems, devices] = await Promise.all([
        readFilesystems(includeAll, target, signal),
        target ? Promise.resolve(null) : readBlockDevices(signal),
      ]);

      // Bind mounts and btrfs subvolumes repeat a device; count each device once for totals.
      const seen = new Set<string>();
      let totalBytes = 0;
      let usedBytes = 0;
      let availableBytes = 0;
      for (const fs of filesystems) {
        if (seen.has(fs.filesystem)) continue;
        seen.add(fs.filesystem);
        totalBytes += fs.totalBytes;
        usedBytes += fs.usedBytes;
        availableBytes += fs.availableBytes;
      }

      const payload: Record<string, unknown> = {
        filesystems,
        totals: {
          total: human(totalBytes),
          used: human(usedBytes),
          available: human(availableBytes),
          usedPercent:
            usedBytes + availableBytes > 0
              ? Math.round((usedBytes / (usedBytes + availableBytes)) * 1000) / 10
              : 0,
          deviceCount: seen.size,
        },
      };
      if (devices) payload.devices = devices;
      if (largestIn) {
        payload.largestIn = { path: largestIn, entries: await readTopDirs(largestIn, limit, signal) };
      }

      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorPayload = { error: `Failed to read storage info: ${message}` };
      return {
        content: [{ type: "text", text: JSON.stringify(errorPayload) }],
        details: errorPayload,
      };
    }
  },
});
