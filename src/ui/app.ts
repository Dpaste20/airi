import {
  center,
  createMarkdown,
  Dialog,
  drawLines,
  inset,
  Listbox,
  matchesShortcut,
  paint,
  runApp,
  ScrollArea,
  split,
  text,
  Textarea,
  truncate,
  widthOf,
  wrap,
  type Frame,
  type Key,
} from "tui";
import { agentServer } from "tui/agent";
import { formatAiriError, LOGO, PRODUCT_NAME } from "../engine/branding.ts";
import {
  appendSystemNotice,
  applySessionEvent,
  buildTranscriptMarkdown,
  createInitialUiState,
  formatRunMetrics,
  loadSessionHistory,
  resetUiStateForSession,
  type AiriUiState,
} from "./state.ts";
import {
  completeSlashCommand,
  formatSessionPickerLabel,
  formatSessionStats,
  formatSlashCommandsHelp,
  getSlashCommandQuery,
  matchSlashCommands,
  parseSlashCommand,
  type AiriSlashCommand,
} from "./commands.ts";
import { airiSurfaces, airiTheme } from "./theme.ts";
import type {
  AiriSessionEvent,
  AiriSessionStats,
  SessionEventListener,
  SessionMessage,
} from "../engine/events.ts";
import type { SessionSummary } from "../engine/runtime.ts";

export interface AiriController {
  readonly sessionId: string;
  readonly sessionName: string | undefined;
  readonly sessionFile: string | undefined;
  readonly history: SessionMessage[];
  readonly modelLabel: string;
  readonly thinkingLevel: string;
  readonly cwd: string;
  readonly isStreaming: boolean;
  readonly fallbackNotice: string | null;
  subscribe(listener: SessionEventListener): () => void;
  submit(input: string, queueMode: "steer" | "followUp"): Promise<"prompted" | "queued" | "handled">;
  abort(): Promise<void>;
  compact(): Promise<void>;
  newSession(): Promise<void>;
  listSessions(): Promise<SessionSummary[]>;
  switchSession(sessionPath: string): Promise<void>;
  setSessionName(name: string): string | undefined;
  getSessionStats(): AiriSessionStats;
  dispose(): void;
}

export interface CreateAiriViewOptions {
  state: AiriUiState;
  onSubmit: (value: string, mode: "steer" | "followUp") => void;
  onAbort: () => void;
  onNewSession: () => void;
  onResumeSession: (sessionPath: string) => void;
}

/**
 * Draws the logo as one block centered in `rect` (horizontally by its widest
 * row, vertically with the hint line), so the art's rows stay aligned.
 * Falls back to just the hint on terminals too small for the logo.
 */
function drawSplash(frame: Frame, rect: Frame["rect"], hint: string): void {
  const logoWidth = Math.max(...LOGO.map((line) => widthOf(line)));
  const fits = rect.columns >= logoWidth && rect.rows >= LOGO.length + 3;
  const blockRows = fits ? LOGO.length + 2 : 1;
  const top = rect.y + Math.max(0, Math.floor((rect.rows - blockRows) / 2));

  if (fits) {
    const x = rect.x + Math.floor((rect.columns - logoWidth) / 2);
    LOGO.forEach((line, i) => text(frame, x, top + i, line, frame.theme.primary, rect));
  }

  const hintText = truncate(hint, rect.columns);
  const hintX = rect.x + Math.floor((rect.columns - widthOf(hintText)) / 2);
  text(frame, hintX, top + (fits ? LOGO.length + 1 : 0), hintText, frame.theme.muted, rect);
}

/**
 * Borderless, high-contrast Airi chat renderer modeled on tui's
 * examples/assistant.ts:
 * - Clean 1-row top bar: bold "airi" on left, "repo · branch · model" right-aligned
 * - Borderless Markdown ScrollArea with stickToEnd (centered logo splash while empty)
 * - Elevated dark composer card (paint) with › accent chevron + auto-growing Textarea
 * - Single-row footer with key hints (left), live token/speed metrics (center), fps (right)
 */
export function createAiriView(options: CreateAiriViewOptions): {
  view: (frame: Frame) => void;
  keys: (key: Key) => boolean;
} {
  const { state, onSubmit, onAbort, onNewSession, onResumeSession } = options;
  let markdown: ReturnType<typeof createMarkdown> | null = null;

  function view(frame: Frame): void {
    markdown ??= createMarkdown(frame.styles, frame.theme);

    // 0. Deep obsidian canvas fill
    paint(frame, frame.rect, airiSurfaces.canvas);

    // Generous outer breathing room (1 row top/bottom, 2 cols left/right)
    const contentRect =
      frame.rect.columns >= 20 && frame.rect.rows >= 10
        ? inset(frame.rect, [1, 2])
        : frame.rect;

    const commandQuery = getSlashCommandQuery(state.draft);
    const commandMenuVisible = !state.commandMenuDismissed && commandQuery !== null;
    const commandMatches: readonly AiriSlashCommand[] = commandMenuVisible
      ? matchSlashCommands(state.draft)
      : [];
    const maxCommandRows = Math.max(
      1,
      Math.min(9, contentRect.rows - 8),
    );
    const commandRows = commandMenuVisible
      ? Math.min(Math.max(1, commandMatches.length), maxCommandRows)
      : 0;
    const selectedCommandIndex =
      commandMatches.length > 0
        ? Math.min(Math.max(0, state.commandMenuIndex), commandMatches.length - 1)
        : 0;
    const commandWindowStart = Math.max(
      0,
      Math.min(
        selectedCommandIndex - Math.floor(maxCommandRows / 2),
        Math.max(0, commandMatches.length - maxCommandRows),
      ),
    );

    const hasQueue = state.steeringQueue.length > 0 || state.followUpQueue.length > 0;
    const queueRows = hasQueue ? 1 : 0;

    // Grow the composer vertically with wrapped draft text (1..5 inner rows + 2 padding rows)
    const inputCols = Math.max(12, contentRect.columns - 6);
    const wrappedDraftLines = state.draft
      ? state.draft
          .split(/\r?\n/)
          .reduce((acc, line) => acc + Math.max(1, wrap(line, inputCols).length), 0)
      : 1;
    const composerInnerRows = Math.min(5, Math.max(1, wrappedDraftLines));
    const composerRows = composerInnerRows + 2;

    // Layout: Header (1), Gap (1), Transcript (flex), Gap (1), Queue (0|1),
    // Command palette (0..7), Composer (3..7), Gap (1), Footer (1)
    const [
      headerRect,
      _topGap,
      transcriptRect,
      _midGap,
      queueRect,
      commandRect,
      composerRect,
      _bottomGap,
      footerRect,
    ] = split(contentRect, "rows", [
      1,
      1,
      -1,
      1,
      queueRows,
      commandRows,
      composerRows,
      1,
      1,
    ]);

    // 1. Minimal 1-row top bar: "airi" on left, "repo · branch · model" right-aligned
    const brandTitle = state.sessionName
      ? `${PRODUCT_NAME.toLowerCase()} · ${state.sessionName}`
      : state.phase === "idle"
        ? `${PRODUCT_NAME.toLowerCase()} chat`
        : `${PRODUCT_NAME.toLowerCase()} chat  ·  ${state.statusDetail.toLowerCase()}`;
    text(
      frame,
      headerRect.x,
      headerRect.y,
      truncate(brandTitle, Math.max(8, Math.floor(headerRect.columns * 0.55))),
      frame.theme.heading,
      headerRect,
    );

    const rightMeta = [
      state.repoLabel,
      state.modelLabel,
      state.thinkingLevel !== "off" ? `thinking:${state.thinkingLevel}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const rightTruncated = truncate(rightMeta, Math.max(8, Math.floor(headerRect.columns * 0.45)));
    const rightX = Math.max(headerRect.x, headerRect.x + headerRect.columns - rightTruncated.length);
    text(frame, rightX, headerRect.y, rightTruncated, frame.theme.muted, headerRect);

    // 2. Elevated Composer Card (DRAWN BEFORE ScrollArea so Textarea takes initial focus)
    const composerBg = state.phase === "idle" ? airiSurfaces.composer : airiSurfaces.composerActive;
    paint(frame, composerRect, composerBg);

    const composerInner =
      composerRect.columns >= 8 && composerRect.rows >= 3
        ? inset(composerRect, [1, 2])
        : composerRect;
    const [chevronRect, fieldRect] = split(composerInner, "columns", [2, -1]);

    text(
      frame,
      chevronRect.x,
      chevronRect.y,
      "›",
      state.phase === "idle" ? frame.theme.primary : frame.theme.highlight,
      chevronRect,
    );

    Textarea.Root(
      frame,
      {
        id: "airi-composer",
        label: "Prompt",
        value: state.draft,
        placeholder:
          state.phase === "idle"
            ? `Ask ${PRODUCT_NAME} ...`
            : "Type to steer (Enter) or queue follow-up (Alt+Enter)...",
        onValueChange: (value: string) => {
          state.draft = value;
          state.commandMenuIndex = 0;
          state.commandMenuDismissed = false;
        },
        onSubmit: (value: string) => {
          const query = getSlashCommandQuery(value);
          const matches =
            query !== null && !state.commandMenuDismissed ? matchSlashCommands(value) : [];
          const exact = query !== null && matches.some((command) => command.name === query);

          // Accept the highlighted command first; a second Enter runs it.
          if (matches.length > 0 && !exact) {
            const selected = matches[Math.min(state.commandMenuIndex, matches.length - 1)];
            if (selected) {
              state.draft = completeSlashCommand(selected);
              state.commandMenuDismissed = true;
              state.commandMenuIndex = 0;
              frame.redraw();
              return;
            }
          }

          const trimmed = value.trim();
          state.draft = "";
          state.commandMenuDismissed = false;
          state.commandMenuIndex = 0;
          if (trimmed) {
            onSubmit(trimmed, state.queueMode);
          }
          frame.redraw();
        },
      },
      (root) => Textarea.Field(root, fieldRect),
    );

    // 3. Transcript (or centered logo splash while empty)
    const showSplash = state.entries.length === 0 && state.tools.length === 0;
    const mdLines = showSplash
      ? []
      : markdown.lines(buildTranscriptMarkdown(state), Math.max(10, transcriptRect.columns - 2));

    ScrollArea.Root(
      frame,
      {
        id: "airi-transcript",
        label: "Conversation",
        total: mdLines.length,
        stickToEnd: true,
      },
      (area) =>
        ScrollArea.Viewport(area, transcriptRect, (viewport) => {
          if (showSplash) {
            drawSplash(
              frame,
              transcriptRect,
              `Ask about ${state.repoLabel}, or type /help for commands.`,
            );
            return;
          }
          drawLines(frame, transcriptRect, mdLines, viewport.api.offset());
        }),
    );

    // 4. Optional queue bar above composer when messages are queued
    if (hasQueue && queueRect.rows > 0) {
      paint(frame, queueRect, airiSurfaces.queueBar);
      const parts: string[] = [];
      if (state.steeringQueue.length > 0) {
        parts.push(`steer (${state.steeringQueue.length}): ${state.steeringQueue[0]}`);
      }
      if (state.followUpQueue.length > 0) {
        parts.push(`follow-up (${state.followUpQueue.length}): ${state.followUpQueue[0]}`);
      }
      text(
        frame,
        queueRect.x + 1,
        queueRect.y,
        truncate(parts.join("   ·   "), Math.max(0, queueRect.columns - 2)),
        frame.theme.highlight,
        queueRect,
      );
    }

    // 5. Slash-command palette directly above the composer
    if (commandMenuVisible && commandRect.rows > 0) {
      paint(frame, commandRect, airiSurfaces.commandMenu);
      if (commandMatches.length === 0) {
        text(
          frame,
          commandRect.x + 2,
          commandRect.y,
          `No matching commands for /${commandQuery ?? ""}`,
          airiSurfaces.commandDescription,
          commandRect,
        );
      } else {
        const visibleMatches = commandMatches.slice(
          commandWindowStart,
          commandWindowStart + Math.max(0, commandRect.rows),
        );
        const labelWidth = Math.max(
          ...commandMatches.map(
            (command) => command.name.length + (command.argumentHint ? command.argumentHint.length + 1 : 0),
          ),
        );
        visibleMatches.forEach((command, offset) => {
          const index = commandWindowStart + offset;
          const selected = index === selectedCommandIndex;
          const rowRect = {
            x: commandRect.x,
            y: commandRect.y + offset,
            columns: commandRect.columns,
            rows: 1,
          };
          if (selected) paint(frame, rowRect, airiSurfaces.commandSelected);

          text(
            frame,
            rowRect.x + 1,
            rowRect.y,
            selected ? "▎" : " ",
            selected ? airiSurfaces.commandAccent : airiSurfaces.commandMenu,
            rowRect,
          );
          const nameStyle = selected
            ? airiSurfaces.commandNameSelected
            : airiSurfaces.commandName;
          const hintStyle = selected
            ? airiSurfaces.commandHintSelected
            : airiSurfaces.commandHint;
          const descStyle = selected
            ? airiSurfaces.commandDescriptionSelected
            : airiSurfaces.commandDescription;

          let x = text(frame, rowRect.x + 3, rowRect.y, `/${command.name}`, nameStyle, rowRect);
          if (command.argumentHint) {
            x = text(frame, x + 1, rowRect.y, command.argumentHint, hintStyle, rowRect);
          }
          const descX = Math.max(
            x + 2,
            Math.min(
              rowRect.x + 3 + labelWidth + 2,
              rowRect.x + Math.floor(rowRect.columns * 0.55),
            ),
          );
          text(
            frame,
            descX,
            rowRect.y,
            truncate(command.description, Math.max(0, rowRect.x + rowRect.columns - descX - 2)),
            descStyle,
            rowRect,
          );
        });
      }
    }

    // 6. Minimal 1-row footer: hints (left), live token metrics (center), fps (right)
    const hints = commandMenuVisible
      ? "↑↓ select   enter complete   esc close"
      : state.phase === "idle"
        ? "enter send   ctrl+n new   ctrl+c quit"
        : "enter steer   alt+enter follow-up   esc abort";
    text(
      frame,
      footerRect.x,
      footerRect.y,
      truncate(hints, Math.max(8, Math.floor(footerRect.columns * 0.45))),
      airiSurfaces.keyHint,
      footerRect,
    );

    const metrics = formatRunMetrics(state);
    if (metrics && footerRect.columns >= 50) {
      const centerX = Math.max(
        footerRect.x + Math.min(hints.length + 3, Math.floor(footerRect.columns * 0.45)),
        footerRect.x + Math.floor((footerRect.columns - metrics.length) / 2),
      );
      text(
        frame,
        centerX,
        footerRect.y,
        truncate(metrics, Math.max(0, footerRect.columns - (centerX - footerRect.x) - 10)),
        airiSurfaces.metric,
        footerRect,
      );
    }

    const rightStatus = frame.fps > 0 ? `${Math.round(frame.fps)} fps` : state.phase;
    const fpsX = Math.max(footerRect.x, footerRect.x + footerRect.columns - rightStatus.length);
    text(frame, fpsX, footerRect.y, rightStatus, airiSurfaces.metric, footerRect);

    // 7. /resume session picker, drawn last so it sits over the chat
    if (state.sessionPicker) {
      const picker = state.sessionPicker;
      const pickerWidth = Math.min(84, Math.max(36, frame.rect.columns - 4));
      const pickerHeight = Math.min(14, Math.max(6, frame.rect.rows - 2));
      const pickerRect = center(frame.rect, pickerWidth, pickerHeight);
      Dialog.Root(
        frame,
        {
          id: "airi-session-picker",
          label: "Resume session",
          title: " Resume session ",
          open: true,
          onOpenChange: (open: boolean) => {
            if (!open) {
              state.sessionPicker = null;
              state.revision++;
              frame.redraw();
            }
          },
        },
        (root) =>
          Dialog.Content(root, pickerRect, (content) => {
            if (picker.loading) {
              text(
                frame,
                content.rect.x + 2,
                content.rect.y + 1,
                "Loading sessions...",
                frame.theme.muted,
                content.rect,
              );
              return;
            }
            if (picker.items.length === 0) {
              text(
                frame,
                content.rect.x + 2,
                content.rect.y + 1,
                "No saved sessions for this workspace.",
                frame.theme.muted,
                content.rect,
              );
              return;
            }
            Listbox.Root(
              frame,
              {
                id: "airi-session-list",
                label: "Sessions",
                items: picker.items.map((item) => ({ value: item.path, label: item.label })),
                highlighted: picker.highlighted,
                onHighlight: (value: string) => {
                  picker.highlighted = value;
                  state.revision++;
                },
                onValueChange: (value: string) => onResumeSession(value),
              },
              (list) => Listbox.Content(list, content.rect),
            );
          }),
      );
    }
  }

  function keys(key: Key): boolean {
    const menuQuery = getSlashCommandQuery(state.draft);
    const menuOpen = !state.commandMenuDismissed && menuQuery !== null;
    if (menuOpen) {
      const matches = matchSlashCommands(state.draft);
      if (matches.length > 0 && matchesShortcut(key, "down")) {
        state.commandMenuIndex = (state.commandMenuIndex + 1) % matches.length;
        return true;
      }
      if (matches.length > 0 && matchesShortcut(key, "up")) {
        state.commandMenuIndex = (state.commandMenuIndex - 1 + matches.length) % matches.length;
        return true;
      }
      if (matchesShortcut(key, "escape")) {
        state.commandMenuDismissed = true;
        return true;
      }
    }

    if (matchesShortcut(key, "escape")) {
      if (state.phase !== "idle") {
        state.phase = "aborting";
        state.statusDetail = "Aborting...";
        onAbort();
        return true;
      }
      return false;
    }

    if (matchesShortcut(key, "alt+enter")) {
      const trimmed = state.draft.trim();
      if (trimmed) {
        state.draft = "";
        onSubmit(trimmed, "followUp");
        return true;
      }
      return false;
    }

    if (matchesShortcut(key, "ctrl+n")) {
      onNewSession();
      return true;
    }

    return false;
  }

  return { view, keys };
}

export interface StartAiriTuiOptions {
  controller: AiriController;
  repoLabel?: string;
  initialPrompt?: string;
  enableAgentMcp?: boolean;
}

/**
 * Launches the interactive Airi terminal application using tui's runApp().
 */
export function startAiriTui(options: StartAiriTuiOptions): void {
  const { controller, repoLabel, initialPrompt, enableAgentMcp } = options;

  const state = createInitialUiState({
    sessionId: controller.sessionId,
    sessionName: controller.sessionName ?? null,
    modelLabel: controller.modelLabel,
    thinkingLevel: controller.thinkingLevel,
    cwd: controller.cwd,
    repoLabel,
  });

  if (controller.fallbackNotice) {
    appendSystemNotice(state, controller.fallbackNotice);
  }

  let redrawApp: () => void = () => {};
  let stopApp: () => void = () => {};

  const resetForActiveSession = (): void => {
    resetUiStateForSession(state, {
      sessionId: controller.sessionId,
      sessionName: controller.sessionName ?? null,
      modelLabel: controller.modelLabel,
      thinkingLevel: controller.thinkingLevel,
    });
  };

  const switchToNewSession = async (): Promise<void> => {
    if (controller.isStreaming) {
      appendSystemNotice(state, "Abort the active run before starting a new session (/abort).");
      redrawApp();
      return;
    }
    try {
      await controller.newSession();
      resetForActiveSession();
      appendSystemNotice(state, `Started new session (${state.sessionId.slice(0, 8)}).`);
    } catch (err) {
      appendSystemNotice(state, formatAiriError(err), true);
    }
    redrawApp();
  };

  const resumeSession = async (sessionPath: string): Promise<void> => {
    state.sessionPicker = null;
    try {
      await controller.switchSession(sessionPath);
      resetForActiveSession();
      loadSessionHistory(state, controller.history);
      const name = state.sessionName ? ` (${state.sessionName})` : "";
      appendSystemNotice(state, `Resumed session ${state.sessionId.slice(0, 8)}${name}.`);
    } catch (err) {
      appendSystemNotice(state, formatAiriError(err), true);
    }
    redrawApp();
  };

  const openSessionPicker = async (): Promise<void> => {
    if (controller.isStreaming) {
      appendSystemNotice(state, "Abort the active run before resuming another session (/abort).");
      redrawApp();
      return;
    }
    state.sessionPicker = { loading: true, items: [], highlighted: "" };
    redrawApp();
    try {
      const sessions = await controller.listSessions();
      if (sessions.length === 0) {
        state.sessionPicker = null;
        appendSystemNotice(state, "No saved sessions for this workspace.");
        redrawApp();
        return;
      }
      const items = sessions.map((session) => ({
        path: session.path,
        label: formatSessionPickerLabel(session, controller.sessionFile),
      }));
      state.sessionPicker = {
        loading: false,
        items,
        highlighted: items[0]?.path ?? "",
      };
    } catch (err) {
      state.sessionPicker = null;
      appendSystemNotice(state, formatAiriError(err), true);
    }
    redrawApp();
  };

  const handleSlashCommand = async (raw: string): Promise<boolean> => {
    const command = parseSlashCommand(raw);
    if (!command) return false;

    switch (command.name) {
      case "quit":
      case "exit": {
        controller.dispose();
        stopApp();
        process.exit(0);
      }

      case "help": {
        appendSystemNotice(
          state,
          `${formatSlashCommandsHelp()}\n\nKeys: Enter (send/steer), Alt+Enter (follow-up), Esc (abort), Ctrl+N (new session).`,
        );
        redrawApp();
        return true;
      }

      case "clear": {
        state.entries = [];
        state.tools = [];
        state.revision++;
        redrawApp();
        return true;
      }

      case "abort": {
        await controller.abort();
        appendSystemNotice(state, "Active run aborted.");
        redrawApp();
        return true;
      }

      case "compact": {
        appendSystemNotice(state, "Compacting context...");
        redrawApp();
        try {
          await controller.compact();
        } catch (err) {
          appendSystemNotice(state, formatAiriError(err), true);
        }
        redrawApp();
        return true;
      }

      case "new": {
        await switchToNewSession();
        return true;
      }

      case "resume": {
        await openSessionPicker();
        return true;
      }

      case "name": {
        if (!command.args) {
          appendSystemNotice(
            state,
            state.sessionName
              ? `Session name: ${state.sessionName}`
              : "No session name set. Usage: /name <name>",
          );
          redrawApp();
          return true;
        }
        try {
          const normalized = controller.setSessionName(command.args);
          state.sessionName = normalized ?? null;
          if (normalized && normalized !== command.args) {
            appendSystemNotice(
              state,
              `Session name set: ${normalized} (normalized from "${command.args}").`,
            );
          } else {
            appendSystemNotice(state, `Session name set: ${normalized ?? command.args}`);
          }
        } catch (err) {
          appendSystemNotice(state, formatAiriError(err), true);
        }
        redrawApp();
        return true;
      }

      case "session": {
        try {
          const stats = controller.getSessionStats();
          appendSystemNotice(
            state,
            formatSessionStats(stats, {
              sessionName: state.sessionName,
              cwd: state.cwd,
              modelLabel: state.modelLabel,
              thinkingLevel: state.thinkingLevel,
            }),
          );
        } catch (err) {
          appendSystemNotice(state, formatAiriError(err), true);
        }
        redrawApp();
        return true;
      }

      default: {
        appendSystemNotice(
          state,
          `Unknown command: /${command.name || ""}. Type /help for available commands.`,
          true,
        );
        redrawApp();
        return true;
      }
    }
  };

  const handleSubmit = (value: string, mode: "steer" | "followUp"): void => {
    void (async () => {
      if (value.startsWith("/")) {
        const handled = await handleSlashCommand(value);
        if (handled) return;
      }
      try {
        const outcome = await controller.submit(value, mode);
        if (outcome === "queued") {
          appendSystemNotice(
            state,
            mode === "followUp"
              ? `Queued follow-up: "${value}"`
              : `Queued steering message: "${value}"`,
          );
          redrawApp();
        }
      } catch (err) {
        appendSystemNotice(state, formatAiriError(err), true);
        state.phase = "idle";
        state.statusDetail = "Error";
        redrawApp();
      }
    })();
  };

  const handleAbort = (): void => {
    void controller.abort().catch((err) => {
      appendSystemNotice(state, formatAiriError(err), true);
      redrawApp();
    });
  };

  const unsubscribe = controller.subscribe((event: AiriSessionEvent) => {
    applySessionEvent(state, event);
    redrawApp();
  });

  const { view, keys } = createAiriView({
    state,
    onSubmit: handleSubmit,
    onAbort: handleAbort,
    onNewSession: () => {
      void switchToNewSession();
    },
    onResumeSession: (sessionPath: string) => {
      void resumeSession(sessionPath);
    },
  });

  const app = runApp({
    view,
    keys,
    theme: airiTheme,
    mouse: true,
    ...(enableAgentMcp
      ? {
          agent: agentServer({
            name: "airi",
            allow: (step: { component?: string }) => step.component !== "dialog",
          }),
        }
      : {}),
  });

  redrawApp = () => app.redraw();
  stopApp = () => {
    unsubscribe();
    if (typeof (app as { stop?: () => void }).stop === "function") {
      (app as { stop: () => void }).stop();
    }
  };

  const cleanup = () => {
    unsubscribe();
    controller.dispose();
  };

  process.once("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });

  if (initialPrompt?.trim()) {
    handleSubmit(initialPrompt.trim(), "steer");
  }
}
