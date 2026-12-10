/**
 * Narrow structural view of Pi SDK AgentSessionEvent records documented in
 * https://docs.pi.dev/latest/json and https://docs.pi.dev/latest/sdk.
 *
 * Keeping this type self-contained lets the UI layer and headless tests
 * import zero SDK runtime dependencies (and remain scriptc-checkable).
 */

export interface TokenUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

/** Structural mirror of the SDK's SessionStats, kept free of engine imports. */
export interface AiriSessionStats {
  sessionFile?: string;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
}

export interface TextContentBlock {
  type: "text";
  text: string;
}

export interface ThinkingContentBlock {
  type: "thinking";
  thinking: string;
}

export interface ToolCallContentBlock {
  type: "toolCall";
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
}

export type MessageContentBlock =
  | TextContentBlock
  | ThinkingContentBlock
  | ToolCallContentBlock
  | { type: string; [key: string]: unknown };

export interface SessionMessage {
  role: "user" | "assistant" | "toolResult" | string;
  content: string | MessageContentBlock[];
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
}

export type AssistantDeltaEvent =
  | { type: "start" }
  | { type: "text_start"; contentIndex: number }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "text_end"; contentIndex: number; content: string }
  | { type: "thinking_start"; contentIndex: number }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "thinking_end"; contentIndex: number; content: string }
  | { type: "toolcall_start"; contentIndex: number; id?: string; toolName?: string }
  | { type: "toolcall_delta"; contentIndex: number; delta: string }
  | { type: "toolcall_end"; contentIndex: number; toolCall?: { id: string; name: string; arguments?: Record<string, unknown> } }
  | { type: "done"; reason?: string; message?: SessionMessage }
  | { type: "error"; reason?: string; error?: string };

export interface ToolResultPayload {
  content?: Array<{ type: string; text?: string }>;
  details?: Record<string, unknown>;
}

export type AiriSessionEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages?: SessionMessage[]; willRetry?: boolean }
  | { type: "agent_settled"; aborted?: boolean }
  | { type: "turn_start" }
  | { type: "turn_end"; message?: SessionMessage; toolResults?: unknown[] }
  | { type: "message_start"; message: SessionMessage }
  | { type: "message_update"; usage?: TokenUsage; assistantMessageEvent: AssistantDeltaEvent }
  | { type: "message_end"; message: SessionMessage }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args?: Record<string, unknown> }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; args?: Record<string, unknown>; partialResult?: ToolResultPayload }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result?: ToolResultPayload; isError?: boolean; durationMs?: number }
  | { type: "queue_update"; steering: string[]; followUp: string[] }
  | { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" | string }
  | { type: "compaction_end"; reason: string; result?: { summary?: string; tokensBefore?: number; estimatedTokensAfter?: number }; aborted?: boolean; willRetry?: boolean; errorMessage?: string }
  | { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage?: string }
  | { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
  | { type: "summarization_retry_scheduled"; attempt: number; maxAttempts: number; delayMs: number; errorMessage?: string }
  | { type: "summarization_retry_attempt_start"; source: string; reason?: string }
  | { type: "summarization_retry_finished" }
  | { type: "session_info_changed"; name?: string }
  | { type: "thinking_level_changed"; level: string }
  | { type: string; [key: string]: unknown };

export type SessionEventListener = (event: AiriSessionEvent) => void;
