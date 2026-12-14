import { spawn } from "node:child_process";

function writeOsc52(text: string): void {
  const b64 = Buffer.from(text, "utf8").toString("base64");
  process.stdout.write(`\x1b]52;c;${b64}\x07`);
}

function tryCommand(cmd: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", () => resolve(false));
      child.on("close", (code) => resolve(code === 0));
      child.stdin.end(text);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Writes to the OS clipboard through the platform's own tool (wl-copy, xclip, xsel, pbcopy),
 * without touching the terminal: the TUI already sends OSC 52 for terminals that support it.
 */
export async function copyToSystemClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  const candidates: Array<[string, string[]]> =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : [
          ["wl-copy", []],
          ["xclip", ["-selection", "clipboard"]],
          ["xsel", ["--clipboard", "--input"]],
        ];

  for (const [cmd, args] of candidates) {
    if (await tryCommand(cmd, args, text)) {
      return true;
    }
  }
  return false;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  // 1. Always emit OSC 52 for terminal-native clipboard support
  writeOsc52(text);

  // 2. Also write to OS clipboard so Ctrl+V works outside the terminal
  await copyToSystemClipboard(text);
  return true;
}
