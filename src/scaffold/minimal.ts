/**
 * Minimal end-to-end scaffold (Deliverable 2):
 * One Pi SDK AgentSession wired to a minimal tui chat interface.
 *
 * Run with Node.js 24+:
 *   node src/scaffold/minimal.ts
 */
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Input, runApp, ScrollArea, split, type Frame } from "tui";
import { buildAiriSystemPrompt, formatAiriError } from "../engine/branding.ts";
import { resolveAiriPaths } from "../engine/paths.ts";

const paths = resolveAiriPaths();
const cwd = process.cwd();

const resourceLoader = new DefaultResourceLoader({
  cwd,
  agentDir: paths.agentDir,
  systemPromptOverride: () => buildAiriSystemPrompt(cwd),
  appendSystemPromptOverride: () => [],
});
await resourceLoader.reload();

const modelRuntime = await ModelRuntime.create();
const settingsManager = SettingsManager.create(cwd, paths.agentDir);
const sessionManager = SessionManager.create(cwd, paths.sessionDirFor(cwd));

const { session } = await createAgentSession({
  cwd,
  modelRuntime,
  settingsManager,
  sessionManager,
  resourceLoader,
});

const lines: string[] = ["Airi minimal scaffold ready. Type a message and press Enter."];
let draft = "";
let streaming = false;
let liveBuffer = "";

function view(frame: Frame): void {
  const [logRect, entryRect] = split(frame.rect, "rows", [-1, 1]);

  // Draw Input before ScrollArea so Input receives initial keyboard focus.
  Input.Root(
    frame,
    {
      id: "minimal-input",
      label: "Prompt",
      value: draft,
      placeholder: streaming ? "Streaming... Enter queues steer" : "Ask Airi...",
      onValueChange: (value: string) => {
        draft = value;
      },
      onSubmit: (value: string) => {
        const text = value.trim();
        draft = "";
        if (!text) return;
        lines.push(`You: ${text}`);
        frame.redraw();

        void (async () => {
          try {
            if (streaming) {
              await session.steer(text);
              lines.push(`[queued steer] ${text}`);
            } else {
              streaming = true;
              liveBuffer = "";
              await session.prompt(text);
            }
          } catch (err) {
            streaming = false;
            lines.push(`Error: ${formatAiriError(err)}`);
          }
          app.redraw();
        })();
      },
    },
    (root) => Input.Field(root, entryRect),
  );

  const visibleLines = liveBuffer ? [...lines, `Airi: ${liveBuffer}`] : lines;
  ScrollArea.Root(
    frame,
    {
      id: "minimal-log",
      label: "Transcript",
      lines: visibleLines,
      stickToEnd: true,
    },
    (area) => ScrollArea.Viewport(area, logRect),
  );
}

const app = runApp({ view });

const unsubscribe = session.subscribe((event) => {
  if (
    event.type === "message_update" &&
    event.assistantMessageEvent.type === "text_delta"
  ) {
    liveBuffer += event.assistantMessageEvent.delta;
    app.redraw();
  } else if (event.type === "message_end" && event.message.role === "assistant") {
    const finalText =
      typeof event.message.content === "string"
        ? event.message.content
        : event.message.content
            .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
            .map((b) => b.text)
            .join("");
    if (finalText) {
      lines.push(`Airi: ${finalText}`);
    }
    liveBuffer = "";
    app.redraw();
  } else if (event.type === "agent_settled") {
    streaming = false;
    app.redraw();
  }
});

process.once("SIGINT", () => {
  unsubscribe();
  session.dispose();
  process.exit(0);
});
