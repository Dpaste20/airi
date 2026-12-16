import {
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { buildAiriSystemPrompt, formatAiriError } from "./branding.ts";
import type {
  AiriSessionEvent,
  AiriSessionStats,
  SessionEventListener,
  SessionMessage,
} from "./events.ts";
import { resolveAiriPaths, type AiriPaths } from "./paths.ts";
import { builtinAiriTools } from "./tools/index.ts";

export interface AiriRuntimeOptions {
  cwd?: string;
  /** Start a brand-new session instead of continuing the most recent one. */
  newSession?: boolean;
  /** Open a specific persisted session file path. */
  sessionFile?: string;
  /** Keep session strictly in-memory (no JSONL persistence). */
  inMemory?: boolean;
  /** Enable codemode + tool_search built-in extensions (default: true). */
  enableCodemode?: boolean;
  /** Enable opt-in MCP server extension (loads ~/.airi/agent/mcp.json). */
  enableMcp?: boolean;
  /** Explicit tool exclusions passed to createAgentSession. */
  excludeTools?: string[];
  /** Optional extra custom tools registered by Airi (merged with builtinAiriTools). */
  customTools?: Parameters<typeof createAgentSession>[0] extends { customTools?: infer T } ? T : never;
}

export interface SessionSummary {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  firstMessage: string;
  messageCount: number;
  modified: Date;
}

/**
 * AiriRuntime owns the Pi SDK boundary:
 * - Forces Airi-owned agentDir & sessionDir (~/.airi/agent)
 * - Injects Airi's system prompt via DefaultResourceLoader
 * - Registers Airi's built-in tools (src/engine/tools/)
 * - Enables Pi codemode + tool_search by default (and MCP via --mcp)
 * - Rebinds UI event subscriptions whenever a session is replaced
 */
export class AiriRuntime {
  readonly paths: AiriPaths;
  readonly cwd: string;
  private readonly options: AiriRuntimeOptions;
  private modelRuntime: Awaited<ReturnType<typeof ModelRuntime.create>> | null = null;
  private currentSession: AgentSession | null = null;
  private sessionUnsubscribe: (() => void) | null = null;
  private readonly listeners = new Set<SessionEventListener>();
  private streaming = false;
  private modelFallbackNotice: string | null = null;

  constructor(options: AiriRuntimeOptions = {}) {
    this.paths = resolveAiriPaths();
    this.cwd = options.cwd ?? process.cwd();
    this.options = options;
  }

  get session(): AgentSession {
    if (!this.currentSession) {
      throw new Error("Airi session is not initialized. Call start() first.");
    }
    return this.currentSession;
  }

  get isStreaming(): boolean {
    return this.streaming;
  }

  get fallbackNotice(): string | null {
    return this.modelFallbackNotice;
  }

  get sessionId(): string {
    return this.currentSession?.sessionId ?? "uninitialized";
  }

  get sessionName(): string | undefined {
    return this.currentSession?.sessionName;
  }

  get sessionFile(): string | undefined {
    return this.currentSession?.sessionFile;
  }

  /** Current branch history in the UI's structural message shape. */
  get history(): SessionMessage[] {
    const messages = this.currentSession?.messages ?? [];
    const history: SessionMessage[] = [];
    for (const raw of messages) {
      const message = raw as unknown as SessionMessage;
      if (message.role !== "user" && message.role !== "assistant") continue;
      history.push({
        role: message.role,
        content: message.content ?? "",
        ...(message.timestamp !== undefined ? { timestamp: message.timestamp } : {}),
        ...(message.stopReason !== undefined ? { stopReason: message.stopReason } : {}),
        ...(message.errorMessage !== undefined ? { errorMessage: message.errorMessage } : {}),
      });
    }
    return history;
  }

  get modelLabel(): string {
    const model = this.currentSession?.model;
    if (!model) return "default";
    return typeof model === "object" && "id" in model ? String(model.id) : String(model);
  }

  get thinkingLevel(): string {
    return String(this.currentSession?.thinkingLevel ?? "off");
  }

  /**
   * Register a stable UI listener that automatically survives session
   * replacement (newSession / switchSession).
   */
  subscribe(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async start(): Promise<void> {
    this.modelRuntime ??= await ModelRuntime.create();

    const sessionDir = this.paths.sessionDirFor(this.cwd);
    let sessionManager: ReturnType<typeof SessionManager.create>;

    if (this.options.inMemory) {
      sessionManager = SessionManager.inMemory();
    } else if (this.options.sessionFile) {
      sessionManager = SessionManager.open(this.options.sessionFile, sessionDir);
    } else if (this.options.newSession) {
      sessionManager = SessionManager.create(this.cwd, sessionDir);
    } else {
      sessionManager = SessionManager.continueRecent(this.cwd, sessionDir);
    }

    await this.attachSession(sessionManager);
  }

  async listSessions(): Promise<SessionSummary[]> {
    const sessionDir = this.paths.sessionDirFor(this.cwd);
    const items = await SessionManager.list(this.cwd, sessionDir);
    return items.map((info) => ({
      id: info.id,
      path: info.path,
      cwd: info.cwd,
      ...(info.name ? { name: info.name } : {}),
      firstMessage: info.firstMessage ?? "(empty session)",
      messageCount: info.messageCount,
      modified: info.modified,
    }));
  }

  /** Persist a display name for the active session, returning the normalized value. */
  setSessionName(name: string): string | undefined {
    this.session.setSessionName(name);
    return this.currentSession?.sessionName;
  }

  getSessionStats(): AiriSessionStats {
    const stats = this.session.getSessionStats();
    return {
      ...(stats.sessionFile ? { sessionFile: stats.sessionFile } : {}),
      sessionId: stats.sessionId,
      userMessages: stats.userMessages,
      assistantMessages: stats.assistantMessages,
      toolCalls: stats.toolCalls,
      toolResults: stats.toolResults,
      totalMessages: stats.totalMessages,
      tokens: {
        input: stats.tokens.input,
        output: stats.tokens.output,
        cacheRead: stats.tokens.cacheRead,
        cacheWrite: stats.tokens.cacheWrite,
        total: stats.tokens.total,
      },
      cost: stats.cost,
      ...(stats.contextUsage ? { contextUsage: stats.contextUsage } : {}),
    };
  }

  /**
   * Replaces the active AgentSession with a fresh persistent session and
   * cleanly rebinds all event subscriptions.
   */
  async newSession(): Promise<void> {
    const sessionDir = this.paths.sessionDirFor(this.cwd);
    const manager = this.options.inMemory
      ? SessionManager.inMemory()
      : SessionManager.create(this.cwd, sessionDir);
    await this.attachSession(manager);
  }

  /**
   * Replaces the active AgentSession with a previously persisted session
   * and rebinds subscriptions.
   */
  async switchSession(sessionPath: string): Promise<void> {
    const sessionDir = this.paths.sessionDirFor(this.cwd);
    const manager = SessionManager.open(sessionPath, sessionDir);
    await this.attachSession(manager);
  }

  /**
   * Submit user input:
   * - When idle: runs session.prompt(text)
   * - When streaming: routes to steer() or followUp() based on queueMode
   */
  async submit(text: string, queueMode: "steer" | "followUp" = "steer"): Promise<"prompted" | "queued" | "handled"> {
    const trimmed = text.trim();
    if (!trimmed) return "handled";

    const session = this.session;
    if (this.streaming) {
      const outcome =
        queueMode === "followUp"
          ? await session.followUp(trimmed)
          : await session.steer(trimmed);
      return outcome === "handled" ? "handled" : "queued";
    }

    this.streaming = true;
    try {
      await session.prompt(trimmed);
      return "prompted";
    } catch (error) {
      this.streaming = false;
      throw new Error(formatAiriError(error));
    }
  }

  async abort(): Promise<void> {
    if (!this.currentSession) return;
    await this.currentSession.abort();
    this.streaming = false;
  }

  async compact(): Promise<void> {
    if (!this.currentSession) return;
    await this.currentSession.compact();
  }

  dispose(): void {
    this.detachCurrentSession();
  }

  private async attachSession(
    sessionManager: ReturnType<typeof SessionManager.create>,
  ): Promise<void> {
    this.detachCurrentSession();

    const codemodeEnabled = this.options.enableCodemode !== false;
    const extensionFactories = [];
    if (codemodeEnabled) {
      extensionFactories.push(
        createCodemodeExtension({ mode: "on" }),
        createToolSearchExtension(),
      );
    }
    if (this.options.enableMcp) {
      extensionFactories.push(createMcpExtension());
    }

    const resourceLoader = new DefaultResourceLoader({
      cwd: this.cwd,
      agentDir: this.paths.agentDir,
      systemPromptOverride: () => buildAiriSystemPrompt(this.cwd, this.paths.agentDir),
      // Prevent upstream ~/.pi/agent or project APPEND_SYSTEM.md from leaking in.
      appendSystemPromptOverride: () => [],
      ...(extensionFactories.length > 0 ? { extensionFactories } : {}),
    });
    await resourceLoader.reload();

    const settingsManager = SettingsManager.create(this.cwd, this.paths.agentDir);
    if (codemodeEnabled) {
      // Codemode and tool_search are registered inactive by Pi unless enabled in defaultTools.
      settingsManager.applyOverrides({ defaultTools: ["+codemode", "+tool_search"] });
    }

    const mergedCustomTools = [
      ...builtinAiriTools,
      ...(this.options.customTools ?? []),
    ];

    const { session, modelFallbackMessage } = await createAgentSession({
      cwd: this.cwd,
      modelRuntime: this.modelRuntime ?? undefined,
      settingsManager,
      sessionManager,
      resourceLoader,
      customTools: mergedCustomTools,
      ...(this.options.excludeTools ? { excludeTools: this.options.excludeTools } : {}),
    });

    this.currentSession = session;
    this.modelFallbackNotice = modelFallbackMessage ?? null;
    this.streaming = false;

    // Subscribe BEFORE bindExtensions() or any prompt() so no events are missed.
    this.sessionUnsubscribe = session.subscribe((rawEvent) => {
      const event = rawEvent as unknown as AiriSessionEvent;
      if (event.type === "agent_start") {
        this.streaming = true;
      } else if (event.type === "agent_settled") {
        this.streaming = false;
      }
      for (const listener of this.listeners) {
        listener(event);
      }
    });

    // Required when MCP or lifecycle extensions connect on session_start.
    if (typeof session.bindExtensions === "function") {
      await session.bindExtensions({});
    }
  }

  private detachCurrentSession(): void {
    if (this.sessionUnsubscribe) {
      this.sessionUnsubscribe();
      this.sessionUnsubscribe = null;
    }
    if (this.currentSession) {
      this.currentSession.dispose();
      this.currentSession = null;
    }
    this.streaming = false;
  }
}
