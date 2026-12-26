# gemini-app-bridge

简体中文 | [English](README.en.md)

> 基于 `cliffcat/agy-gemini-bridge`（MIT License）的公开派生版 `zhaoqz/gemini-app-bridge`，保留原作者版权声明与全部兼容入口，并新增首次安装引导（`--init`）、只读环境诊断（`--doctor`）、安全并行派单与同会话绑定续问。

Codex、Claude Code、Antigravity（`agy`）、Pi 等本地 MCP 客户端 / 终端与 **macOS Gemini 桌面端（`com.google.GeminiMacOS`）** 之间的零依赖 stdio MCP 协作桥。

**不是反向代理、不调 API、不索求密码或全盘访问**：本项目通过 macOS「辅助功能（Apple Accessibility）」操作已登录的 Gemini 桌面端，且默认不抢占前台焦点。

![Gemini 桌面端收到的协作任务与回执文件](assets/demo.png)

## 执行渠道边界：Gemini App、Antigravity 与 Gemini CLI 互不替代

- **Gemini App（macOS 桌面端）**：使用 `./bin/gemini-app-mcp`（兼容原 `./bin/agy-gemini-mcp` 入口），直接调度 `com.google.GeminiMacOS`，支持 `task` / `chat` / `image` / `notebook`。
- **Antigravity**：使用独立的 `agy` CLI 或宿主 `dispatch_antigravity`，不能替代用户指定的 Gemini App。
- **Gemini CLI**：独立的 CLI / API / OAuth 通道，不等同于 Gemini App。
- 当用户明确指定 Gemini App 时，直接走本桥接；遇到授权或忙态阻塞时如实报告并等待，不自动切换到其他执行渠道。已有会话沿用原 `taskId` / `conversationId` 追问，不另开新任务。

## 五分钟上手（一步步安装与自检）

### 1. 前置要求

- **macOS**（Apple Silicon 或 Intel）
- **Node.js 18+**（`node -v` 检查）
- **Xcode Command Line Tools**（提供 `swiftc`：`xcode-select --install`）
- 已安装并登录官方 macOS 版 **Gemini.app**（`/Applications/Gemini.app`）

### 2. 获取仓库并运行交互式引导 `--init`

```bash
git clone https://github.com/zhaoqz/gemini-app-bridge.git
cd gemini-app-bridge
./bin/gemini-app-mcp --init
```

`--init` 的安全原则：
- **只读预检优先**：先运行完整 `--doctor` 检查，不擅自修改系统或写入配置。
- **确认门控**：仅在你明确输入 `y` 确认（或非交互模式下显式传 `--yes`）后，才会编译 `.build/gemini-ax` 或创建可选 Skill 软链。
- **最小权限**：绝不要求 `sudo`、系统密码或「完全磁盘访问权限（Full Disk Access）」；仅引导为**拉起桥接的宿主应用**开启辅助功能权限，以及在 Gemini App 内仅授权目标项目文件夹。

你也可以随时单独运行只读诊断：

```bash
./bin/gemini-app-mcp --doctor
# 机器可读 JSON 输出（默认不输出任何私人对话标题、任务正文或密钥）
./bin/gemini-app-mcp --doctor --json
# 附带检查目标项目目录
./bin/gemini-app-mcp --doctor --workspace /abs/path/to/your/project
```

### 3. macOS 权限授权（按系统版本区分）

`--doctor` 会明确检查 `AXIsProcessTrusted()` 的真实状态（**绝不把 `status.ok === true` 误判为已授权**），并自动识别当前需要授权的宿主应用路径（如 Terminal / iTerm2 / Cursor / VS Code / Antigravity）：

- **macOS 27.3 及以上**：
  1. 打开「系统设置 → 隐私与安全性 → **System & App Protection Override**」，找到拉起本桥接的宿主程序。
  2. 若支持选择被控制的应用，仅选择 Gemini.app；若系统仍显示旧版辅助功能入口，再检查 Accessibility。
  3. **不要**开启完全磁盘访问权限，**不要**用 `sudo` 运行。
  4. 重启该宿主应用，重跑 `./bin/gemini-app-mcp --doctor` 确认退出码为 `0`。
- **macOS 27.0–27.2：查找 Device Control and Data Access；更早版本**：
  1. 打开「系统设置 → 隐私与安全性 → 辅助功能（Accessibility）」，仅勾选拉起本桥接的宿主应用。
  2. 重启该宿主应用，重跑 `./bin/gemini-app-mcp --doctor` 确认退出码为 `0`。

### 4. `--doctor` 退出码约定（便于脚本与 CI 集成）

| 退出码 | 含义 | 典型场景 |
|---|---|---|
| `0` | 通过（允许存在非阻塞警告） | 环境、权限、窗口、MCP 握手均正常 |
| `1` | 环境或运行前提失败 | 非 macOS、Node < 18、缺 `swiftc`/`.build/gemini-ax`、Gemini.app 未安装/未启动、MCP 握手失败 |
| `2` | 命令行参数错误 | 非法子命令或参数 |
| `3` | 系统辅助功能未授权 | `AXIsProcessTrusted()` 返回 `false`（即使 helper 返回 `ok: true`） |
| `4` | Gemini 窗口/登录态/UI 或项目目录异常 | 无主窗口、处于登录引导页未见输入框、关键 UI 锚点缺失、`--workspace` 路径无效 |
| `5` | 严格模式警告（仅 `--strict`） | 无错误但存在警告（如 helper 过期、UI 版本偏移、当前未挂载文件夹芯片） |

## 第一次真实最小测试

### 测试 1：最小 `chat` 闭环（无需授权项目文件夹）

```bash
./bin/gemini-app-mcp --dispatch --mode chat --task "只回复：BRIDGE_OK" --wait 60
```

成功后会返回包含 `taskId`、`conversationId` 与 `reply` 的 JSON。如果状态为 `pending`，按返回的 taskId 使用 `--wait` 续等。

### 测试 2：同会话追问（`--revise` 绑定原对话）

用上一步返回的 `taskId` 在**同一个对话**里继续追问（不会新建对话）：

```bash
./bin/gemini-app-mcp --revise --task-id "YOUR_TASK_ID" --feedback "再只回复：FOLLOWUP_OK" --wait 60
```

### 测试 3：新任务模式（`task` 模式 + 独立项目目录）

1. 先在 Gemini.app 切到「任务」模式 → 点击「文件夹」→「添加新文件夹…」，**仅授权你需要协作的单个项目目录**（只需手动授权一次）。
2. 运行任务派发（默认提示词鼓励在隔离 `git worktree` 中修改，并在 `<workspace>/receipts/` 写入回执）：

```bash
./bin/gemini-app-mcp --dispatch --mode task --workspace /abs/path/to/your/project --task "在 receipts/ 写入一行测试说明并汇报" --wait 120
```

3. 如超时返回 `pending`，用 `--wait` 继续等待；收到回执后如有修改意见，用 `--revise --task-id <taskId> --feedback "..."` 在同一对话迭代。

## 注册到各 MCP 客户端（可选安装 Skill）

```bash
CMD=/abs/path/to/gemini-app-bridge/bin/gemini-app-mcp
```

| 客户端 | 配置命令 / 路径 |
|---|---|
| **Codex** | `codex mcp add gemini-app-bridge -- "$CMD"` |
| **Claude Code** | `claude mcp add gemini-app-bridge "$CMD"` |
| **Pi** | `pi mcp add gemini-app-bridge -- "$CMD"` |
| **Antigravity (`agy`) / 通用 JSON** | 在 `~/.gemini/config/mcp_config.json` 添加下方片段 |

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

> 方向提示：本仓库用于 **Agent → Gemini App**，请配置在你的本地 Agent / IDE 客户端，**不要**填进 Gemini 桌面端自带的「本地 MCP 连接器」弹窗。

可选安装配套 Skill（也可在 `--init` 交互确认时自动链接）：

```bash
mkdir -p ~/.agents/skills && ln -s /abs/path/to/gemini-app-bridge/skills/gemini-bridge ~/.agents/skills/gemini-bridge
```

## 核心能力与兼容性

- **全入口兼容**：保留 `./bin/agy-gemini-mcp` 与新主入口 `./bin/gemini-app-mcp`（软链等价），以及 `--status` / `--dispatch` / `--wait` / `--revise` 全部原 CLI 与 MCP 工具接口。
- **零抢焦点 & AX 优先 + 快捷键兜底**：Swift 原生 `AXUIElement`（`src/gemini-ax.swift`）全程不抢前台焦点；兼容不同版本/语言的窗口标题分隔符（`-` / `–` / `—`）。
- **安全并行派单与同会话迭代**：可识别的后台任务处于「进行中」时允许新建独立对话并行派单（设 `GEMINI_BRIDGE_SERIAL_ONLY=1` 可恢复严格串行）；`gemini_revise` 严格绑定原 `taskId` / `conversationId`，支持接管手工对话并可显式提高 `maxRounds`（最高 50）。
- **四模式支持**：`task`（多目录同步挂载 + 预授权校验 + 文件回执 + 自动续租）、`chat`、`image`（无弹窗保存原图 PNG）、`notebook`（基于指定笔记本提问）。
- **按难度选模型与安全封顶**：默认 Pro 及以下封顶第 2 档 `deep`，仅显式设置 `GEMINI_BRIDGE_PLAN=ultra` 或 `GEMINI_BRIDGE_ALLOW_COMPLEX_MODEL=1` 放行第 3 档。

## MCP 工具一览

| 工具名 | 关键参数 | 说明 |
|---|---|---|
| `gemini_status` | 无 | 查看进程、AX 权限、`ready` 就绪态、模式、已挂文件夹、侧边栏对话/笔记本与锁状态 |
| `gemini_dispatch` | `task`, `mode?`, `model?`, `workspace?`, `workspaces?`, `notebook?`, `taskId?`, `budgetSec?`, `waitSec?`, `maxRounds?` | 派发新任务（`task` / `chat` / `image` / `notebook`） |
| `gemini_wait` | `taskId`, `round?`, `waitSec?`, `receiptMaxChars?` | 切片等待结果，自动续租并隔离多任务并发窗口 |
| `gemini_revise` | `feedback`, `taskId?`, `conversationId?`, `mode?`, `workspace?`, `workspaces?`, `queueSec?`, `maxRounds?`, `waitSec?` | 在原对话续发审查意见或接管已有对话（`notebook` 模式请继续使用 `gemini_dispatch`） |

## 常用环境变量

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `GEMINI_BRIDGE_MAX_WAIT_SEC` | `150` | 单次 `waitSec` 切片上限（`5..600`），短超时宿主如 Pi 可设为 `30` |
| `GEMINI_BRIDGE_SERIAL_ONLY` | 空 | 设为 `1` 时禁用后台任务并行新开对话，恢复全串行保护 |
| `GEMINI_BRIDGE_PLAN` | 空 | 设为 `ultra` 允许选择模型菜单第 3 档 |
| `GEMINI_BRIDGE_IMAGES_DIR` | `~/Downloads/agy-gemini-images` | `image` 模式 PNG 保存目录 |
| `GEMINI_BRIDGE_RECEIPTS_DIR` | `<repo>/receipts` | `task` 模式回执目录（已加入 `.gitignore`） |
| `GEMINI_BRIDGE_STATE_DIR` | `<repo>/state` | 任务状态、锁与日志 `bridge.log` 目录（已加入 `.gitignore`） |
| `GEMINI_BRIDGE_AX_BIN` | `<repo>/.build/gemini-ax` | 自定义 Swift AX helper 路径 |

## 常见问题排查

1. **`--status` 返回 `ok: true`，但发消息报错 `ax_not_trusted`**：`status.ok` 仅代表 helper 正常返回 JSON，不代表已授权。请运行 `./bin/gemini-app-mcp --doctor`，按提示为检测到的宿主应用授权（macOS 27.3+ 优先检查 `System & App Protection Override`），重启宿主后重跑 `--doctor`。
2. **`no_window`（Gemini 已运行但无主窗口）**：执行 `open -a Gemini` 或在 Gemini.app 按 `⌘N` 打开主窗口（不需保持在前台，但不要关闭全部窗口），然后重跑 `--doctor`。
3. **窗口已打开但提示 `login_or_composer_not_observable`**：切到 Gemini.app 确认已完成 Google 账号登录且关闭了首次引导/弹窗，确保主输入框可见后重跑 `--doctor`。
4. **`folder_not_authorized`**：在 Gemini.app 任务模式下手动点击「文件夹 → 添加新文件夹…」授权目标项目目录一次（切勿授权整个主目录或全盘访问），再重试。
5. **UI 版本或语言兼容性警告（`ui_compat_warning` / `ui_anchors_missing`）**：Gemini.app 升级可能调整 AX 标签；先运行最小 `chat` 测试验证，若失败可查看 `<stateDir>/bridge.log` 并在 `src/gemini-ax.swift` 更新对应选择器。

## 开发自测

```bash
./bin/build.sh
node --test test/server.test.mjs test/onboarding.test.mjs
```

## 上游出处与许可

- 本项目基于 [cliffcat/agy-gemini-bridge](https://github.com/cliffcat/agy-gemini-bridge)（MIT License）派生与增强。
- 完整版权声明与开源协议见 [LICENSE](LICENSE)。
