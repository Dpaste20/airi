import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  pid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  state: string;
  command: string;
}

interface BunRuntimeLike {
  spawn(
    cmd: string[],
    options?: { stdout?: "pipe"; stderr?: "pipe"; signal?: AbortSignal },
  ): {
    stdout: ReadableStream<Uint8Array>;
    exited: Promise<number>;
  };
}

async function runPs(sortFlag: string, signal?: AbortSignal): Promise<string> {
  const args = ["-eo", "pid,user,%cpu,%mem,stat,comm", `--sort=${sortFlag}`];
  const bunGlobal = (globalThis as { Bun?: BunRuntimeLike }).Bun;

  if (bunGlobal?.spawn) {
    const proc = bunGlobal.spawn(["ps", ...args], {
      stdout: "pipe",
      stderr: "pipe",
      signal,
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(`ps exited with code ${exitCode}`);
    }
    return stdout;
  }

  const { stdout } = await execFileAsync("ps", args, {
    signal,
    encoding: "utf8",
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout;
}

export const getProcessesTool = defineTool({
  name: "get_processes",
  label: "Active Processes",
  description:
    "Inspect active system processes sorted by CPU or memory usage, with optional name filtering and limit.",
  parameters: {
    type: "object",
    properties: {
      sortBy: {
        type: "string",
        enum: ["cpu", "mem"],
        description: "Sort order: 'cpu' (default) or 'mem'.",
      },
      limit: {
        type: "number",
        description: "Maximum number of processes to return (1-50, default 10).",
      },
      filter: {
        type: "string",
        description: "Optional case-insensitive substring to filter by process name or user.",
      },
    },
    additionalProperties: false,
  } as const,
  async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
    const sortBy = params.sortBy === "mem" ? "mem" : "cpu";
    const limit = Math.min(50, Math.max(1, Math.round(params.limit ?? 10)));
    const filter = params.filter?.trim().toLowerCase() ?? "";
    const sortFlag = sortBy === "mem" ? "-%mem" : "-%cpu";

    try {
      const stdout = await runPs(sortFlag, signal);
      const lines = stdout.trim().split(/\r?\n/).slice(1);
      const processes: ProcessInfo[] = [];

      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 6) continue;

        const pid = Number(parts[0]);
        const user = parts[1];
        const cpuPercent = Number(parts[2]);
        const memPercent = Number(parts[3]);
        const state = parts[4];
        const command = parts.slice(5).join(" ");

        if (
          filter &&
          !command.toLowerCase().includes(filter) &&
          !user.toLowerCase().includes(filter)
        ) {
          continue;
        }

        processes.push({ pid, user, cpuPercent, memPercent, state, command });
        if (processes.length >= limit) break;
      }

      const payload = { sortBy, count: processes.length, processes };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorPayload = { error: `Failed to retrieve process list: ${message}` };
      return {
        content: [{ type: "text", text: JSON.stringify(errorPayload) }],
        details: errorPayload,
      };
    }
  },
});