import { dateTimeTool } from "./dateTime.ts";
import { getBatteryTool } from "./getBattery.ts";
import { getProcessesTool } from "./getProcesses.ts";
import { restartTool } from "./restart.ts";
import { shutDownTool } from "./shutDown.ts";
import { sleepTool } from "./sleep.ts";

export const builtinAiriTools = [
  dateTimeTool,
  getBatteryTool,
  getProcessesTool,
  shutDownTool,
  restartTool,
  sleepTool,
];
