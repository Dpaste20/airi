/**
 * Pure tui (zero Node-only runtime dependencies) entry point for testing
 * native scriptc compilation:
 *   npx scriptc build src/scaffold/minimal-tui-only.ts -o dist/airi-ui
 *   ./dist/airi-ui
 */
import { drawBox, Input, runApp, ScrollArea, split, text, type Frame } from "tui";
import { airiTheme } from "../ui/theme.ts";

const messages: string[] = [
  "Airi Native UI Shell (scriptc target)",
  "Type a line and press Enter. Press Ctrl+C to quit.",
];
let draft = "";

function view(frame: Frame): void {
  const [headerRect, logOuter, inputOuter] = split(frame.rect, "rows", [1, -1, 3]);
  text(frame, headerRect.x + 1, headerRect.y, "AIRI  •  Native TUI Smoke Target", frame.theme.primary);

  const inputInner = drawBox(frame.cells, inputOuter, {
    border: "rounded",
    title: "Prompt",
    style: frame.styles.style(frame.theme.primary),
  });

  Input.Root(
    frame,
    {
      id: "native-input",
      label: "Prompt",
      value: draft,
      placeholder: "Type a message...",
      onValueChange: (value: string) => {
        draft = value;
      },
      onSubmit: (value: string) => {
        if (value.trim()) {
          messages.push(`You: ${value.trim()}`);
        }
        draft = "";
        frame.redraw();
      },
    },
    (root) => Input.Field(root, inputInner),
  );

  const logInner = drawBox(frame.cells, logOuter, {
    border: "rounded",
    title: "Transcript",
    style: frame.styles.style(frame.theme.border),
  });

  ScrollArea.Root(
    frame,
    { id: "native-log", label: "Transcript", lines: messages, stickToEnd: true },
    (area) => ScrollArea.Viewport(area, logInner),
  );
}

runApp({ view, theme: airiTheme });
