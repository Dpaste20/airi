import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PRE_EXEC_DELAY_MS = 3000;

export const sleepTool = defineTool({
  name: "sleep",
  label: "Sleep",
  description:
    "Put the host machine into sleep/suspend mode. Set confirm=true only when explicitly requested or confirmed.",
  parameters: {
    type: "object",
    properties: {
      confirm: {
        type: "boolean",
        description: "Must be true to put the machine to sleep.",
      },
    },
    required: ["confirm"],
    additionalProperties: false,
  } as const,
  async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
    if (!params.confirm) {
      return {
        content: [
          {
            type: "text",
            text: "Sleep cancelled: confirm=true is required.",
          },
        ],
        details: { executed: false, reason: "missing_confirmation" },
      };
    }

    try {
      await sleep(PRE_EXEC_DELAY_MS, undefined, { signal });

      if (process.platform === "linux") {
        await execFileAsync("systemctl", ["suspend"], { signal });
      } else if (process.platform === "darwin") {
        await execFileAsync("pmset", ["sleepnow"], { signal });
      } else if (process.platform === "win32") {
        await execFileAsync(
          "rundll32.exe",
          ["powrprof.dll,SetSuspendState", "0,1,0"],
          { signal },
        );
      } else {
        throw new Error(`Unsupported platform: ${process.platform}`);
      }

      return {
        content: [{ type: "text", text: "System sleep initiated." }],
        details: { executed: true, action: "sleep" },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: "text", text: `Failed to sleep: ${message}` }],
        details: { executed: false, error: message },
      };
    }
  },
});