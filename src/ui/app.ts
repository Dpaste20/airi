import {
  center,
  createMarkdown,
  definePrimitive,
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
  type Color,
  type Frame,
  type Key,
  type PrimitiveContext,
  type RootProps,
} from "tui";
import { agentServer } from "tui/agent";
import { formatAiriError, LOGO, PRODUCT_NAME } from "../engine/branding.ts";
import {
  appendSystemNotice,
  applySessionEvent,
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
import { copyToSystemClipboard } from "./clipboard.ts";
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

type MarkdownRenderer = ReturnType<typeof createMarkdown>;
type MarkdownLine = ReturnType<MarkdownRenderer["lines"]>[number];

type TranscriptRow =
  | { kind: "blank" }
  | { kind: "user-pad" }
  | { kind: "user-text"; text: string }
  | { kind: "markdown"; line: MarkdownLine }
  | { kind: "toggle"; text: string }
  | { kind: "meta"; agent: string; detail: string };

/** A cell inside the transcript: `row` is absolute (never screen-relative). */
interface SelectionPoint {
  row: number;
  /** Display column within the row's text, from 0 at its first character. */
  column: number;
}

interface Selection {
  anchor: SelectionPoint;
  focus: SelectionPoint;
}

/** Where the transcript was last drawn, so mouse cells map back to rows. */
interface TranscriptLayout {
  rect: Frame["rect"];
  offset: number;
  rows: readonly TranscriptRow[];
}

const TOAST_MS = 1600;

const EMPTY: Record<string, never> = {};

type TranscriptMouseProps = RootProps & {
  /** Handles a mouse report over the conversation; true when it took one. */
  onMouse?: (key: Key) => boolean;
};

/**
 * An invisible layer over the conversation that takes mouse reports, so dragging can select
 * text. The scroll area's viewport is focusable and would otherwise swallow a press before the
 * app's own `keys` handler sees it.
 */
function createTranscriptMouse() {
  return definePrimitive({
    name: "transcript-mouse",
    state: (_context: PrimitiveContext<TranscriptMouseProps>) => EMPTY,
    api: () => EMPTY,
    slots: (part, Root) => ({
      Root,
      Surface: part("surface", {
        mouse: (key, surface) => {
          // Wheel reports belong to the scroll area under this layer.
          if (key.mouse?.action.startsWith("scroll-")) return false;
          return surface.props.onMouse?.(key) ?? false;
        },
      }),
    }),
  });
}

const TranscriptMouse = createTranscriptMouse();

const TRANSCRIPT_INDENT = 3; // 1 col for left accent bar + 2 cols inner spacing

function buildTranscriptRows(
  state: AiriUiState,
  markdown: MarkdownRenderer,
  totalWidth: number,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  const contentWidth = Math.max(10, totalWidth - TRANSCRIPT_INDENT - 1);

  for (const entry of state.entries) {
    if (rows.length > 0) {
      rows.push({ kind: "blank" });
    }

    if (entry.role === "user") {
      const wrapped = entry.text
        .split(/\r?\n/)
        .flatMap((line) => (line.length > 0 ? wrap(line, contentWidth) : [""]));
      rows.push({ kind: "user-pad" });
      for (const line of wrapped) {
        rows.push({ kind: "user-text", text: line });
      }
      rows.push({ kind: "user-pad" });
      continue;
    }

    if (entry.role === "assistant") {
      const tools = entry.tools ?? [];
      const hasThinking = Boolean(entry.thinking);
      const hasRunningTool = tools.some((t) => t.status === "running");


      if (tools.length > 0 || hasThinking) {
        const isExpanded = state.detailsExpanded || hasRunningTool;
        const summaryParts: string[] = [];
        if (tools.length > 0) {
          summaryParts.push(`${tools.length} ${tools.length === 1 ? "tool" : "tools"}`);
        }
        if (hasThinking) {
          summaryParts.push("1 thought");
        }
        const icon = isExpanded ? "−" : "+";
        rows.push({
          kind: "toggle",
          text: `${icon} ${summaryParts.join(", ")}  (ctrl+o)`,
        });

        if (isExpanded) {

          if (entry.thinking) {
            const preview =
              entry.thinking.length > 220
                ? `${entry.thinking.slice(0, 217)}...`
                : entry.thinking;
            for (const line of markdown.lines(`*${preview.replace(/\r?\n/g, " ")}*`, contentWidth)) {
              rows.push({ kind: "markdown", line });
            }
          }

          if (tools.length > 0) {
            const toolMd = tools
              .map((tool) => {
                const statusIcon =
                  tool.status === "running"
                    ? "◉"
                    : tool.status === "error"
                      ? "✕"
                      : "✓";
                const dur = tool.durationMs !== undefined ? ` · ${tool.durationMs}ms` : "";
                const args = tool.argsPreview ? ` \`${tool.argsPreview}\`` : "";
                const out = tool.outputPreview ? `\n  > ${tool.outputPreview}` : "";
                return `- ${statusIcon} **${tool.toolName}**${dur}${args}${out}`;
              })
              .join("\n");
            for (const line of markdown.lines(toolMd, contentWidth)) {
              rows.push({ kind: "markdown", line });
            }
          }
        }
      }

      const rawBody = entry.text || (entry.streaming && !hasRunningTool ? "*thinking...*" : "");
      // Leading newlines in a model's text would add their own blank rows on top of ours.
      const body = rawBody.replace(/^(?:\r?\n)+/, "");
      if (body) {
        // Keep one blank row between the thinking/tool summary and the response.
        if (tools.length > 0 || hasThinking) {
          rows.push({ kind: "blank" });
        }
        for (const line of markdown.lines(body, contentWidth)) {
          rows.push({ kind: "markdown", line });
        }
      }

      if (entry.meta && !entry.streaming) {
        const metaParts = [entry.meta.model];
        if (entry.meta.durationMs !== undefined) {
          metaParts.push(`${(entry.meta.durationMs / 1000).toFixed(1)}s`);
        }
        if (entry.meta.tokensPerSec !== undefined) {
          metaParts.push(`${entry.meta.tokensPerSec.toFixed(1)} tok/s`);
        }
        rows.push({ kind: "blank" });
        rows.push({
          kind: "meta",
          agent: PRODUCT_NAME,
          detail: metaParts.join(" · "),
        });
      }
      continue;
    }

    const prefix = entry.error ? "**error**" : "**info**";
    for (const line of markdown.lines(`${prefix} · ${entry.text}`, contentWidth)) {
      rows.push({ kind: "markdown", line });
    }
  }

  return rows;
}

/** The plain text of a rendered transcript row, for copying without the styling. */
function transcriptRowText(row: TranscriptRow): string {
  switch (row.kind) {
    case "user-text":
      return row.text;
    case "markdown":
      return row.line.map((span) => span.text).join("");
    case "toggle":
      return row.text;
    case "meta":
      return row.detail ? `${row.agent} · ${row.detail}` : row.agent;
    default:
      return "";
  }
}

function orderedSelection(selection: Selection): {
  start: SelectionPoint;
  end: SelectionPoint;
} {
  const { anchor, focus } = selection;
  if (
    anchor.row < focus.row ||
    (anchor.row === focus.row && anchor.column <= focus.column)
  ) {
    return { start: anchor, end: focus };
  }
  return { start: focus, end: anchor };
}

/** The string index whose cell starts at `column`, for slicing a row by display columns. */
function charIndexAtColumn(text: string, column: number): number {
  if (column <= 0) return 0;
  let width = 0;
  let index = 0;
  for (const char of text) {
    if (width >= column) break;
    width += widthOf(char);
    index += char.length;
  }
  return index;
}

/** The text between two selection points, one rendered row per line. */
function selectionText(rows: readonly TranscriptRow[], selection: Selection): string {
  const { start, end } = orderedSelection(selection);
  if (start.row === end.row && start.column === end.column) return "";

  const lines: string[] = [];
  const lastRow = Math.min(end.row, rows.length - 1);
  for (let rowIndex = Math.max(0, start.row); rowIndex <= lastRow; rowIndex++) {
    const row = rows[rowIndex];
    const text = row ? transcriptRowText(row) : "";
    const lineWidth = widthOf(text);
    // The cell under each point is part of the selection: the end column is inclusive.
    const fromColumn = rowIndex === start.row ? Math.min(start.column, lineWidth) : 0;
    const toColumn = rowIndex === end.row ? Math.min(end.column + 1, lineWidth) : lineWidth;
    const from = charIndexAtColumn(text, Math.max(0, fromColumn));
    const to = charIndexAtColumn(text, Math.max(0, toColumn));
    lines.push(text.slice(from, Math.max(from, to)).replace(/[ \t]+$/u, ""));
  }
  return lines.join("\n").replace(/^\n+|\n+$/g, "");
}

/** Puts the selection colour behind the cells a selection covers. */
function highlightSelection(
  frame: Frame,
  rect: Frame["rect"],
  rows: readonly TranscriptRow[],
  offset: number,
  selection: Selection,
): void {
  const { start, end } = orderedSelection(selection);
  if (start.row === end.row && start.column === end.column) return;

  const contentX = rect.x + TRANSCRIPT_INDENT;
  const contentWidth = Math.max(0, rect.columns - TRANSCRIPT_INDENT - 1);
  const style = frame.styles.style(airiSurfaces.selection);
  const spanning = start.row !== end.row;

  const first = Math.max(offset, start.row);
  const last = Math.min(offset + rect.rows - 1, end.row, rows.length - 1);
  for (let rowIndex = first; rowIndex <= last; rowIndex++) {
    const row = rows[rowIndex];
    if (!row) continue;
    const lineWidth = widthOf(transcriptRowText(row));
    const paddingRow = spanning && (row.kind === "blank" || row.kind === "user-pad");
    let from = rowIndex === start.row ? start.column : 0;
    // The end cell is part of the selection, so its column is inclusive.
    let to = rowIndex === end.row ? end.column + 1 : lineWidth;
    if (paddingRow) {
      from = 0;
      to = contentWidth;
    }
    from = Math.max(0, Math.min(from, contentWidth));
    to = Math.max(from, Math.min(to, contentWidth));

    const y = rect.y + (rowIndex - offset);
    if (y < rect.y || y >= rect.y + rect.rows) continue;
    for (let column = from; column < to; column++) {
      const x = contentX + column;
      if (x < rect.x || x >= rect.x + rect.columns) continue;
      frame.cells.styles[y * frame.cells.columns + x] = style;
    }
  }
}

/** A small floating acknowledgement, like the one OpenCode shows after a copy. */
function drawToast(frame: Frame, message: string): Frame["rect"] {
  const label = `✓ ${message}`;
  const width = Math.min(frame.rect.columns, widthOf(label) + 6);
  if (width < 8) return { x: frame.rect.x, y: frame.rect.y, columns: 0, rows: 0 };
  const height = 3;
  const x = Math.max(frame.rect.x, frame.rect.x + frame.rect.columns - width - 2);
  const y = Math.max(frame.rect.y, frame.rect.y + 1);
  const rect = { x, y, columns: width, rows: height };

  paint(frame, rect, airiSurfaces.toastSurface);

  const rule = "─".repeat(Math.max(0, width - 2));
  text(frame, x, y, `╭${rule}╮`, airiSurfaces.toastBar, rect);
  text(frame, x, y + height - 1, `╰${rule}╯`, airiSurfaces.toastBar, rect);
  for (let row = 1; row < height - 1; row++) {
    text(frame, x, y + row, "│", airiSurfaces.toastBar, rect);
    text(frame, x + width - 1, y + row, "│", airiSurfaces.toastBar, rect);
  }
  text(
    frame,
    x + 2,
    y + 1,
    truncate(label, Math.max(0, width - 6)),
    airiSurfaces.toastSurface,
    rect,
  );
  text(frame, x + width - 3, y + 1, "✕", airiSurfaces.toastClose, rect);
  return rect;
}

function drawTranscriptRows(
  frame: Frame,
  rect: Frame["rect"],
  rows: readonly TranscriptRow[],
  offset: number,
): void {
  const contentWidth = Math.max(10, rect.columns - TRANSCRIPT_INDENT - 1);
  const visible = rows.slice(offset, offset + rect.rows);

  visible.forEach((row, index) => {
    const y = rect.y + index;
    const rowRect = { x: rect.x, y, columns: rect.columns, rows: 1 };

    if (row.kind === "blank") {
      return;
    }

    if (row.kind === "user-pad" || row.kind === "user-text") {
      paint(frame, rowRect, airiSurfaces.userMessage);
      text(frame, rect.x, y, "┃", airiSurfaces.userMessageBar, rowRect);
      if (row.kind === "user-text") {
        text(frame, rect.x + TRANSCRIPT_INDENT, y, row.text, airiSurfaces.userMessage, rowRect);
      }
      return;
    }

    if (row.kind === "toggle") {
      text(
        frame,
        rect.x + TRANSCRIPT_INDENT,
        y,
        truncate(row.text, contentWidth),
        airiSurfaces.assistantMeta,
        rowRect,
      );
      return;
    }

    if (row.kind === "meta") {
      const startX = rect.x + TRANSCRIPT_INDENT;
      const afterAgent = text(frame, startX, y, row.agent, airiSurfaces.assistantAgent, rowRect);
      const remaining = Math.max(0, contentWidth - (afterAgent - startX));
      if (remaining > 3 && row.detail) {
        text(
          frame,
          afterAgent,
          y,
          truncate(` · ${row.detail}`, remaining),
          airiSurfaces.assistantMeta,
          rowRect,
        );
      }
      return;
    }

    drawLines(
      frame,
      { x: rect.x + TRANSCRIPT_INDENT, y, columns: contentWidth, rows: 1 },
      [row.line],
      0,
    );
  });
}

/**
 * Gives cells that were drawn on the terminal's default background (the textarea's value and
 * placeholder) the composer card's background, so the input box stays solid behind its text.
 * Only cells whose background is still the default are touched; glyphs and colours are kept.
 */
function backfillBackground(frame: Frame, rect: Frame["rect"], bg: Color): void {
  const { cells, styles } = frame;
  const next = new Map<number, number>();
  const styleWithBackground = (id: number): number => {
    let mapped = next.get(id);
    if (mapped === undefined) {
      const fg = styles.foregrounds[id] ?? -1;
      const color: Color =
        fg < 0 ? "default" : `#${(fg & 0xffffff).toString(16).padStart(6, "0")}`;
      mapped = styles.style({ fg: color, bg });
      next.set(id, mapped);
    }
    return mapped;
  };
  for (let y = rect.y; y < rect.y + rect.rows; y++) {
    for (let x = rect.x; x < rect.x + rect.columns; x++) {
      const at = y * cells.columns + x;
      const id = cells.styles[at] ?? 0;
      if ((styles.backgrounds[id] ?? -1) < 0) {
        cells.styles[at] = styleWithBackground(id);
      }
    }
  }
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
 * Borderless, OpenCode-inspired Airi chat renderer:
 * - Full-height Markdown ScrollArea with collapsible per-turn thinking/tool blocks
 * - Elevated composer card with left accent bar + docked active model/thinking config
 * - Single-row footer with key hints (left), live streaming metrics (center), repo (right)
 */
export function createAiriView(options: CreateAiriViewOptions): {
  view: (frame: Frame) => void;
  keys: (key: Key, frame: Frame) => boolean;
} {
  const { state, onSubmit, onAbort, onNewSession, onResumeSession } = options;
  let markdown: ReturnType<typeof createMarkdown> | null = null;
  /** Where the transcript was drawn last frame, for turning mouse cells into rows. */
  let layout: TranscriptLayout | null = null;
  /** The current text selection, kept visible until the next click. */
  let selection: Selection | null = null;
  let draggingSelection = false;
  let selectionMoved = false;
  let toastMessage = "";
  let toastUntil = 0;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Where the toast was drawn, so a click on its ✕ can dismiss it. */
  let toastBounds: Frame["rect"] | null = null;

  /** Reads the layout without the flow analysis of `layout`'s own null reset. */
  function currentLayout(): TranscriptLayout | null {
    return layout;
  }

  function showToast(frame: Frame, message: string): void {
    toastMessage = message;
    toastUntil = Date.now() + TOAST_MS;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      toastMessage = "";
      toastUntil = 0;
      frame.redraw();
    }, TOAST_MS);
    toastTimer.unref?.();
  }

  function transcriptPoint(x: number, y: number, clampToView: boolean): SelectionPoint | null {
    if (!layout || layout.rows.length === 0) return null;
    const { rect, rows, offset } = layout;
    let localY = y - rect.y;
    let column = x - (rect.x + TRANSCRIPT_INDENT);
    if (clampToView) {
      localY = Math.max(0, Math.min(rect.rows - 1, localY));
      column = Math.max(
        0,
        Math.min(Math.max(0, rect.columns - TRANSCRIPT_INDENT - 1), column),
      );
    } else if (localY < 0 || localY >= rect.rows) {
      return null;
    }
    if (!Number.isFinite(column)) return null;
    return {
      row: Math.max(0, Math.min(rows.length - 1, offset + localY)),
      column: Math.max(0, column),
    };
  }

  function handleMouse(key: Key, frame: Frame): boolean {
    const mouse = key.mouse;
    if (!mouse || !layout) return false;
    if (mouse.action.startsWith("scroll-")) return false;
    if (mouse.button === "middle" || mouse.button === "right") return false;

    const { rect } = layout;
    const insideTranscript =
      mouse.x >= rect.x &&
      mouse.x < rect.x + rect.columns &&
      mouse.y >= rect.y &&
      mouse.y < rect.y + rect.rows;

    if (mouse.action === "press") {
      if (mouse.button !== "left") return false;
      // The toast's ✕ dismisses it instead of selecting under it.
      if (
        toastBounds &&
        toastMessage &&
        mouse.x >= toastBounds.x &&
        mouse.x < toastBounds.x + toastBounds.columns &&
        mouse.y >= toastBounds.y &&
        mouse.y < toastBounds.y + toastBounds.rows
      ) {
        toastMessage = "";
        toastUntil = 0;
        toastBounds = null;
        if (toastTimer) {
          clearTimeout(toastTimer);
          toastTimer = null;
        }
        frame.redraw();
        return true;
      }
      if (!insideTranscript) return false;
      const point = transcriptPoint(mouse.x, mouse.y, false);
      if (!point) return false;
      selection = { anchor: point, focus: { ...point } };
      draggingSelection = true;
      selectionMoved = false;
      frame.redraw();
      return true;
    }

    if (!draggingSelection) return false;

    if (mouse.action === "drag" || mouse.action === "move") {
      const point = transcriptPoint(mouse.x, mouse.y, true);
      if (point && selection) {
        if (point.row !== selection.anchor.row || point.column !== selection.anchor.column) {
          selectionMoved = true;
        }
        selection.focus = point;
      }
      frame.redraw();
      return true;
    }

    if (mouse.action === "release") {
      draggingSelection = false;
      const point = transcriptPoint(mouse.x, mouse.y, true);
      if (point && selection) {
        if (point.row !== selection.anchor.row || point.column !== selection.anchor.column) {
          selectionMoved = true;
        }
        selection.focus = point;
      }
      const text =
        selection && selectionMoved ? selectionText(layout.rows, selection) : "";
      if (text.trim()) {
        frame.copy(text);
        void copyToSystemClipboard(text);
        showToast(frame, "Copied to clipboard");
      } else {
        selection = null;
      }
      frame.redraw();
      return true;
    }

    return false;
  }


  function view(frame: Frame): void {
    markdown ??= createMarkdown(frame.styles, frame.theme);
    layout = null;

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
    const maxCommandRows = Math.max(1, Math.min(9, contentRect.rows - 8));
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

    // Grow the composer vertically: 1 top pad + 1..5 input rows + 1 gap + 1 meta row + 1 bottom pad
    const inputCols = Math.max(12, contentRect.columns - TRANSCRIPT_INDENT - 2);
    const wrappedDraftLines = state.draft
      ? state.draft
          .split(/\r?\n/)
          .reduce((acc, line) => acc + Math.max(1, wrap(line, inputCols).length), 0)
      : 1;
    const composerInnerRows = Math.min(5, Math.max(1, wrappedDraftLines));
    const composerRows = composerInnerRows + 4;

    // Layout: Transcript (flex), Gap (1), Queue (0|1), Command palette (0..9),
    // Composer (5..9), Gap (1), Footer (1)
    const [
      transcriptRect,
      _midGap,
      queueRect,
      commandRect,
      composerRect,
      _bottomGap,
      footerRect,
    ] = split(contentRect, "rows", [
      -1,
      1,
      queueRows,
      commandRows,
      composerRows,
      1,
      1,
    ]);

    // 1. Elevated Composer Card (DRAWN BEFORE ScrollArea so Textarea takes initial focus)
    const isIdle = state.phase === "idle";
    const composerBg = isIdle ? airiSurfaces.composer : airiSurfaces.composerActive;
    const composerBarStyle = isIdle ? airiSurfaces.composerBar : airiSurfaces.composerBarActive;
    paint(frame, composerRect, composerBg);

    for (let dy = 0; dy < composerRect.rows; dy++) {
      const y = composerRect.y + dy;
      text(frame, composerRect.x, y, "┃", composerBarStyle, {
        x: composerRect.x,
        y,
        columns: 1,
        rows: 1,
      });
    }

    const fieldRect = {
      x: composerRect.x + TRANSCRIPT_INDENT,
      y: composerRect.y + 1,
      columns: Math.max(1, composerRect.columns - TRANSCRIPT_INDENT - 2),
      rows: composerInnerRows,
    };

    Textarea.Root(
      frame,
      {
        id: "airi-composer",
        label: "Prompt",
        value: state.draft,
        placeholder: isIdle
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
    backfillBackground(frame, fieldRect, composerBg.bg ?? "#12151f");

    // Docked active config row inside the composer card (with 1 row of bottom padding)
    const metaY = composerRect.y + composerRect.rows - 2;
    const metaRowRect = {
      x: composerRect.x + TRANSCRIPT_INDENT,
      y: metaY,
      columns: Math.max(1, composerRect.columns - TRANSCRIPT_INDENT - 2),
      rows: 1,
    };
    const metaBg = isIdle ? airiSurfaces.composer.bg : airiSurfaces.composerActive.bg;
    const sepStyle = { ...airiSurfaces.composerMeta, bg: metaBg };

    let mx = text(
      frame,
      metaRowRect.x,
      metaY,
      PRODUCT_NAME,
      { ...airiSurfaces.composerAgent, bg: metaBg },
      metaRowRect,
    );
    mx = text(frame, mx, metaY, " · ", sepStyle, metaRowRect);
    mx = text(frame, mx, metaY, state.modelLabel, sepStyle, metaRowRect);
    if (state.thinkingLevel !== "off") {
      mx = text(frame, mx, metaY, " · ", sepStyle, metaRowRect);
      text(
        frame,
        mx,
        metaY,
        state.thinkingLevel,
        { ...airiSurfaces.composerThinking, bg: metaBg },
        metaRowRect,
      );
    }

    // 2. Transcript (or centered logo splash while empty)
    const showSplash = state.entries.length === 0 && state.tools.length === 0;
    const transcriptRows = showSplash
      ? []
      : buildTranscriptRows(state, markdown, transcriptRect.columns);

    ScrollArea.Root(
      frame,
      {
        id: "airi-transcript",
        label: "Conversation",
        total: transcriptRows.length,
        stickToEnd: true,
      },
      (area) =>
        ScrollArea.Viewport(area, transcriptRect, (viewport) => {
          const offset = viewport.api.offset();
          layout = { rect: transcriptRect, offset, rows: transcriptRows };
          if (showSplash) {
            drawSplash(
              frame,
              transcriptRect,
              `Ask about ${state.repoLabel}, or type /help for commands.`,
            );
            return;
          }
          drawTranscriptRows(frame, transcriptRect, transcriptRows, offset);
        }),
    );

    const drawnLayout = currentLayout();
    if (!showSplash && selection && drawnLayout) {
      highlightSelection(frame, drawnLayout.rect, drawnLayout.rows, drawnLayout.offset, selection);
    }

    // Invisible layer: drag over the conversation to select and copy its text. It covers the
    // whole frame so a drag that leaves the transcript still reaches it.
    TranscriptMouse.Root(
      frame,
      {
        id: "airi-transcript-mouse",
        onMouse: (key) => handleMouse(key, frame),
      },
      (root) => TranscriptMouse.Surface(root, frame.rect),
    );

    // 3. Optional queue bar above composer when messages are queued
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

    // 4. Slash-command palette directly above the composer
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
            (command) =>
              command.name.length + (command.argumentHint ? command.argumentHint.length + 1 : 0),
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

    // 5. Minimal 1-row footer: hints (left), live metrics while streaming (center), repo (right)
    const hints = commandMenuVisible
      ? "↑↓ select   enter complete   esc close"
      : isIdle
        ? "enter send   ctrl+o details   ctrl+n new   ctrl+c quit"
        : "enter steer   alt+enter follow-up   esc abort";
    text(
      frame,
      footerRect.x,
      footerRect.y,
      truncate(hints, Math.max(8, Math.floor(footerRect.columns * 0.5))),
      airiSurfaces.keyHint,
      footerRect,
    );

    if (!isIdle && footerRect.columns >= 50) {
      const liveMetrics = formatRunMetrics(state);
      if (liveMetrics) {
        const centerX = Math.max(
          footerRect.x + Math.min(hints.length + 3, Math.floor(footerRect.columns * 0.5)),
          footerRect.x + Math.floor((footerRect.columns - liveMetrics.length) / 2),
        );
        text(
          frame,
          centerX,
          footerRect.y,
          truncate(liveMetrics, Math.max(0, footerRect.columns - (centerX - footerRect.x) - 16)),
          airiSurfaces.metric,
          footerRect,
        );
      }
    }

    const rightLabel = state.sessionName
      ? `${state.repoLabel} · ${state.sessionName}`
      : state.repoLabel;
    const rightTruncated = truncate(rightLabel, Math.max(8, Math.floor(footerRect.columns * 0.35)));
    const rightX = Math.max(footerRect.x, footerRect.x + footerRect.columns - rightTruncated.length);
    text(frame, rightX, footerRect.y, rightTruncated, airiSurfaces.metric, footerRect);

    // 6. /resume session picker, drawn last so it sits over the chat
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

    // 7. Copy acknowledgement, over everything else
    if (toastMessage && Date.now() < toastUntil) {
      toastBounds = drawToast(frame, toastMessage);
    } else {
      toastBounds = null;
    }
  }

  function keys(key: Key, frame: Frame): boolean {
    if (key.mouse) {
      return handleMouse(key, frame);
    }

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
      if (selection) {
        selection = null;
        return true;
      }
      return false;
    }

    if (matchesShortcut(key, "ctrl+o")) {
      state.detailsExpanded = !state.detailsExpanded;
      state.revision++;
      return true;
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
          `${formatSlashCommandsHelp()}\n\nKeys: Enter (send/steer), Alt+Enter (follow-up), Ctrl+O (toggle tools/thoughts), Esc (abort), Ctrl+N (new session).`,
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
