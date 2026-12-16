#!/usr/bin/env node
import { execSync } from "node:child_process";
import { basename, resolve } from "node:path";
import {
  formatAiriError,
  formatCliHelp,
  PRODUCT_NAME,
  PRODUCT_VERSION,
} from "./engine/branding.ts";
import { AiriRuntime } from "./engine/runtime.ts";
import { startAiriTui } from "./ui/app.ts";
import { pickSessionInteractive, startBootSpinner } from "./ui/prompts.ts";

// Load local .env automatically on Node 24+ when present (no external dotenv needed).
try {
  process.loadEnvFile();
} catch {
  // Ignore missing .env file
}

interface CliArgs {
  help: boolean;
  version: boolean;
  newSession: boolean;
  pickSessions: boolean;
  sessionFile?: string;
  cwd: string;
  enableCodemode: boolean;
  enableMcp: boolean;
  enableAgentMcp: boolean;
  prompt?: string;
}

function detectRepoLabel(cwd: string): string {
  const folder = basename(cwd) || cwd;
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
    return branch ? `${folder} · ${branch}` : folder;
  } catch {
    return folder;
  }
}

function parseCliArgs(argv: string[]): CliArgs {
  const result: CliArgs = {
    help: false,
    version: false,
    newSession: false,
    pickSessions: false,
    cwd: process.cwd(),
    enableCodemode: true,
    enableMcp: false,
    enableAgentMcp: false,
  };

  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      result.help = true;
    } else if (arg === "-v" || arg === "--version") {
      result.version = true;
    } else if (arg === "-n" || arg === "--new") {
      result.newSession = true;
    } else if (arg === "-s" || arg === "--sessions") {
      result.pickSessions = true;
    } else if (arg === "--codemode") {
      result.enableCodemode = true;
    } else if (arg === "--no-codemode") {
      result.enableCodemode = false;
    } else if (arg === "--mcp") {
      result.enableMcp = true;
    } else if (arg === "--agent-mcp") {
      result.enableAgentMcp = true;
    } else if (arg === "--session") {
      const next = argv[++i];
      if (!next) {
        throw new Error("Missing path after --session");
      }
      result.sessionFile = resolve(next);
    } else if (arg === "--cwd") {
      const next = argv[++i];
      if (!next) {
        throw new Error("Missing directory after --cwd");
      }
      result.cwd = resolve(next);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}. Run "airi --help" for usage.`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length > 0) {
    result.prompt = positional.join(" ");
  }

  return result;
}

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${PRODUCT_NAME}: ${formatAiriError(err)}\n`);
    process.exit(1);
  }

  if (args.help) {
    process.stdout.write(formatCliHelp());
    process.exit(0);
  }

  if (args.version) {
    process.stdout.write(`${PRODUCT_NAME} v${PRODUCT_VERSION}\n`);
    process.exit(0);
  }

  let selectedSessionFile = args.sessionFile;
  let forceNew = args.newSession;

  const runtime = new AiriRuntime({
    cwd: args.cwd,
    newSession: forceNew,
    sessionFile: selectedSessionFile,
    enableCodemode: args.enableCodemode,
    enableMcp: args.enableMcp,
  });

  if (args.pickSessions) {
    const sessions = await runtime.listSessions();
    const picked = await pickSessionInteractive(sessions);
    if (picked === null) {
      process.exit(130);
    }
    if (picked === "new") {
      forceNew = true;
    } else {
      selectedSessionFile = picked;
    }
  }

  const finalRuntime =
    selectedSessionFile !== args.sessionFile || forceNew !== args.newSession
      ? new AiriRuntime({
          cwd: args.cwd,
          newSession: forceNew,
          sessionFile: selectedSessionFile,
          enableCodemode: args.enableCodemode,
          enableMcp: args.enableMcp,
        })
      : runtime;

  const boot = startBootSpinner("Initializing Airi workspace");
  try {
    await finalRuntime.start();
    boot.stop(`${PRODUCT_NAME} ready (${finalRuntime.modelLabel})`);
  } catch (err) {
    boot.fail(`Failed to start ${PRODUCT_NAME}: ${formatAiriError(err)}`);
    finalRuntime.dispose();
    process.exit(1);
  }

  startAiriTui({
    controller: finalRuntime,
    repoLabel: detectRepoLabel(args.cwd),
    initialPrompt: args.prompt,
    enableAgentMcp: args.enableAgentMcp,
  });
}

void main();
