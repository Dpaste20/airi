import { dateTimeTool } from "./dateTime.ts";
import { getProcessesTool } from "./getprocesses.ts";
import { getBatteryTool } from "./getbattery.ts";

export { dateTimeTool  , getProcessesTool , getBatteryTool};

export const builtinAiriTools = [dateTimeTool , getProcessesTool , getBatteryTool];
