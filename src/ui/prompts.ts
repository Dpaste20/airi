import { select, spinner } from "tui/prompt";
import type { SessionSummary } from "../engine/runtime.ts";

/**
 * Interactive session picker rendered inline below the cursor using tui/prompt.
 * Returns the selected session file path, "new" for a fresh session, or null on cancel.
 */
export async function pickSessionInteractive(
  sessions: SessionSummary[],
): Promise<string | "new" | null> {
  const items = [
    { value: "new", label: "+ Start a new Airi session" },
    ...sessions.map((s) => ({
      value: s.path,
      label: `${s.id.slice(0, 8)} — ${s.firstMessage.slice(0, 64)}`,
    })),
  ];

  return select({
    message: "Select an Airi session",
    items,
  });
}

/**
 * Displays an inline startup spinner while Airi initializes its session and extensions.
 */
export function startBootSpinner(label = "Starting Airi") {
  return spinner({ message: label, output: process.stderr });
}
