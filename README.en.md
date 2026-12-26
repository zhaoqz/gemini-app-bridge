# gemini-app-bridge

[简体中文](README.md) | English

> Public derivative `zhaoqz/gemini-app-bridge` based on [cliffcat/agy-gemini-bridge](https://github.com/cliffcat/agy-gemini-bridge) (MIT License). Preserves the original MIT copyright notice and full CLI/MCP compatibility while adding first-time guided onboarding (`--init`), read-only diagnostics (`--doctor`), safe parallel dispatch, and conversation-bound follow-ups.

A zero-dependency stdio MCP bridge connecting local MCP clients / terminals (Codex, Claude Code, Antigravity `agy`, Pi, etc.) with the **macOS Gemini desktop app (`com.google.GeminiMacOS`)**.

**Not a reverse proxy, no API keys, no sudo/passwords, no Full Disk Access**: this bridge automates your signed-in macOS Gemini.app via Apple Accessibility (`AXUIElement`) without stealing foreground focus.

![Gemini desktop app receiving a collaborative task and writing a receipt](assets/demo.png)

## Channel Boundaries: Gemini App, Antigravity, and Gemini CLI Do Not Replace Each Other

- **Gemini App (macOS desktop)**: invoked via `./bin/gemini-app-mcp` (or the compatible `./bin/agy-gemini-mcp` entrypoint), directly driving `com.google.GeminiMacOS` across `task` / `chat` / `image` / `notebook`.
- **Antigravity**: a separate `agy` CLI / `dispatch_antigravity` channel; do not substitute it when Gemini App is requested.
- **Gemini CLI**: a separate CLI / API / OAuth channel; not equivalent to Gemini App.
- When Gemini App is requested, route through this bridge directly. If blocked by permissions or busy state, report and wait rather than silently switching channels. Keep follow-ups on the original `taskId` / `conversationId`.

## 5-Minute Setup (Step-by-Step)

### 1. Prerequisites

- **macOS** (Apple Silicon or Intel)
- **Node.js 18+** (`node -v`)
- **Xcode Command Line Tools** (`xcode-select --install`, providing `swiftc`)
- Official macOS **Gemini.app** installed (`/Applications/Gemini.app`) and signed in

### 2. Clone and Run Guided Setup (`--init`)

```bash
git clone https://github.com/zhaoqz/gemini-app-bridge.git
cd gemini-app-bridge
./bin/gemini-app-mcp --init
```

Safety guarantees of `--init`:
- **Read-only preflight first**: runs `--doctor` before proposing any action.
- **Confirmation-gated**: never builds `.build/gemini-ax` or writes optional skill symlinks without explicit `y` confirmation (or explicit `--yes` in non-interactive mode).
- **Least privilege**: never asks for `sudo`, system passwords, or Full Disk Access; only guides granting Accessibility to the **host app launching the bridge** and authorizing individual project folders inside Gemini.app.

You can also run read-only diagnostics anytime:

```bash
./bin/gemini-app-mcp --doctor
# Machine-readable JSON (never prints private conversation titles, tasks, or secrets by default)
./bin/gemini-app-mcp --doctor --json
# Check a specific target project directory as well
./bin/gemini-app-mcp --doctor --workspace /abs/path/to/your/project
```

### 3. macOS Permissions (By OS Version)

`--doctor` checks the actual `AXIsProcessTrusted()` status (**never treating helper `ok: true` as permission granted**) and identifies the host app path macOS TCC evaluates (e.g., Terminal, iTerm2, Cursor, VS Code, Antigravity):

- **macOS 27.3 and newer**:
  1. Open **System Settings → Privacy & Security → System & App Protection Override** and select the host app launching this bridge.
  2. If macOS offers app-specific access, select only Gemini.app; check the legacy Accessibility pane if that is what your system displays.
  3. Do **not** grant Full Disk Access and do **not** run with `sudo`.
  4. Restart the host app and re-run `./bin/gemini-app-mcp --doctor` until exit code is `0`.
- **macOS 27.0–27.2**: look for Device Control and Data Access. **Earlier macOS versions**:
  1. Open **System Settings → Privacy & Security → Accessibility** and enable ONLY the host app launching this bridge.
  2. Restart the host app and re-run `./bin/gemini-app-mcp --doctor` until exit code is `0`.

### 4. `--doctor` Exit Codes (Machine-Readable)

| Exit Code | Meaning | Typical Causes |
|---|---|---|
| `0` | Ready / Pass (warnings allowed) | Environment, Accessibility, window, and MCP handshake all passed |
| `1` | Environment / runtime error | Non-macOS, Node < 18, missing `swiftc`/`.build/gemini-ax`, Gemini.app missing/not running, MCP handshake failure |
| `2` | Invalid CLI usage | Unknown command or malformed flags |
| `3` | Accessibility not granted | `AXIsProcessTrusted()` is `false` (even if helper returned `ok: true`) |
| `4` | Gemini window / login / UI / workspace error | No main window, sign-in/onboarding screen blocking composer, UI anchors missing, invalid `--workspace` |
| `5` | Strict warnings (`--strict` only) | Zero errors, but warnings exist (outdated helper, UI version drift, no folder chip observed) |

## First Real Minimal Tests

### Test 1: Minimal `chat` Round-Trip (No Folder Authorization Needed)

```bash
./bin/gemini-app-mcp --dispatch --mode chat --task "Reply with only: BRIDGE_OK" --wait 60
```

Returns JSON with `taskId`, `conversationId`, and `reply: "BRIDGE_OK"`.

### Test 2: Same-Session Follow-Up (`--revise`)

Continue in the **same conversation** using the `taskId` returned above:

```bash
./bin/gemini-app-mcp --revise --task-id "YOUR_TASK_ID" --feedback "Now reply with only: FOLLOWUP_OK" --wait 60
```

### Test 3: New `task` Mode Run (With Project Folder)

1. In Gemini.app, switch to **Task** mode → **Folder** → **Add new folder…** and authorize **only** the single project directory you want to work on (one-time manual step).
2. Dispatch a minimal task (default prompt instructs Gemini to work in an isolated `git worktree` and write a receipt under `<workspace>/receipts/`):

```bash
./bin/gemini-app-mcp --dispatch --mode task --workspace /abs/path/to/your/project --task "Write a one-line smoke note in receipts/ and report back" --wait 120
```

3. If `pending` is returned, poll with `--wait --task-id "YOUR_TASK_ID"`. To iterate on the same task, use `--revise --task-id "YOUR_TASK_ID" --feedback "..."`.

## Connect to MCP Clients (Optional Skill)

```bash
CMD=/abs/path/to/gemini-app-bridge/bin/gemini-app-mcp
```

| Client | Command / Config |
|---|---|
| **Codex** | `codex mcp add gemini-app-bridge -- "$CMD"` |
| **Claude Code** | `claude mcp add gemini-app-bridge "$CMD"` |
| **Pi** | `pi mcp add gemini-app-bridge -- "$CMD"` |
| **Antigravity (`agy`) / Generic MCP JSON** | Add the snippet below to `~/.gemini/config/mcp_config.json` |

```json
{
  "mcpServers": {
    "gemini-app-bridge": {
      "command": "/abs/path/to/gemini-app-bridge/bin/gemini-app-mcp",
      "args": []
    }
  }
}
```

> Direction note: this bridge is **Agent → Gemini App**. Register it in your local Agent / IDE client — do **not** add it to Gemini.app's built-in "Local MCP Connector" settings.

Optional Skill symlink (can also be confirmed during `--init`):

```bash
mkdir -p ~/.agents/skills && ln -s /abs/path/to/gemini-app-bridge/skills/gemini-bridge ~/.agents/skills/gemini-bridge
```

## Capabilities & Compatibility

- **Full Backwards Compatibility**: `./bin/agy-gemini-mcp` and `./bin/gemini-app-mcp` (symlink) are equivalent; all existing CLI flags (`--status`, `--dispatch`, `--wait`, `--revise`) and MCP tools (`gemini_status`, `gemini_dispatch`, `gemini_wait`, `gemini_revise`) remain compatible.
- **No Focus Stealing & Resilient UI Matching**: Native Swift `AXUIElement` automation (`src/gemini-ax.swift`) with AX-first + background shortcut fallback; handles `-` / `–` / `—` window title separators across Gemini.app versions and locales.
- **Safe Parallel Dispatch & Bound Follow-Ups**: Allows starting a new independent conversation while an identifiable background task is running (`GEMINI_BRIDGE_SERIAL_ONLY=1` restores strict serial mode); `gemini_revise` stays bound to the original `taskId` / `conversationId` and supports adopting manual conversations.
- **Four Modes**: `task` (multi-folder pre-auth sync + receipt + lease renewal), `chat`, `image` (dialog-free PNG export), and `notebook`.

## Troubleshooting

1. **`--status` shows `ok: true`, yet dispatch fails with `ax_not_trusted`**: `ok: true` only means the helper returned JSON. Run `./bin/gemini-app-mcp --doctor`, grant Accessibility to the detected host app (plus check `System & App Protection Override` on macOS 27.3+), restart the host app, and re-run `--doctor`.
2. **`no_window`**: Run `open -a Gemini` or press `⌘N` inside Gemini.app to open a main window, then re-run `--doctor`.
3. **`login_or_composer_not_observable`**: Bring Gemini.app forward, confirm you are signed into your Google account and past any onboarding modal, then re-run `--doctor`.
4. **`folder_not_authorized`**: In Gemini.app Task mode, manually click **Folder → Add new folder…** to authorize that specific project directory once (never authorize your entire home directory or Full Disk Access).
5. **UI version/locale warning (`ui_compat_warning` / `ui_anchors_missing`)**: Run a minimal `chat` smoke test; if selectors drifted after a Gemini.app update, inspect `<stateDir>/bridge.log` and update `src/gemini-ax.swift`.

## Development & Tests

```bash
./bin/build.sh
node --test test/server.test.mjs test/onboarding.test.mjs
```

## Upstream Attribution & License

- Derived from `cliffcat/agy-gemini-bridge` under the **MIT License**.
- See [LICENSE](LICENSE) for full copyright and license terms.
