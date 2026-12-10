# Airi

Airi is a branded coding and agent terminal workspace powered in-process by `@earendil-works/pi-coding-agent` and rendered with a scratch-built terminal interface using `tui` (`tui-sdk.dev`).

## Prerequisites

- **Node.js 24+** (native TypeScript execution via `node src/cli.ts`, ES modules)
- At least one configured model provider API key (e.g. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, or a custom provider in `~/.airi/agent/models.json`)
- Optional for native `scriptc` experiments: `clang`, `lld`, `binutils`, `libc6-dev`

## Quick Start

```bash
npm install
npm start
```

Or run the minimal end-to-end scaffold (one session wired to a minimal `tui` chat loop):

```bash
npm run scaffold
```

## CLI Usage

```bash
airi                    # Continue most recent session in cwd, or start a new one
airi --new              # Start a fresh Airi session
airi --sessions         # Pick a saved Airi session interactively (tui/prompt)
airi --codemode         # Enable codemode + tool_search extensions
airi --mcp              # Enable MCP extension (loads ~/.airi/agent/mcp.json)
airi --agent-mcp        # Expose Airi's TUI over MCP via tui/agent
airi --help             # Show Airi help
```

## Interactive Keybindings

| Key | Action |
| --- | --- |
| `Enter` | Send prompt (idle) or queue a **steering** message (streaming) |
| `Alt+Enter` | Queue a **follow-up** message while streaming |
| `Escape` | Abort active generation / tool execution |
| `Tab` / `Shift+Tab` | Move focus between input and transcript scroll area |
| `Ctrl+N` | Start a new session (rebinds subscriptions cleanly) |
| `Ctrl+C` | Dispose session and exit Airi |

## Slash Commands

Type `/` in the composer to open the command palette. Use `↑` / `↓` to move, `Enter` to accept the highlighted command, and `Esc` to dismiss it.

| Command | Description |
| --- | --- |
| `/new` | Start a new session |
| `/resume` | Resume another session |
| `/name [name]` | Set the session display name, or show the current name |
| `/session` | Show current session information and statistics |
| `/compact` | Compact the current context |
| `/abort` | Abort the active run |
| `/clear` | Clear the transcript view |
| `/help` | Show commands and shortcuts |
| `/quit` | Exit Airi |

## Scripts & Verification

```bash
npm run typecheck         # Type-check all TypeScript sources
npm test                  # Run headless TUI tests via tui createTestApp
npm run audit:branding    # Scan source/build output for leftover upstream naming
```

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Boundary between Pi SDK and Airi
- [`docs/BRANDING.md`](docs/BRANDING.md) — Branding inventory, paths, persona, and audit workflow
- [`docs/RISKS_AND_GAPS.md`](docs/RISKS_AND_GAPS.md) — SDK stability, version pinning, and `scriptc` constraints
