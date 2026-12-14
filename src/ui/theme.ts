import { defaultTheme, type StyleInput, type Theme } from "tui";

export const airiSurfaces: {
  canvas: StyleInput;
  composer: StyleInput;
  composerActive: StyleInput;
  composerBar: StyleInput;
  composerBarActive: StyleInput;
  composerAgent: StyleInput;
  composerMeta: StyleInput;
  composerThinking: StyleInput;
  userMessage: StyleInput;
  userMessageBar: StyleInput;
  assistantAgent: StyleInput;
  assistantMeta: StyleInput;
  queueBar: StyleInput;
  keyHint: StyleInput;
  keyLabel: StyleInput;
  metric: StyleInput;
  commandMenu: StyleInput;
  commandSelected: StyleInput;
  commandName: StyleInput;
  commandNameSelected: StyleInput;
  commandDescription: StyleInput;
  commandDescriptionSelected: StyleInput;
  commandHint: StyleInput;
  commandHintSelected: StyleInput;
  commandAccent: StyleInput;
  pickerSurface: StyleInput;
  pickerSelected: StyleInput;
  selection: StyleInput;
  toastSurface: StyleInput;
  toastBar: StyleInput;
  toastClose: StyleInput;
} = {
  canvas: { fg: "#e2e8f0" },
  composer: { bg: "#12151f", fg: "#f8fafc" },
  composerActive: { bg: "#171a26", fg: "#f8fafc" },
  composerBar: { bg: "#12151f", fg: "#a78bfa" },
  composerBarActive: { bg: "#171a26", fg: "#f59e0b" },
  composerAgent: { bg: "#12151f", fg: "#a78bfa" },
  composerMeta: { bg: "#12151f", fg: "#94a3b8" },
  composerThinking: { bg: "#12151f", fg: "#f59e0b", bold: true },
  userMessage: { fg: "#e2e8f0" },
  userMessageBar: { fg: "#a78bfa" },
  assistantAgent: { fg: "#a78bfa" },
  assistantMeta: { fg: "#64748b" },
  queueBar: { fg: "#f59e0b" },
  keyHint: { fg: "#94a3b8" },
  keyLabel: { fg: "#475569" },
  metric: { fg: "#64748b" },
  commandMenu: { fg: "#cbd5e1" },
  commandSelected: { fg: "#f8fafc" },
  commandName: { fg: "#c4b5fd" },
  commandNameSelected: { fg: "#f8fafc", bold: true },
  commandDescription: { fg: "#8b98ab" },
  commandDescriptionSelected: { fg: "#cbd5e1" },
  commandHint: { fg: "#64748b" },
  commandHintSelected: { fg: "#94a3b8" },
  commandAccent: { fg: "#a78bfa", bold: true },
  pickerSurface: { fg: "#f8fafc" },
  pickerSelected: { fg: "#090c12", bold: true },
  selection: { bg: "#26324d", fg: "#f8fafc" },
  toastSurface: { fg: "#e2e8f0" },
  toastBar: { fg: "#38bdf8" },
  toastClose: { fg: "#64748b" },
};

export const airiTheme: Theme = {
  ...defaultTheme,
  primary: { fg: "#a78bfa", bold: true },
  heading: { fg: "#f8fafc", bold: true },
  success: { fg: "#34d399" },
  destructive: { fg: "#fb7185", bold: true },
  muted: { fg: "#64748b" },
  highlight: { fg: "#f59e0b", bold: true },
  selected: { fg: "#090c12", bg: "#a78bfa", bold: true },
  code: { fg: "#e2e8f0" },
  link: { fg: "#60a5fa" },
  border: { fg: "#1e293b" },
  match: { fg: "#f59e0b", bold: true },
};
