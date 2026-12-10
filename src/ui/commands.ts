import type { AiriSessionStats } from "../engine/events.ts";
import type { SessionSummary } from "../engine/runtime.ts";

export interface AiriSlashCommand {
  name: string;
  description: string;
  argumentHint?: string;
}

/**
 * Every slash command the Airi TUI handles. Shared by the autocomplete palette,
 * /help, and tests so labels never drift from the dispatcher.
 */
export const AIRI_SLASH_COMMANDS: readonly AiriSlashCommand[] = [
  { name: "new", description: "Start a new session" },
  { name: "resume", description: "Resume another session" },
  {
    name: "name",
    description: "Set the session display name, or show the current name",
    argumentHint: "[name]",
  },
  { name: "session", description: "Show current session information and statistics" },
  { name: "compact", description: "Compact the current context" },
  { name: "abort", description: "Abort the active run" },
  { name: "clear", description: "Clear the transcript view" },
  { name: "help", description: "Show commands and shortcuts" },
  { name: "quit", description: "Exit Airi" },
];

export interface ParsedSlashCommand {
  name: string;
  args: string;
}

/**
 * Splits "/name My Session" into a lowercased command token and case-preserved
 * arguments.
 */
export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/([^\s]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  return {
    name: (match[1] ?? "").toLowerCase(),
    args: (match[2] ?? "").trim(),
  };
}

/** The command token being typed, or null once arguments have started. */
export function getSlashCommandQuery(input: string): string | null {
  const match = /^\/([^\s]*)$/.exec(input);
  return match ? (match[1] ?? "").toLowerCase() : null;
}

/** Commands matching the current prefix; all commands for a bare "/". */
export function matchSlashCommands(input: string): readonly AiriSlashCommand[] {
  const query = getSlashCommandQuery(input);
  if (query === null) return [];
  return AIRI_SLASH_COMMANDS.filter((command) => command.name.startsWith(query));
}

/** What Enter inserts for a highlighted command. */
export function completeSlashCommand(command: AiriSlashCommand): string {
  return `/${command.name}${command.argumentHint ? " " : ""}`;
}

export function formatSlashCommandsHelp(): string {
  const lines = AIRI_SLASH_COMMANDS.map((command) => {
    const usage = `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}`;
    return `${usage} — ${command.description}`;
  });
  return `Commands:\n${lines.join("\n")}`;
}

export interface SessionStatsMeta {
  sessionName?: string | null;
  cwd: string;
  modelLabel: string;
  thinkingLevel: string;
}

function grouped(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Formats /session output as transcript-friendly Markdown. */
export function formatSessionStats(stats: AiriSessionStats, meta: SessionStatsMeta): string {
  const lines: string[] = ["**Session info**"];
  lines.push(`- Name: ${meta.sessionName || "(none)"}`);
  lines.push(`- ID: \`${stats.sessionId}\``);
  lines.push(`- File: ${stats.sessionFile ? `\`${stats.sessionFile}\`` : "In-memory"}`);
  lines.push(`- Workspace: \`${meta.cwd}\``);
  const thinking = meta.thinkingLevel !== "off" ? ` · thinking:${meta.thinkingLevel}` : "";
  lines.push(`- Model: ${meta.modelLabel}${thinking}`);
  lines.push(
    `- Messages: ${grouped(stats.totalMessages)} total · ${grouped(stats.userMessages)} user · ${grouped(stats.assistantMessages)} assistant`,
  );
  lines.push(
    `- Tools: ${grouped(stats.toolCalls)} calls · ${grouped(stats.toolResults)} results`,
  );
  lines.push(
    `- Tokens: ${grouped(stats.tokens.input)} input · ${grouped(stats.tokens.output)} output · ${grouped(stats.tokens.cacheRead)} cache read · ${grouped(stats.tokens.cacheWrite)} cache write · ${grouped(stats.tokens.total)} total`,
  );
  if (stats.cost > 0) {
    lines.push(`- Cost: $${stats.cost.toFixed(3)}`);
  }
  if (stats.contextUsage && stats.contextUsage.tokens !== null) {
    const percent =
      stats.contextUsage.percent !== null ? ` (${stats.contextUsage.percent.toFixed(1)}%)` : "";
    lines.push(
      `- Context: ${grouped(stats.contextUsage.tokens)} / ${grouped(stats.contextUsage.contextWindow)} tokens${percent}`,
    );
  }
  return lines.join("\n");
}

/** One-line label for the /resume picker. */
export function formatSessionPickerLabel(
  summary: SessionSummary,
  currentPath?: string,
  maxLength = 96,
): string {
  const identity = summary.name
    ? `${summary.name.replace(/\s+/g, " ").trim()} — ${summary.id.slice(0, 8)}`
    : summary.id.slice(0, 8);
  const current = currentPath && summary.path === currentPath ? " (current)" : "";
  const firstMessage = summary.firstMessage.replace(/\s+/g, " ").trim();
  const first =
    firstMessage && firstMessage !== "(empty session)" ? ` — ${firstMessage}` : "";
  const label = `${identity}${current} · ${summary.messageCount} msgs${first}`;
  return label.length > maxLength ? `${label.slice(0, maxLength - 3)}...` : label;
}
