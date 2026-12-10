import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface BatteryStatus {
  hasBattery: boolean;
  percentage: number | null;
  chargingState: string;
  acConnected: boolean | null;
  healthPercent: number | null;
  cycleCount: number | null;
  source: string;
}

async function readTrimmed(filePath: string): Promise<string | null> {
  try {
    return (await readFile(filePath, "utf8")).trim();
  } catch {
    return null;
  }
}

async function readNumeric(filePath: string): Promise<number | null> {
  const raw = await readTrimmed(filePath);
  if (raw === null) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

async function readLinuxBattery(): Promise<BatteryStatus> {
  const baseDir = "/sys/class/power_supply";
  let entries: string[] = [];
  try {
    entries = await readdir(baseDir);
  } catch {
    return {
      hasBattery: false,
      percentage: null,
      chargingState: "unknown",
      acConnected: null,
      healthPercent: null,
      cycleCount: null,
      source: "unavailable",
    };
  }

  let batteryDir: string | null = null;
  let acConnected: boolean | null = null;

  for (const name of entries) {
    const type = await readTrimmed(join(baseDir, name, "type"));
    if (type === "Battery" && !batteryDir) {
      batteryDir = join(baseDir, name);
    } else if (type === "Mains" && acConnected === null) {
      const online = await readTrimmed(join(baseDir, name, "online"));
      if (online !== null) acConnected = online === "1";
    }
  }

  if (!batteryDir) {
    return {
      hasBattery: false,
      percentage: null,
      chargingState: "no_battery",
      acConnected,
      healthPercent: null,
      cycleCount: null,
      source: "sysfs",
    };
  }

  const [percentage, statusRaw, energyFull, energyDesign, chargeFull, chargeDesign, cycleCount] =
    await Promise.all([
      readNumeric(join(batteryDir, "capacity")),
      readTrimmed(join(batteryDir, "status")),
      readNumeric(join(batteryDir, "energy_full")),
      readNumeric(join(batteryDir, "energy_full_design")),
      readNumeric(join(batteryDir, "charge_full")),
      readNumeric(join(batteryDir, "charge_full_design")),
      readNumeric(join(batteryDir, "cycle_count")),
    ]);

  let healthPercent: number | null = null;
  if (energyFull && energyDesign && energyDesign > 0) {
    healthPercent = Math.min(100, Math.round((energyFull / energyDesign) * 100));
  } else if (chargeFull && chargeDesign && chargeDesign > 0) {
    healthPercent = Math.min(100, Math.round((chargeFull / chargeDesign) * 100));
  }

  const chargingState = statusRaw ? statusRaw.toLowerCase() : "unknown";
  if (acConnected === null && chargingState === "charging") {
    acConnected = true;
  }

  return {
    hasBattery: true,
    percentage,
    chargingState,
    acConnected,
    healthPercent,
    cycleCount,
    source: "sysfs",
  };
}

async function readMacBattery(signal?: AbortSignal): Promise<BatteryStatus> {
  const { stdout } = await execFileAsync("pmset", ["-g", "batt"], {
    signal,
    encoding: "utf8",
  });
  const acConnected = stdout.includes("AC Power");
  const pctMatch = stdout.match(/(\d+)%/);
  const percentage = pctMatch ? Number(pctMatch[1]) : null;

  let chargingState = "unknown";
  if (/;\s*charging;/i.test(stdout)) chargingState = "charging";
  else if (/;\s*discharging;/i.test(stdout)) chargingState = "discharging";
  else if (/;\s*charged;/i.test(stdout)) chargingState = "full";

  return {
    hasBattery: percentage !== null,
    percentage,
    chargingState,
    acConnected,
    healthPercent: null,
    cycleCount: null,
    source: "pmset",
  };
}

export const getBatteryTool = defineTool({
  name: "get_battery",
  label: "Battery Status",
  description:
    "Get battery percentage, charging state, battery health percentage, cycle count, and AC power status.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  } as const,
  async execute(_toolCallId, _params, signal, _onUpdate, _ctx) {
    try {
      const status =
        process.platform === "darwin"
          ? await readMacBattery(signal)
          : await readLinuxBattery();

      return {
        content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
        details: status,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorPayload = { error: `Failed to read battery status: ${message}` };
      return {
        content: [{ type: "text", text: JSON.stringify(errorPayload) }],
        details: errorPayload,
      };
    }
  },
});