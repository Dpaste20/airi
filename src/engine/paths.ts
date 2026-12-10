import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface AiriPaths {
  /** Root Airi directory (default: ~/.airi, overridable via AIRI_HOME). */
  homeDir: string;
  /** Agent config directory (default: ~/.airi/agent). */
  agentDir: string;
  /** Root directory for persisted session JSONL trees. */
  sessionsRootDir: string;
  /** Project-scoped session directory for a specific working directory. */
  sessionDirFor(cwd: string): string;
}

function encodeCwdForSessions(cwd: string): string {
  const normalized = resolve(cwd).replace(/^\/+/, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
  return `--${normalized || "root"}--`;
}

/**
 * Resolves Airi-owned config and session directories and configures
 * upstream engine environment variables before SDK initialization so
 * no ~/.pi files or upstream update checks are triggered.
 */
export function resolveAiriPaths(): AiriPaths {
  const homeDir = process.env.AIRI_HOME
    ? resolve(process.env.AIRI_HOME)
    : join(homedir(), ".airi");
  const agentDir = join(homeDir, "agent");
  const sessionsRootDir = join(agentDir, "sessions");

  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionsRootDir, { recursive: true });

  // Redirect upstream engine defaults to Airi-owned storage and disable
  // upstream version pings before any SDK module reads process.env.
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_SKIP_VERSION_CHECK = "1";

  return {
    homeDir,
    agentDir,
    sessionsRootDir,
    sessionDirFor(cwd: string): string {
      const dir = join(sessionsRootDir, encodeCwdForSessions(cwd));
      mkdirSync(dir, { recursive: true });
      return dir;
    },
  };
}
