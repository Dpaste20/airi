import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PRE_EXEC_DELAY_MS = 3000;

export const shutDownTool = defineTool({
  name: "shut_down",
  label: "Shut Down",
  description:
    "Shut down the host machine. Always announce the action to the user and set confirm=true only when explicitly requested or confirmed.",
  parameters: {
    type: "object",
    properties: {
      confirm: {
        type: "boolean",
        description: "Must be true to execute the shutdown.",
      },
      delaySeconds: {
        type: "number",
        description: "Optional delay in seconds before shutting down (default 0).",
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
            text: "Shutdown cancelled: confirm=true is required after announcing/confirming with the user.",
          },
        ],
        details: { executed: false, reason: "missing_confirmation" },
      };
    }

    const delay = Math.max(0, Math.round(params.delaySeconds ?? 0));

    try {
      await sleep(PRE_EXEC_DELAY_MS, undefined, { signal });

      if (process.platform === "linux") {
        if (delay > 0) {
          const mins = Math.max(1, Math.ceil(delay / 60));
          await execFileAsync("shutdown", ["-h", `+${mins}`], { signal });
        } else {
          await execFileAsync("systemctl", ["poweroff"], { signal });
        }
      } else if (process.platform === "darwin") {
        await execFileAsync(
          "osascript",
          ["-e", 'tell app "System Events" to shut down'],
          { signal },
        );
      } else if (process.platform === "win32") {
        await execFileAsync("shutdown", ["/s", "/t", String(delay)], { signal });
      } else {
        throw new Error(`Unsupported platform: ${process.platform}`);
      }

      return {
        content: [{ type: "text", text: "System shutdown initiated." }],
        details: { executed: true, action: "shut_down", delaySeconds: delay },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: "text", text: `Failed to shut down: ${message}` }],
        details: { executed: false, error: message },
      };
    }
  },
});