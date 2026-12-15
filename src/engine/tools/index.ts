import { dateTimeTool } from "./dateTime.ts";
import { getBatteryTool } from "./getBattery.ts";
import { getProcessesTool } from "./getProcesses.ts";
import { restartTool } from "./restart.ts";
import { shutDownTool } from "./shutDown.ts";
import { sleepTool } from "./sleep.ts";
import { diagnoseSystemTool } from "./diagnoseSystem.ts";
import { getStorageTool } from "./getStorage.ts";

export const builtinAiriTools = [
  dateTimeTool,
  diagnoseSystemTool,
  getBatteryTool,
  getProcessesTool,
  shutDownTool,
  restartTool,
  sleepTool,
  getStorageTool,
];
