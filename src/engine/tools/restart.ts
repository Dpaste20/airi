import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const restartTool = defineTool({
  name: "restart",
  label: "Restart",
  description:
    "Restart (reboot) the host machine. Always announce the action to the user and set confirm=true only when explicitly requested or confirmed.",
  parameters: {
    type: "object",
    properties: {
      confirm: {
        type: "boolean",
        description: "Must be true to execute the restart.",
      },
      delaySeconds: {
        type: "number",
        description: "Optional delay in seconds before restarting (default 0).",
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
            text: "Restart cancelled: confirm=true is required after announcing/confirming with the user.",
          },
        ],
        details: { executed: false, reason: "missing_confirmation" },
      };
    }

    const delay = Math.max(0, Math.round(params.delaySeconds ?? 0));

    try {
      if (process.platform === "linux") {
        if (delay > 0) {
          const mins = Math.max(1, Math.ceil(delay / 60));
          await execFileAsync("shutdown", ["-r", `+${mins}`], { signal });
        } else {
          await execFileAsync("systemctl", ["reboot"], { signal });
        }
      } else if (process.platform === "darwin") {
        await execFileAsync(
          "osascript",
          ["-e", 'tell app "System Events" to restart'],
          { signal },
        );
      } else if (process.platform === "win32") {
        await execFileAsync("shutdown", ["/r", "/t", String(delay)], { signal });
      } else {
        throw new Error(`Unsupported platform: ${process.platform}`);
      }

      return {
        content: [{ type: "text", text: "System restart initiated." }],
        details: { executed: true, action: "restart", delaySeconds: delay },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: "text", text: `Failed to restart: ${message}` }],
        details: { executed: false, error: message },
      };
    }
  },
});