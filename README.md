# agent-mem

Shared project-level file-based memory plugin for **Antigravity (`agy`)**, **pi**, and **DeepSeek Harness (`dsh`)**, fully compatible with **Claude Code**'s auto-memory directory and markdown format.

All three harnesses install from the **same repository root** and share a single zero-dependency ESM core (`core/`).

## Shared Memory Layout

```text
<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<claude-slug>/memory/
├── MEMORY.md       # index: one `- [Title](file.md) — hook` line per topic
└── <topic>.md      # one topic per file with Claude Code frontmatter
```

- Keys on the enclosing git repository's main worktree (`git rev-parse --path-format=absolute --git-common-dir`), so linked `git worktree`s share one memory directory.
- Mirrors `$CLAUDE_CONFIG_DIR` and `autoMemoryDirectory` from `<configDir>/settings.json`.
- Keeps a **frozen** `MEMORY.md` snapshot in the session system prompt for prefix caching, and announces external `MEMORY.md` edits made while the session is idle at the start of the next turn.

## Install

### Antigravity (`agy`)

```bash
# Remote
agy plugin install https://github.com/sjet47/agent-mem

# Local development symlink
ln -s /home/sjet/repo/agent-mem ~/.gemini/config/plugins/agent-mem
```

Provides:
- Lifecycle hooks (`SessionStart`, `PreInvocation`, `Stop`) via `hooks.json` -> `agy/hook.mjs`
- Right auxiliary pane **Memory** sidecar (`sidecars/memory_panel/`, zero MCP servers)
- Env overrides: `AGENT_MEM_REFRESH=false`, `AGENT_MEM_REFRESH_MAX_CHARS=16000` (also honors legacy `AGY_NOTE_REFRESH*`)

### pi

```bash
# Remote
pi install git:github.com/sjet47/agent-mem

# Local development
pi install /home/sjet/repo/agent-mem
```

Provides:
- `session_start`, `before_agent_start`, and `agent_end` hooks via `pi/index.ts`
- `/memory` two-level TUI browser overlay (search, markdown detail view, external editor, safe delete)
- Configured in `~/.pi/agent/settings.json` via `memoryRefresh` (`true`) and `memoryRefreshMaxChars` (`16000`)

### DeepSeek Harness (`dsh`)

```bash
# Remote (via pnpm / Web Plugins UI)
dsh plugin add github:sjet47/agent-mem

# Local development
dsh plugin add link:/home/sjet/repo/agent-mem
```

Then enable the `agent-mem` bundle in the profile and restart `dsh`.

Provides:
- Agent-scoped `agent-mem:memory` system prompt section + `agent/pre-step` `<system-reminder>` between-turn refresh
- `/memory` and `/memory path` commands + Web UI `shell.overlay` browser panel and session header button (`/api/agent-mem/*`)
- Host `Config`: `enabled`, `snapshotMaxChars`, `maxBodyBytes`, `memoryRefresh`, `memoryRefreshMaxChars`

### Standalone CLI / TUI (`amem`)

Zero extra dependencies — runs directly on Node ESM:

```bash
# Local symlink onto PATH
ln -s /home/sjet/repo/agent-mem/cli/main.mjs ~/.local/bin/amem

# Or install globally via npm
npm install -g github:sjet47/agent-mem
```

Provides:
- Interactive full-screen TUI (`amem` for current git project, `amem --all` to pick across all projects): fuzzy filter, `metadata.type` / size / age columns, Markdown detail view, `$VISUAL`/`$EDITOR` editing (`Enter`/`e`/`Ctrl+E`), new memory scaffolding (`Ctrl+N`), `MEMORY.md` editing (`Ctrl+O`), one-key orphan indexing (`Ctrl+A`), double-`Ctrl+D` atomic delete, and cross-project switcher (`Ctrl+P`).
- Non-interactive subcommands: `amem list`, `amem projects`, `amem search <query> [--all]`, `amem show <slug>`, `amem edit <slug|index>`, `amem new <slug>`, `amem rm <slug>`, `amem path`, `amem doctor [--all] [--strict]`.

## Repository Structure

```text
agent-mem/
├── .antigravity-plugin/plugin.json   # Antigravity plugin manifest
├── hooks.json                        # Antigravity lifecycle hooks -> agy/hook.mjs
├── sidecars/memory_panel/            # Antigravity auxiliary-pane Memory sidecar
├── assets/logo.svg                   # Shared plugin icon (agy + dsh)
├── package.json                      # Shared pi + dsh + amem bin manifest
├── core/                             # Single source of truth (pure Node ESM + .d.mts)
├── cli/                              # Standalone `amem` CLI & full-screen TUI
├── agy/                              # Antigravity hook runner & session state
├── pi/                               # Pi extension + TUI /memory overlay
├── dsh/                              # DSH Cordis Host plugin, Web client & built lib/
├── scripts/                          # DSH build & client SSR smoke test
└── test/                             # Unit & integration tests for core, cli, agy, pi, dsh
```

## Development

```bash
pnpm install
npm run build        # compile dsh/src -> dsh/lib (committed for direct git install)
npm run typecheck    # typecheck pi/ + dsh host + dsh client
npm test             # core + agy + pi + dsh tests + dsh client SSR smoke test
agy plugin validate --strict .
```
