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
} = {
  canvas: { bg: "#090c12", fg: "#e2e8f0" },
  composer: { bg: "#12151f", fg: "#f8fafc" },
  composerActive: { bg: "#171a26", fg: "#f8fafc" },
  composerBar: { bg: "#12151f", fg: "#a78bfa" },
  composerBarActive: { bg: "#171a26", fg: "#f59e0b" },
  composerAgent: { bg: "#12151f", fg: "#a78bfa" },
  composerMeta: { bg: "#12151f", fg: "#94a3b8" },
  composerThinking: { bg: "#12151f", fg: "#f59e0b", bold: true },
  userMessage: { bg: "#141722", fg: "#e2e8f0" },
  userMessageBar: { bg: "#141722", fg: "#a78bfa" },
  assistantAgent: { bg: "#090c12", fg: "#a78bfa" },
  assistantMeta: { bg: "#090c12", fg: "#64748b" },
  queueBar: { bg: "#141824", fg: "#f59e0b" },
  keyHint: { fg: "#94a3b8", bg: "#090c12" },
  keyLabel: { fg: "#475569", bg: "#090c12" },
  metric: { fg: "#64748b", bg: "#090c12" },
  commandMenu: { bg: "#0d111a", fg: "#cbd5e1" },
  commandSelected: { bg: "#1d2435", fg: "#f8fafc" },
  commandName: { fg: "#c4b5fd", bg: "#0d111a" },
  commandNameSelected: { fg: "#f8fafc", bg: "#1d2435", bold: true },
  commandDescription: { fg: "#8b98ab", bg: "#0d111a" },
  commandDescriptionSelected: { fg: "#cbd5e1", bg: "#1d2435" },
  commandHint: { fg: "#64748b", bg: "#0d111a" },
  commandHintSelected: { fg: "#94a3b8", bg: "#1d2435" },
  commandAccent: { fg: "#a78bfa", bg: "#1d2435", bold: true },
  pickerSurface: { bg: "#12151f", fg: "#f8fafc" },
  pickerSelected: { fg: "#090c12", bg: "#a78bfa", bold: true },
  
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
  code: { fg: "#e2e8f0", bg: "#161925" },
  link: { fg: "#60a5fa" },
  border: { fg: "#1e293b" },
  match: { fg: "#f59e0b", bold: true },
};
