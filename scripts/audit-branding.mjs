#!/usr/bin/env node
/**
 * Branding audit script (Deliverable 4):
 * Scans user-facing source files, dist/ build output, and optionally
 * node_modules/@earendil-works/pi-coding-agent (--deps) for leftover
 * upstream "pi" naming that could leak to users.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INCLUDE_DEPS = process.argv.includes("--deps");

// Files allowed to import @earendil-works/pi-coding-agent or test/sanitize upstream strings
const ALLOWED_ENGINE_BOUNDARY = new Set([
  "src/engine/paths.ts",
  "src/engine/runtime.ts",
  "src/engine/branding.ts",
  "src/engine/events.ts",
  "src/scaffold/minimal.ts",
  "scripts/audit-branding.mjs",
  "test/ui.test.ts",
  "package.json",
]);

const LEAK_PATTERNS = [
  { name: "dot-pi path", regex: /~?\/?\.pi(?:\/|\b)/g },
  { name: "PI_ env var", regex: /\bPI_[A-Z0-9_]+\b/g },
  { name: "pi-coding-agent", regex: /pi-coding-agent/gi },
  { name: "pi.dev URL", regex: /https?:\/\/(?:docs\.)?pi\.dev[^\s"')`>]*/gi },
  { name: "standalone Pi product name", regex: /\bPi\b/g },
];

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git") continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|cjs|json)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function scanFile(filePath, relPath) {
  const content = readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  const hits = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pattern of LEAK_PATTERNS) {
      pattern.regex.lastIndex = 0;
      if (pattern.regex.test(line)) {
        hits.push({
          file: relPath,
          line: i + 1,
          rule: pattern.name,
          snippet: line.trim().slice(0, 120),
        });
      }
    }
  }
  return hits;
}

const targets = [
  ...walkFiles(join(ROOT, "src")),
  ...walkFiles(join(ROOT, "dist")),
  ...walkFiles(join(ROOT, "test")),
];

const violations = [];
const boundaryMatches = [];

for (const filePath of targets) {
  const relPath = relative(ROOT, filePath).replaceAll("\\", "/");
  const hits = scanFile(filePath, relPath);
  if (hits.length === 0) continue;

  if (ALLOWED_ENGINE_BOUNDARY.has(relPath)) {
    boundaryMatches.push(...hits);
  } else {
    violations.push(...hits);
  }
}

console.log(`Airi Branding Audit — scanned ${targets.length} file(s)`);
console.log(`Engine-boundary references (expected): ${boundaryMatches.length}`);

if (violations.length > 0) {
  console.error(`\nFAIL: Found ${violations.length} user-facing branding leak(s):`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.snippet}`);
  }
  process.exitCode = 1;
} else {
  console.log("PASS: Zero user-facing upstream branding leaks found in src/cli.ts, src/ui/**, and dist/.");
}

if (INCLUDE_DEPS) {
  const depDir = join(ROOT, "node_modules", "@earendil-works", "pi-coding-agent", "dist");
  if (!existsSync(depDir)) {
    console.log("\n[deps] node_modules/@earendil-works/pi-coding-agent/dist not installed yet; run npm install first.");
  } else {
    const depFiles = walkFiles(depDir);
    let depHits = 0;
    for (const f of depFiles) {
      depHits += scanFile(f, relative(ROOT, f)).length;
    }
    console.log(`\n[deps] Scanned ${depFiles.length} SDK dist file(s): ${depHits} upstream string occurrence(s).`);
    console.log("[deps] Ensure user-visible error paths pass through sanitizeUserFacingText() in src/engine/branding.ts.");
  }
}
