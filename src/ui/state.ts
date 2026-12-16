import type {
  AiriSessionEvent,
  MessageContentBlock,
  SessionMessage,
  TokenUsage,
  ToolResultPayload,
} from "../engine/events.ts";

export interface TranscriptMeta {
  model: string;
  durationMs?: number;
  tokensPerSec?: number;
}

export interface TranscriptEntry {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  thinking?: string;
  tools?: ToolRunItem[];
  streaming?: boolean;
  error?: boolean;
  meta?: TranscriptMeta;
}

export interface ToolRunItem {
  toolCallId: string;
  toolName: string;
  argsPreview: string;
  status: "running" | "done" | "error";
  outputPreview: string;
  durationMs?: number;
}

export interface SessionPickerItem {
  path: string;
  label: string;
}

export interface SessionPickerState {
  loading: boolean;
  items: SessionPickerItem[];
  highlighted: string;
}

export interface AiriUiState {
  sessionId: string;
  sessionName: string | null;
  modelLabel: string;
  thinkingLevel: string;
  cwd: string;
  repoLabel: string;
  draft: string;
  queueMode: "steer" | "followUp";
  phase: "idle" | "streaming" | "compacting" | "retrying" | "aborting";
  statusDetail: string;
  entries: TranscriptEntry[];
  tools: ToolRunItem[];
  steeringQueue: string[];
  followUpQueue: string[];
  usage: TokenUsage | null;
  runStartedAt: number | null;
  lastDurationMs: number | null;
  streamedChars: number;
  /** Whether thinking blocks and tool runs are expanded in the transcript. */
  detailsExpanded: boolean;
  /** Highlighted row in the slash-command palette. */
  commandMenuIndex: number;
  /** Whether Escape hid the palette for the current draft. */
  commandMenuDismissed: boolean;
  /** Open session picker, or null when /resume is closed. */
  sessionPicker: SessionPickerState | null;
  /** Monotonic counter incremented when streaming text/tool buffers change. */
  revision: number;
}

export function createInitialUiState(meta: {
  sessionId: string;
  sessionName?: string | null;
  modelLabel: string;
  thinkingLevel: string;
  cwd: string;
  repoLabel?: string;
}): AiriUiState {
  return {
    sessionId: meta.sessionId,
    sessionName: meta.sessionName ?? null,
    modelLabel: meta.modelLabel,
    thinkingLevel: meta.thinkingLevel,
    cwd: meta.cwd,
    repoLabel: meta.repoLabel ?? meta.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "workspace",
    draft: "",
    queueMode: "steer",
    phase: "idle",
    statusDetail: "Ready",
    entries: [],
    tools: [],
    steeringQueue: [],
    followUpQueue: [],
    usage: null,
    runStartedAt: null,
    lastDurationMs: null,
    streamedChars: 0,
    detailsExpanded: false,
    commandMenuIndex: 0,
    commandMenuDismissed: false,
    sessionPicker: null,
    revision: 0,
  };
}

/** Clears per-session view state after /new or /resume. */
export function resetUiStateForSession(
  state: AiriUiState,
  meta: {
    sessionId: string;
    sessionName?: string | null;
    modelLabel: string;
    thinkingLevel: string;
  },
): void {
  state.sessionId = meta.sessionId;
  state.sessionName = meta.sessionName ?? null;
  state.modelLabel = meta.modelLabel;
  state.thinkingLevel = meta.thinkingLevel;
  state.draft = "";
  state.queueMode = "steer";
  state.phase = "idle";
  state.statusDetail = "Ready";
  state.entries = [];
  state.tools = [];
  state.steeringQueue = [];
  state.followUpQueue = [];
  state.usage = null;
  state.runStartedAt = null;
  state.lastDurationMs = null;
  state.streamedChars = 0;
  state.detailsExpanded = false;
  state.commandMenuIndex = 0;
  state.commandMenuDismissed = false;
  state.sessionPicker = null;
  state.revision++;
}

/** Rebuilds the visible transcript from persisted user/assistant messages. */
export function loadSessionHistory(state: AiriUiState, messages: SessionMessage[]): void {
  state.entries = [];
  state.tools = [];
  for (const message of messages) {
    reconcileCompletedMessage(state, message);
  }
  state.revision++;
}

function extractTextFromContent(content: string | MessageContentBlock[]): {
  text: string;
  thinking: string;
} {
  if (typeof content === "string") {
    return { text: content, thinking: "" };
  }
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text);
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      thinkingParts.push(block.thinking);
    }
  }
  return {
    text: textParts.join(""),
    thinking: thinkingParts.join(""),
  };
}

function formatToolPayload(payload?: ToolResultPayload): string {
  if (!payload?.content?.length) return "";
  const joined = payload.content
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
  if (!joined) return "";
  const lines = joined.split(/\r?\n/);
  const tail = lines.slice(-2).join(" | ");
  return tail.length > 120 ? `${tail.slice(0, 117)}...` : tail;
}

function formatArgsPreview(args?: Record<string, unknown>): string {
  if (!args || Object.keys(args).length === 0) return "";
  try {
    const raw = JSON.stringify(args);
    return raw.length > 84 ? `${raw.slice(0, 81)}...` : raw;
  } catch {
    return "";
  }
}

export function appendSystemNotice(state: AiriUiState, message: string, error = false): void {
  state.entries.push({
    id: `sys_${Date.now()}_${state.entries.length}`,
    role: "system",
    text: message,
    error,
  });
  state.revision++;
}

function ensureStreamingAssistantEntry(state: AiriUiState): TranscriptEntry {
  const last = state.entries[state.entries.length - 1];
  if (last && last.role === "assistant" && last.streaming) {
    return last;
  }
  const entry: TranscriptEntry = {
    id: `ast_${Date.now()}_${state.entries.length}`,
    role: "assistant",
    text: "",
    thinking: "",
    streaming: true,
  };
  state.entries.push(entry);
  return entry;
}

function ensureTurnToolsTarget(state: AiriUiState): ToolRunItem[] {
  const last = state.entries[state.entries.length - 1];
  const target =
    last && last.role === "assistant" ? last : ensureStreamingAssistantEntry(state);
  target.tools ??= [];
  return target.tools;
}

function findToolItem(state: AiriUiState, toolCallId: string): ToolRunItem | undefined {
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const found = state.entries[i]?.tools?.find((t) => t.toolCallId === toolCallId);
    if (found) return found;
  }
  return state.tools.find((t) => t.toolCallId === toolCallId);
}

function reconcileCompletedMessage(state: AiriUiState, message: SessionMessage): void {
  if (message.role === "user") {
    const { text } = extractTextFromContent(message.content);
    const last = state.entries[state.entries.length - 1];
    if (last && last.role === "user" && last.text === text) {
      return;
    }
    state.entries.push({
      id: `usr_${Date.now()}_${state.entries.length}`,
      role: "user",
      text,
    });
    return;
  }

  if (message.role === "assistant") {
    const { text, thinking } = extractTextFromContent(message.content);
    const finalText =
      text ||
      (message.errorMessage ? `Error: ${message.errorMessage}` : "");
    const last = state.entries[state.entries.length - 1];
    if (last && last.role === "assistant" && last.streaming) {
      last.text = finalText;
      last.thinking = thinking || last.thinking;
      last.streaming = false;
      last.error = Boolean(message.errorMessage || message.stopReason === "error");
    } else if (finalText || thinking) {
      state.entries.push({
        id: `ast_${Date.now()}_${state.entries.length}`,
        role: "assistant",
        text: finalText,
        thinking: thinking || undefined,
            streaming: false,
        error: Boolean(message.errorMessage || message.stopReason === "error"),
      });
        }
  }
}

/**
 * Computes compact footer telemetry ("793 tokens · 529 tok/s · 1.5s").
 */
export function formatRunMetrics(state: AiriUiState, now = Date.now()): string {
  const elapsedMs =
    state.phase !== "idle" && state.runStartedAt !== null
      ? Math.max(1, now - state.runStartedAt)
      : state.lastDurationMs;

  const reportedTokens = state.usage?.output ?? state.usage?.totalTokens ?? 0;
  const approxTokens = reportedTokens > 0 ? reportedTokens : Math.round(state.streamedChars / 4);

  if (!elapsedMs && approxTokens === 0) {
    return "";
  }

  const parts: string[] = [];
  if (approxTokens > 0) {
    parts.push(`${approxTokens} tokens`);
  }
  if (elapsedMs && elapsedMs > 0) {
    const secs = elapsedMs / 1000;
    if (approxTokens > 0 && secs >= 0.05) {
      parts.push(`${Math.round(approxTokens / secs)} tok/s`);
    }
    parts.push(`${secs.toFixed(1)}s`);
  }
  return parts.join(" · ");
}

/**
 * Pure event reducer mapping session events onto AiriUiState.
 */
export function applySessionEvent(state: AiriUiState, event: AiriSessionEvent): void {
  switch (event.type) {
    case "agent_start":
      state.phase = "streaming";
      state.statusDetail = "Thinking...";
      state.runStartedAt = Date.now();
      state.lastDurationMs = null;
      state.streamedChars = 0;
      state.revision++;
      break;

    case "turn_start":
      state.phase = "streaming";
      state.statusDetail = "Responding...";
      state.revision++;
      break;

    case "message_start": {
      const msg = event.message as SessionMessage | undefined;
      if (msg?.role === "user") {
        const { text } = extractTextFromContent(msg.content);
        state.entries.push({
          id: `usr_${Date.now()}_${state.entries.length}`,
          role: "user",
          text,
        });
      } else if (msg?.role === "assistant") {
        ensureStreamingAssistantEntry(state);
      }
      state.revision++;
      break;
    }

    case "message_update": {
      if (event.usage) {
        state.usage = event.usage as TokenUsage;
      }
      const deltaEvent = event.assistantMessageEvent as
        | { type: string; delta?: string; content?: string; toolName?: string }
        | undefined;
      if (!deltaEvent) break;

      const entry = ensureStreamingAssistantEntry(state);
      if (deltaEvent.type === "text_delta" && typeof deltaEvent.delta === "string") {
        entry.text += deltaEvent.delta;
        state.streamedChars += deltaEvent.delta.length;
        state.statusDetail = "Streaming...";
      } else if (deltaEvent.type === "text_end" && typeof deltaEvent.content === "string") {
        entry.text = deltaEvent.content;
      } else if (deltaEvent.type === "thinking_delta" && typeof deltaEvent.delta === "string") {
        entry.thinking = (entry.thinking ?? "") + deltaEvent.delta;
        state.streamedChars += deltaEvent.delta.length;
        state.statusDetail = "Reasoning...";
      } else if (deltaEvent.type === "thinking_end" && typeof deltaEvent.content === "string") {
        entry.thinking = deltaEvent.content;
      } else if (deltaEvent.type === "toolcall_start" && deltaEvent.toolName) {
        state.statusDetail = `Preparing ${deltaEvent.toolName}...`;
      }
      state.revision++;
      break;
    }

    case "message_end": {
      const msg = event.message as SessionMessage | undefined;
      if (msg) {
        reconcileCompletedMessage(state, msg);
      }
      state.revision++;
      break;
    }

    case "tool_execution_start": {
      const toolCallId = String(event.toolCallId);
      const toolName = String(event.toolName);
      const argsPreview = formatArgsPreview(event.args as Record<string, unknown> | undefined);
      const existing = findToolItem(state, toolCallId);
      if (existing) {
        existing.status = "running";
        existing.argsPreview = argsPreview;
      } else {
        const item: ToolRunItem = {
          toolCallId,
          toolName,
          argsPreview,
          status: "running",
          outputPreview: "",
        };
        ensureTurnToolsTarget(state).push(item);
        state.tools.push(item);
      }
      state.statusDetail = `Running ${toolName}`;
      state.revision++;
      break;
    }

    case "tool_execution_update": {
      const toolCallId = String(event.toolCallId);
      const item = findToolItem(state, toolCallId);
      if (item) {
        item.outputPreview = formatToolPayload(event.partialResult as ToolResultPayload | undefined);
      }
      state.revision++;
      break;
    }

    case "tool_execution_end": {
      const toolCallId = String(event.toolCallId);
      const item = findToolItem(state, toolCallId);
      const outputPreview = formatToolPayload(event.result as ToolResultPayload | undefined);
      const status = event.isError ? "error" : "done";
      const durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
      if (item) {
        item.status = status;
        item.outputPreview = outputPreview || item.outputPreview;
        item.durationMs = durationMs;
      } else {
        const created: ToolRunItem = {
          toolCallId,
          toolName: String(event.toolName ?? "tool"),
          argsPreview: "",
          status,
          outputPreview,
          durationMs,
        };
        ensureTurnToolsTarget(state).push(created);
        state.tools.push(created);
      }
      state.revision++;
      break;
    }

    case "queue_update": {
      state.steeringQueue = Array.isArray(event.steering) ? [...event.steering.map(String)] : [];
      state.followUpQueue = Array.isArray(event.followUp) ? [...event.followUp.map(String)] : [];
      state.revision++;
      break;
    }

    case "compaction_start": {
      state.phase = "compacting";
      state.statusDetail = `Compacting (${String(event.reason ?? "auto")})...`;
      state.revision++;
      break;
    }

    case "compaction_end": {
      if (event.aborted) {
        appendSystemNotice(state, "Context compaction aborted.");
      } else if (event.errorMessage) {
        appendSystemNotice(state, `Compaction failed: ${String(event.errorMessage)}`, true);
      } else {
        const res = event.result as
          | { tokensBefore?: number; estimatedTokensAfter?: number }
          | undefined;
        const detail =
          res?.tokensBefore && res?.estimatedTokensAfter
            ? ` (${res.tokensBefore} -> ~${res.estimatedTokensAfter} tokens)`
            : "";
        appendSystemNotice(state, `Context compacted${detail}.`);
      }
      state.statusDetail = event.willRetry ? "Retrying after compaction..." : "Ready";
      state.revision++;
      break;
    }

    case "auto_retry_start": {
      state.phase = "retrying";
      const attempt = Number(event.attempt ?? 1);
      const maxAttempts = Number(event.maxAttempts ?? 3);
      const delayMs = Number(event.delayMs ?? 0);
      state.statusDetail = `Retry ${attempt}/${maxAttempts} in ${delayMs}ms`;
      state.revision++;
      break;
    }

    case "auto_retry_end": {
      if (!event.success && event.finalError) {
        appendSystemNotice(state, `Retry exhausted: ${String(event.finalError)}`, true);
      }
      state.revision++;
      break;
    }

    case "summarization_retry_scheduled": {
      state.phase = "retrying";
      state.statusDetail = `Compaction retry ${String(event.attempt ?? 1)}/${String(event.maxAttempts ?? 3)}`;
      state.revision++;
      break;
    }

    case "agent_end": {
      if (event.willRetry) {
        state.phase = "retrying";
        state.statusDetail = "Scheduling retry...";
      }
      state.revision++;
      break;
    }

    case "agent_settled": {
      if (state.runStartedAt !== null) {
        state.lastDurationMs = Math.max(1, Date.now() - state.runStartedAt);
        state.runStartedAt = null;
      }
      state.phase = "idle";
      state.statusDetail = event.aborted ? "Aborted" : "Ready";

      const durationMs = state.lastDurationMs ?? undefined;
      const reportedTokens = state.usage?.output ?? state.usage?.totalTokens ?? 0;
      const approxTokens = reportedTokens > 0 ? reportedTokens : Math.round(state.streamedChars / 4);
      const tokensPerSec =
        durationMs && durationMs >= 50 && approxTokens > 0
          ? approxTokens / (durationMs / 1000)
          : undefined;

      for (let i = state.entries.length - 1; i >= 0; i--) {
        const entry = state.entries[i];
        if (entry?.role === "assistant") {
          entry.streaming = false;
          if (!entry.meta) {
            entry.meta = {
              model: state.modelLabel,
              durationMs,
              tokensPerSec,
            };
          }
          break;
        }
      }
      state.revision++;
      break;
    }

    case "session_info_changed": {
      state.sessionName = typeof event.name === "string" && event.name ? event.name : null;
      state.revision++;
      break;
    }

    case "thinking_level_changed": {
      state.thinkingLevel = String(event.level ?? "off");
      state.revision++;
      break;
    }

    default:
      break;
  }
}

/**
 * Formats the transcript and tool execution activity as clean Markdown for
 * Airi's borderless ScrollArea.
 */
export function buildTranscriptMarkdown(state: AiriUiState): string {
  const sections: string[] = [];

  if (state.entries.length === 0 && state.tools.length === 0) {
    sections.push(
      `Ask about \`${state.repoLabel}\`, edit files, or run commands. Type \`/help\` for commands.`,
    );
  }

  for (const entry of state.entries) {
    if (entry.role === "user") {
      sections.push(`> **›** ${entry.text.replace(/\r?\n/g, "\n> ")}`);
    } else if (entry.role === "assistant") {
      const parts: string[] = [];
      if (entry.thinking) {
        const preview =
          entry.thinking.length > 220
            ? `${entry.thinking.slice(0, 217)}...`
            : entry.thinking;
        parts.push(`*${preview.replace(/\r?\n/g, " ")}*`);
      }
      parts.push(entry.text || (entry.streaming ? "*thinking...*" : ""));
      sections.push(parts.filter(Boolean).join("\n\n"));
    } else {
      const prefix = entry.error ? "**error**" : "**info**";
      sections.push(`${prefix} · ${entry.text}`);
    }
  }

  if (state.tools.length > 0) {
    const recentTools = state.tools.slice(-6);
    const toolLines = recentTools.map((tool) => {
      const icon =
        tool.status === "running"
          ? "◉"
          : tool.status === "error"
            ? "✕"
            : "✓";
      const dur = tool.durationMs !== undefined ? ` · ${tool.durationMs}ms` : "";
      const args = tool.argsPreview ? ` \`${tool.argsPreview}\`` : "";
      const out = tool.outputPreview ? `\n  > ${tool.outputPreview}` : "";
      return `- ${icon} **${tool.toolName}**${dur}${args}${out}`;
    });
    sections.push(toolLines.join("\n"));
  }

  return sections.join("\n\n");
}
