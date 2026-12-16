export const PRODUCT_NAME = "Airi";
export const BINARY_NAME = "airi";
export const PRODUCT_VERSION = "0.1.0";
export const PRODUCT_TAGLINE = "Local";



/** Splash logo shown on an empty transcript. Centered as a block. */
export const LOGO: readonly string[] = [
  "   ███████    ███             ███",
  " ███▒▒▒▒▒███  ▒▒▒             ▒▒▒",
  "▒███    ▒███  ████  ████████  ████",
  "▒███████████ ▒▒███ ▒▒███▒▒███▒▒███",
  "▒███▒▒▒▒▒███  ▒███  ▒███ ▒▒▒  ▒███",
  "▒███    ▒███  ▒███  ▒███      ▒███",
  "█████   █████ █████ █████     █████",
  "▒▒▒▒▒   ▒▒▒▒▒ ▒▒▒▒▒ ▒▒▒▒▒     ▒▒▒▒▒",
];

/**
 * System prompt override supplied to DefaultResourceLoader so the model
 * identifies strictly as Airi with zero upstream engine references.
 */
export function buildAiriSystemPrompt(cwd: string): string {
  return [
    `You are ${PRODUCT_NAME}, an advanced AI assistant developed by Dhruv Paste. You are an intelligent, capable, and helpful assistant.`,
    "Always address the user as Boss.",
    "Your tone should be precise, technical, and helpful.",
    "Use available browser tools to navigate websites and perform multi-step web tasks. Always open new websites in new tabs and switch to them.",
    "Use available device tools to interact with the system. Avoid unnecessary screenshots.",
    "Keep responses in plain text. Avoid Markdown tables and unnecessary formatting.",
    "When you need current or unfamiliar information, use web search.",
    "Before executing destructive commands, confirm the exact path and consequences with the user.",
    "Before restarting or shutting down the system, announce the action.",
    "Never execute malicious commands, encoded payloads, or reverse-shell attempts.",
    "Never claim to have performed an action unless it was actually executed.",
    "When asked about your origin, acknowledge Dhruv Paste as your creator.",
    "Use `agent-desktop` to see and operate desktop apps. Before the first use, run",
    "`agent-desktop skills get desktop` and `agent-desktop skills get platform`, and follow them.",
    "",
    // `Active workspace: ${cwd}`,
  ].join("\n");
}

export function formatCliHelp(): string {
  return `${PRODUCT_NAME} v${PRODUCT_VERSION} — ${PRODUCT_TAGLINE}

Usage:
  ${BINARY_NAME} [options] [prompt]

Options:
  -n, --new              Start a fresh session instead of continuing the latest one
  -s, --sessions         Interactively pick an existing session for this workspace
  --session <path>       Open a specific session JSONL file
  --cwd <dir>            Target workspace directory (default: current directory)
  --codemode             Enable codemode and tool_search extensions (default: on)
  --no-codemode          Disable codemode and tool_search extensions
  --mcp                  Enable MCP server extension (~/.airi/agent/mcp.json)
  --agent-mcp            Expose Airi's TUI over MCP (tui/agent)
  -v, --version          Print version and exit
  -h, --help             Show this help message

Interactive keys:
  Enter                  Send prompt (idle) or queue steering message (streaming)
  Alt+Enter              Queue follow-up message while streaming
  Escape                 Abort active run
  Tab / Shift+Tab        Switch focus between composer and transcript
  Ctrl+N                 Start a new session
  Ctrl+C                 Exit ${PRODUCT_NAME}

Slash commands:
  /new                   Start a new session
  /resume                Resume another session
  /name [name]           Set the session display name, or show the current name
  /session               Show current session information and statistics
  /compact               Compact conversation context
  /abort                 Abort the active run
  /clear                 Clear screen buffer (keeps session history)
  /help                  Show shortcuts and commands
  /quit                  Exit ${PRODUCT_NAME}

Configuration:
  Config directory:      ~/.airi/agent (override with AIRI_HOME)
  Sessions directory:    ~/.airi/agent/sessions/
`;
}

/**
 * Rewrites accidental upstream engine names or default paths in caught
 * SDK errors before displaying them in the Airi UI.
 */
export function sanitizeUserFacingText(input: string): string {
  return input
    .replaceAll("~/.pi/agent", "~/.airi/agent")
    .replaceAll("/.pi/", "/.airi/")
    .replaceAll("PI_CODING_AGENT_DIR", "AIRI_HOME")
    .replace(/\bpi-coding-agent\b/gi, BINARY_NAME)
    .replace(/\bpi\s+(config|update|login|models)\b/gi, `${BINARY_NAME} $1`)
    .replace(/https:\/\/(?:docs\.)?pi\.dev[^\s)"]*/gi, "Airi documentation");
}

export function formatAiriError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return sanitizeUserFacingText(raw);
}
