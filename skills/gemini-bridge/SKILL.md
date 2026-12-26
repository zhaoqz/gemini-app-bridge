---
name: gemini-bridge
description: >-
  通过 gemini-bridge（agy-gemini-bridge）MCP 把开发任务、问答、生图或笔记本提问无抢焦点地派发给 macOS Gemini 桌面端，形成「建 worktree → 派单 → 回执 → git diff 审查 → 同一对话修订（默认 5 轮，可显式提至 50）」闭环。用户说「派给 Gemini」「让 Gemini 写或改代码」「让 Gemini 生图」「查 Gemini 笔记本」「接管 Gemini 对话」时使用。
---

# Gemini 桌面端协作闭环

用 `gemini_status`、`gemini_dispatch`、`gemini_wait`、`gemini_revise` 四个 MCP 工具调度本机 macOS Gemini 桌面端。Gemini 只有一个窗口，且工具调用不抢占前台焦点，按下面流程推进可以避免踩乱对话或漏掉审查。

## 调度渠道边界

用户说「Gemini」或「Gemini App」默认指已授权的 macOS Gemini 桌面端，通过 `gemini_dispatch` 等 MCP 工具或 `./bin/gemini-app-mcp` 直接调用；不能替换为 Antigravity `agy`、`dispatch_antigravity`、Gemini CLI 或 API。用户明确指定 Antigravity 时才走该渠道。需要 Gemini 亲自执行时，明确要求不调用 `dispatch_agent`/`dispatch_antigravity` 等其他开发 Agent；如果不可用或受限，如实报告，不擅自切换。已有工作沿用原 `taskId`/`conversationId` 追问，不新建任务。

## 一、先选模式

| 用户意图 | `mode` | 必填参数 | 产出位置 |
|---|---|---|---|
| 写代码、改文件、补测试、重构 | `task`（默认） | `task`, `workspace`（或 `workspaces`） | 目标目录/worktree 改动 + `receipts/ask_gemini_<taskId>.r<n>.done.md` |
| 查资料、写方案、纯问答 | `chat` | `task` | `reply`（直接返回界面正文） |
| 生成图片 | `image` | `task` | `images`（PNG 保存至 `~/Downloads/agy-gemini-images/`） |
| 基于 Gemini Notebook 来源提问 | `notebook` | `task`, `notebook` | `reply`（先从 `gemini_status.gemini.notebooks` 查 ID/标题） |

## 二、标准开发闭环（`task` 模式）

1. **先查状态**：调用 `gemini_status`。确认 axTrusted、Gemini 已运行且有窗口。若 busy=true 且 backgroundSwitchSafe=true，可以派发独立后台任务或切回确切的其他对话。否则有限等待；不要中断或强行重发。
2. **隔离工作区**：`workspace` 传**项目根目录**（须已在 Gemini 里授权过；它要建同级 worktree 时需要父目录也已授权）。在任务书里要求 Gemini **自己建 git worktree** 并在其中干活 —— **不要替它指定 worktree 路径或名字**，它自己会选（可能在 `/tmp/<项目>-<taskId>`）。固定 prompt 已允许在已挂载仓库的 git worktree 内修改并禁止直接动原工作区（若沙箱拦住就报错停止，不要退回主工作区）。**任务涉及多个项目/目录时**，先列全涉及的目录并确认每一个都已在 Gemini 授权（缺哪个就把绝对路径报给用户，在任务模式「文件夹 → 添加新文件夹…」依次授权）；派单时用 `workspace` 传主项目、`workspaces` 传其余目录数组（CLI 可重复传 `--workspace`），代码会保留已在期望集合里的挂载、只移除多余项并逐个挂载校验，同时在任务书里写清各目录用途。
3. **派单**：调用 `gemini_dispatch`，要求包含：
   - 清晰的目标、范围边界（只改哪些目录/文件）与验收命令；**验收只要求轻量检查（如 `swiftc -parse`），不要要求 Gemini 跑完整构建** —— 它的沙箱常读不到 `/Applications/Xcode.app/Contents/Developer`，构建会回退到 CLT SDK 并因 `SwiftUIMacros` 等插件缺失而失败；完整构建、测试与最终审查留给主 Agent 收口时跑；
   - **要求 Gemini 交付前自审至少 3 轮**：任务书写明「做完后自己派多角色（≥2 个不同职责的只读审查）对抗审查全部 `git diff`，把 A/B/R/S 级问题修完，至少 3 轮后才交回执；回执列每轮发现与修复」。第一版往往还有 bug，不许做完就直接回执；大任务必须多轮；
   - 明确禁止 `git commit` / `git push`（留给主 Agent 审查后决定）；
   - 默认 `model="auto"` 按难度自动选第 1/2 档（`fast`/`deep`）；Pro 及以下默认封顶第 2 档，不要强行要求第 3 档（除非用户确认是 Ultra 且已设 `GEMINI_BRIDGE_PLAN=ultra`）；
   - 如 Gemini 侧挂了子 Agent 工具，注明「本地完成，不要再反向派回 Gemini」，防止递归死锁；
   - **走 MCP 工具时 `waitSec` 受宿主超时约束**：短超时宿主（如 Pi 约 50s）建议在 MCP 配置的 `env` 中设 `GEMINI_BRIDGE_MAX_WAIT_SEC=30`（服务端会自动钳制单次切片，避免报 `Request timed out`）；未设时默认上限 150s（适配 Antigravity 180s）。
   - **由主 Agent 预估并显式传 `budgetSec`**：服务端不按字数/关键词硬猜总耗时（不传仅按模式给中性兜底：`chat`/`image` `180s`、`notebook` `240s`、`task` `600s`），主 Agent 应按任务实际规模预估传入：

     | 任务类型 | 建议 `budgetSec` | 说明 |
     |---|---|---|
     | 纯问答（`chat`） | `90 ~ 180` | 短问答 90s，长分析 180s |
     | 生图（`image`） | `180` | 含生成与剪贴板落盘 |
     | 笔记本问答（`notebook`） | `240` | 多来源检索总结 |
     | 轻量单文件改动（`task`） | `180 ~ 300` | 改注释、文案、单行修复 |
     | 常规开发 / Bug 修复（`task`） | `600` | 单项目改动 + 轻量自检 |
     | 大任务 / 跨目录 / 多轮自审（`task`） | `900 ~ 1500` | 如要求 Gemini 自审 ≥ 3 轮、改多仓库或重构 |

     单次切片未完成返回 `status: "pending"` 与 `lease` 续租状态，**不要当失败重发**。
4. **续等与自动续租**：若返回 `status: "pending"`，看 `lease` 与 `suggestedAction`：
   - `continue_wait`：任务仍在运行（超总预算且仍活跃时服务端会自动续租并设 `lease.renewedThisCall=true`），按 `nextWaitSec` 继续调用 `gemini_wait`（或 CLI 循环 `./bin/agy-gemini-mcp --wait --task-id <taskId> --wait 40`，Bash 超时留 ≥50s；若 env 设了 `GEMINI_BRIDGE_MAX_WAIT_SEC=30` 会自动钳到 30）直到 `done` 或 `no_receipt`。
   - `inspect_window_or_abort`：已达续租上限或长时间无活跃信号，停下请用户检查 Gemini 窗口是否有弹窗/报错。
   - 若 MCP 派单本身意外超时，先看 `state/tasks/<taskId>.json` 是否已 `dispatched`、按 `taskId` 续等，**不要当失败重发**。若为 `no_receipt`，直接审查返回的 `lastReply` 与工作区 `git diff`。
5. **客观审查**：主 Agent **必须自己读 `git status` / `git diff` 并按需重跑验证命令**，不能只信回执里的自述结论；Gemini 沙箱跑不了完整构建，完整构建与测试由主 Agent 补跑。
6. **修订闭环（默认 5 轮，可显式延长）**：
   - 有问题：调用 `gemini_revise(taskId, feedback, waitSec=...)`，把具体文件、行号、原因和验收条件发回**同一对话**。
   - 通过：停止修订，向用户汇报改动摘要、验证命令与结果、未决风险，再按用户确认决定是否合并/清理 worktree。
   - 达 max_rounds_reached：停下审查；若用户同意继续，显式提高 maxRounds（最多 50）并沿用原 taskId，不要重新开对话。

## 三、接管手动打开的 Gemini 对话

当用户希望继续推进他在 Gemini 界面里手开的某个对话时：

1. 调用 `gemini_status`，从 `gemini.topConversations` 找到目标 `id`（`c_...`）。
2. 调用 `gemini_revise(conversationId="<id>", workspace="<绝对路径>", feedback="...", waitSec=...)`。
3. 成功后会自动建档并返回新 taskId，后续修订直接传该 taskId 即可。普通对话接管指定 mode='chat'，无需 workspace；已有任务必须先收取上一轮结果，再继续追问。

## 四、异常处理与硬边界

- **`folder_not_authorized`**：脚本绝不自动点击「添加新文件夹…」。直接把缺失目录的绝对路径报给用户（任务跨多个项目就逐个列出），请他在 Gemini 任务模式「文件夹 → 添加新文件夹…」依次授权完成后再重派。
- **运行期授权/确认弹窗**：绝不自动点击确认弹窗；如任务卡住超时，告知用户去 Gemini 窗口人工处理。
- **`ax_not_trusted`**：提示用户在「系统设置 → 隐私与安全性 → 辅助功能」给拉起该 MCP 的宿主应用（终端/IDE）授权。
- **`bridge_busy` / `gemini_busy`**：仅对不可安全切离的忙态或短锁占用有限重试（queueSec 默认 8、最多 30）。返回 retryable 时可按原参数重试；目标仍忙时先 wait，轮次不会增加。
- **`conversation_not_found` / `notebook_not_found`**：说明对话/笔记本已删除或沉底（`gemini_status` 返回前 30 条对话与前 40 个笔记本；`revise` 检索前 80 条对话），向用户核实。
- **`chat` / `image`**：通常一轮即可，如需追问可调用 `gemini_revise(taskId, feedback)`。**`notebook`** 暂不支持 `gemini_revise`，再次提问直接用 `gemini_dispatch(mode="notebook", notebook=...)`。

## 五、CLI 兜底

若当前宿主未加载 MCP 工具，或 MCP 调用被 ~50s 超时掐断（任务可能已派出），可直接调用启动器（在克隆目录下执行；启动器不在 PATH）。续等用短 `--wait` 循环，别一次给长超时：

```bash
./bin/agy-gemini-mcp --status
./bin/agy-gemini-mcp --dispatch --workspace /abs/path/to/project --task "..." --wait 120
./bin/agy-gemini-mcp --dispatch --workspace /abs/path/repo-a --workspace /abs/path/repo-b --task "..." --budget 900 --wait 40
./bin/agy-gemini-mcp --wait --task-id <taskId> --wait 40
./bin/agy-gemini-mcp --revise --task-id <taskId> --feedback "..." --wait 40
```
