import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestApp } from "tui";
import { sanitizeUserFacingText } from "../src/engine/branding.ts";
import type { AiriSessionStats } from "../src/engine/events.ts";
import type { SessionSummary } from "../src/engine/runtime.ts";
import { createAiriView } from "../src/ui/app.ts";
import {
  completeSlashCommand,
  formatSessionPickerLabel,
  formatSessionStats,
  getSlashCommandQuery,
  matchSlashCommands,
  parseSlashCommand,
} from "../src/ui/commands.ts";
import {
  applySessionEvent,
  createInitialUiState,
  loadSessionHistory,
} from "../src/ui/state.ts";

describe("Airi TUI state & headless rendering", () => {
  it("streams deltas, replaces with authoritative message_end, and settles only on agent_settled", () => {
    const state = createInitialUiState({
      sessionId: "sess_12345678",
      modelLabel: "glm5.3",
      thinkingLevel: "low",
      cwd: "/workspace/demo",
      repoLabel: "demo · main",
    });

    applySessionEvent(state, { type: "agent_start" });
    assert.equal(state.phase, "streaming");

    applySessionEvent(state, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    applySessionEvent(state, {
      type: "message_update",
      usage: { output: 42, totalTokens: 120 },
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" },
    });
    applySessionEvent(state, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" },
    });
    assert.equal(state.entries[0]?.text, "Hello");
    assert.equal(state.entries[0]?.streaming, true);

    // Authoritative message_end replaces live buffer
    applySessionEvent(state, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Hello from Airi!" }],
      },
    });
    assert.equal(state.entries[0]?.text, "Hello from Airi!");
    assert.equal(state.entries[0]?.streaming, false);

    // agent_end does NOT mark idle (retries/queues may still follow)
    applySessionEvent(state, { type: "agent_end", willRetry: false });
    assert.equal(state.phase, "streaming");

    // agent_settled is the authoritative completion signal
    applySessionEvent(state, { type: "agent_settled", aborted: false });
    assert.equal(state.phase, "idle");
    assert.equal(state.statusDetail, "Ready");
    assert.ok(state.lastDurationMs !== null && state.lastDurationMs >= 1);
  });

  it("renders borderless airi chat with tool calls, queue bar, and handles Enter + Escape in createTestApp", () => {
    const state = createInitialUiState({
      sessionId: "sess_abcdef01",
      modelLabel: "glm5.3",
      thinkingLevel: "low",
      cwd: "/workspace/demo",
      repoLabel: "demo · main",
    });

    const submitted: Array<{ value: string; mode: string }> = [];
    let abortCount = 0;

    const { view, keys } = createAiriView({
      state,
      onSubmit: (value, mode) => submitted.push({ value, mode }),
      onAbort: () => {
        abortCount++;
      },
      onNewSession: () => {},
      onResumeSession: () => {},
    });

    const app = createTestApp({ columns: 96, rows: 24, view, keys });

    // Type a prompt and submit via Textarea
    app.type("inspect repo");
    app.press("enter");
    assert.deepEqual(submitted, [{ value: "inspect repo", mode: "steer" }]);

    // Simulate active tool execution and queued follow-up
    applySessionEvent(state, { type: "agent_start" });
    applySessionEvent(state, {
      type: "tool_execution_start",
      toolCallId: "call_1",
      toolName: "bash",
      args: { command: "ls -la" },
    });
    applySessionEvent(state, {
      type: "queue_update",
      steering: ["focus on src/"],
      followUp: ["run tests after"],
    });
    app.frame.redraw();
    app.settle();

    const screenText = app.screen().join("\n");
    assert.match(screenText, /Airi · glm5\.3/);
    assert.match(screenText, /demo · main/);
    assert.match(screenText, /bash/);
    assert.match(screenText, /steer \(1\)/);
    assert.match(screenText, /follow-up \(1\)/);
    // Zero upstream branding leaks on screen
    assert.doesNotMatch(screenText, /\bPi\b/);

    // Escape aborts active run
    app.press("escape");
    assert.equal(abortCount, 1);
  });

  it("parses slash commands and preserves argument case", () => {
    assert.deepEqual(parseSlashCommand("/name My Project Session"), {
      name: "name",
      args: "My Project Session",
    });
    assert.deepEqual(parseSlashCommand("/session"), { name: "session", args: "" });
    assert.equal(parseSlashCommand("hello"), null);
    assert.equal(getSlashCommandQuery("/res"), "res");
    assert.equal(getSlashCommandQuery("/name bob"), null);
    assert.equal(getSlashCommandQuery("/"), "");
    assert.equal(completeSlashCommand(matchSlashCommands("/name")[0]!), "/name ");
    assert.ok(matchSlashCommands("/re").some((command) => command.name === "resume"));
    assert.deepEqual(matchSlashCommands("/name bob"), []);
  });

  it("formats session stats and picker labels with Airi branding", () => {
    const stats: AiriSessionStats = {
      sessionFile: "/home/user/.airi/agent/sessions/demo/session.jsonl",
      sessionId: "sess_1234567890",
      userMessages: 12,
      assistantMessages: 9,
      toolCalls: 4,
      toolResults: 4,
      totalMessages: 21,
      tokens: {
        input: 12345,
        output: 6789,
        cacheRead: 1200,
        cacheWrite: 300,
        total: 20634,
      },
      cost: 0.1234,
      contextUsage: { tokens: 14500, contextWindow: 200000, percent: 7.25 },
    };
    const formatted = formatSessionStats(stats, {
      sessionName: "Refactor plan",
      cwd: "/workspace/demo",
      modelLabel: "glm5.3",
      thinkingLevel: "low",
    });
    assert.match(formatted, /Session info/);
    assert.match(formatted, /Refactor plan/);
    assert.match(formatted, /12,345 input/);
    assert.match(formatted, /Context: 14,500 \/ 200,000 tokens \(7\.3%\)/);
    assert.doesNotMatch(formatted, /\bPi\b/);

    const summary: SessionSummary = {
      id: "sess_abcdef123456",
      path: "/tmp/session.jsonl",
      cwd: "/workspace/demo",
      name: "Named session",
      firstMessage: "Inspect the repo",
      messageCount: 7,
      modified: new Date(0),
    };
    assert.match(formatSessionPickerLabel(summary, undefined, 200), /Named session/);
    assert.match(formatSessionPickerLabel(summary, "/tmp/session.jsonl", 200), /\(current\)/);
  });

  it("rebuilds transcript history after resuming a session", () => {
    const state = createInitialUiState({
      sessionId: "sess_resume01",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
    });
    loadSessionHistory(state, [
      { role: "user", content: "What changed?" },
      {
        role: "assistant",
        content: [{ type: "text", text: "Two files changed." }],
      },
    ]);
    assert.equal(state.entries.length, 2);
    assert.equal(state.entries[0]?.role, "user");
    assert.equal(state.entries[0]?.text, "What changed?");
    assert.equal(state.entries[1]?.role, "assistant");
    assert.equal(state.entries[1]?.text, "Two files changed.");
  });

  it("renders the slash-command palette and accepts a selection with Enter", () => {
    const state = createInitialUiState({
      sessionId: "sess_palette1",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
      repoLabel: "demo · main",
    });
    state.draft = "/";

    const submitted: string[] = [];
    const { view, keys } = createAiriView({
      state,
      onSubmit: (value) => submitted.push(value),
      onAbort: () => {},
      onNewSession: () => {},
      onResumeSession: () => {},
    });
    const app = createTestApp({ columns: 100, rows: 30, view, keys });
    app.settle();

    const screenText = app.screen().join("\n");
    assert.match(screenText, /\/new/);
    assert.match(screenText, /\/resume/);
    assert.match(screenText, /Resume another session/);
    assert.match(screenText, /enter complete/);

    app.press("down");
    app.press("enter");
    assert.equal(state.draft, "/resume");
    assert.deepEqual(submitted, []);
  });

  it("closes the slash-command palette with Escape without aborting", () => {
    const state = createInitialUiState({
      sessionId: "sess_palette2",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
    });
    state.draft = "/re";
    let aborts = 0;
    const { view, keys } = createAiriView({
      state,
      onSubmit: () => {},
      onAbort: () => {
        aborts++;
      },
      onNewSession: () => {},
      onResumeSession: () => {},
    });
    const app = createTestApp({ columns: 100, rows: 30, view, keys });
    app.settle();
    app.press("escape");
    assert.equal(state.commandMenuDismissed, true);
    assert.equal(aborts, 0);
  });

  it("renders the resume session picker and selects a session", () => {
    const state = createInitialUiState({
      sessionId: "sess_picker01",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
    });
    state.sessionPicker = {
      loading: false,
      items: [
        { path: "/tmp/alpha.jsonl", label: "Alpha session · 3 msgs" },
        { path: "/tmp/beta.jsonl", label: "Beta session · 5 msgs" },
      ],
      highlighted: "/tmp/alpha.jsonl",
    };

    let resumed = "";
    const { view, keys } = createAiriView({
      state,
      onSubmit: () => {},
      onAbort: () => {},
      onNewSession: () => {},
      onResumeSession: (path) => {
        resumed = path;
      },
    });
    const app = createTestApp({ columns: 100, rows: 30, view, keys });
    app.settle();

    const screenText = app.screen().join("\n");
    assert.match(screenText, /Resume session/);
    assert.match(screenText, /Alpha session/);
    assert.match(screenText, /Beta session/);

    app.press("enter");
    assert.equal(resumed, "/tmp/alpha.jsonl");
  });

  it("copies text selected with the mouse and shows a copy toast", () => {
    const state = createInitialUiState({
      sessionId: "sess_select01",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
      repoLabel: "demo · main",
    });
    state.entries = [
      { id: "usr_1", role: "user", text: "keep this line" },
      { id: "ast_1", role: "assistant", text: "Selectable answer text for copying." },
    ];

    const { view, keys } = createAiriView({
      state,
      onSubmit: () => {},
      onAbort: () => {},
      onNewSession: () => {},
      onResumeSession: () => {},
    });
    const app = createTestApp({ columns: 90, rows: 30, view, keys, mouse: true });
    app.settle();

    const start = app.find("Selectable answer text");
    assert.ok(start);
    const endX = start.x + "Selectable answer text".length - 1;
    const report = (code: number, x: number, y: number, end: string) =>
      `\x1b[<${code};${x + 1};${y + 1}${end}`;
    app.input(
      report(0, start.x, start.y, "M") +
        report(32, endX, start.y, "M") +
        report(0, endX, start.y, "m"),
    );

    assert.deepEqual(app.copied(), ["Selectable answer text"]);
    assert.equal(app.cell(start.x, start.y).bg, "#26324d");
    assert.match(app.screen().join("\n"), /Copied to clipboard/);
  });

  it("leaves the clipboard alone for a plain click on the conversation", () => {
    const state = createInitialUiState({
      sessionId: "sess_select02",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
    });
    state.entries = [{ id: "ast_1", role: "assistant", text: "Just a click." }];

    const { view, keys } = createAiriView({
      state,
      onSubmit: () => {},
      onAbort: () => {},
      onNewSession: () => {},
      onResumeSession: () => {},
    });
    const app = createTestApp({ columns: 80, rows: 24, view, keys, mouse: true });
    app.settle();

    const at = app.find("Just a click.");
    assert.ok(at);
    app.click(at.x, at.y);
    assert.deepEqual(app.copied(), []);
    assert.doesNotMatch(app.screen().join("\n"), /Copied to clipboard/);
  });

  it("keeps a blank row between the thought/tool summary and the response", () => {
    const state = createInitialUiState({
      sessionId: "sess_spacing01",
      modelLabel: "glm5.3",
      thinkingLevel: "off",
      cwd: "/workspace/demo",
    });
    state.entries = [
      {
        id: "ast_1",
        role: "assistant",
        text: "Thought answer.",
        thinking: "A short thought.",
        meta: { model: "glm5.3" },
      },
      {
        id: "ast_2",
        role: "assistant",
        text: "Tool answer.",
        tools: [
          {
            toolCallId: "t1",
            toolName: "bash",
            argsPreview: '{"command":"ps"}',
            status: "done",
            outputPreview: "",
            durationMs: 120,
          },
        ],
        meta: { model: "glm5.3" },
      },
    ];

    const { view, keys } = createAiriView({
      state,
      onSubmit: () => {},
      onAbort: () => {},
      onNewSession: () => {},
      onResumeSession: () => {},
    });
    const app = createTestApp({ columns: 90, rows: 30, view, keys });
    const lines = app.screen();

    const thought = lines.findIndex((line) => line.includes("1 thought"));
    const tool = lines.findIndex((line) => line.includes("1 tool"));
    assert.ok(thought >= 0);
    assert.ok(tool >= 0);
    assert.equal((lines[thought + 1] ?? "").trim(), "");
    assert.match(lines[thought + 2] ?? "", /Thought answer\./);
    assert.equal((lines[tool + 1] ?? "").trim(), "");
    assert.match(lines[tool + 2] ?? "", /Tool answer\./);
  });

  it("sanitizes upstream error text into Airi branding", () => {
    const sanitized = sanitizeUserFacingText(
      "Missing credentials in ~/.pi/agent/auth.json. Set PI_CODING_AGENT_DIR or run pi login.",
    );
    assert.match(sanitized, /~\/\.airi\/agent\/auth\.json/);
    assert.match(sanitized, /AIRI_HOME/);
    assert.match(sanitized, /airi login/);
    assert.doesNotMatch(sanitized, /\.pi\//);
  });
});
