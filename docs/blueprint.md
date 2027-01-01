# StarVessel v2 工程与产品总蓝图（v2.0 施工定稿版）

> **文档状态**：施工就绪定稿版（已吸收外部架构评审的全部 11 项高杠杆加固、`yetone/magpie` 协议实证经验，以及最终拍板的 **`3B`** 与 **`10A`** 决议）  
> **v2.0 首发定位**：面向 **开发者与技术型知识工作者** 的 100% 本地优先 BYOK 桌面 Agent Harness——**「星舟 · 舷窗（Porthole）」**。**不做最强黑盒、不做大而全平台、也不盲目跟随 Pi 的极简教条**，而是专注把 **Agent 在 Harness 中的流向摊开让人看懂**，陪伴用户**与 Harness、与 AI 一起成长**。目标平台为 **macOS 14+ (`arm64`)** 与 **Windows 11 (`x64`)**（Windows `arm64` 仍为实验性）。<br>
> **当前实现快照**　5 个 Rust crate 共 **9,406 LOC**，其中纯同步 `sv-core` 为 **2,020 / 2,200 LOC**。Tauri 壳层 **1,071 LOC**，React 19 / Vite UI **13,724 LOC**。均按 `src/` 内物理行统计，含目录内的测试与生成代码。[v2.1.0 正式版](https://github.com/shin4/starvessel/releases/tag/v2.1.0) 的 macOS `arm64` DMG 约 **9.0 MiB**，已使用 Developer ID 签名并通过 Apple 公证。

---

## 一、已拍板架构决议、定位边界与 v1.0 的彻底切割

### 1.1 全部锁定的核心架构决议

以下架构与产品决议已 100% 拍板定案，零悬念进入施工期：

| # | 决议领域 | 最终锁定方案 | 工程与体验落地形态 |
| :--- | :--- | :--- | :--- |
| **1** | **v2.0 目标用户与工具集（`10A`）** | **开发者与技术型知识工作者** | 代码、Markdown、CSV、日志与终端任务统一使用 6 个内置工具。办公能力包与 MCP 留在 v2.1。 |
| **2** | **单机工作台** | 桌面端发起模型请求并处理确认 | 外部客户端仅可观察、插话与取消。旧会话中的委派结果保留为历史记录，详见第四节。 |
| **3** | **本地执行与安全（`3B` 纯路线 A）** | **双端 0 行 OS 沙箱 + 诚实边界 + 最小特权加固** | v2.0 在 macOS 与 Windows 均不内置任何 OS 沙箱；以 `PathFacts` 严守内置文件工具目录边界，**诚实明示 `exec` 以当前用户权限运行**，配合进程树清理、Unix+Win 高危命令提醒、配置信任分级与父子 `--stdio` 特权 IPC 隔离守住安全底线。 |
| **4** | **桌面 UI 壳层** | **Tauri v2 + `CoreClient` (~150 LOC) + M0 双端门禁** | 落实 6 条 Day-1 护栏（含 WebView CSP 基线）；若 2 周 M0 暴露 `WKWebView`/`WebView2` 阻塞项，即刻切换 **~700 LOC 超薄 Electron 逃生舱**；过门禁后不在 M1–M3 双维护 Electron，改用 CI 静态禁止 `ui/` 引入 `@tauri-apps/*`。 |
| **5** | **扩展梯队与部署** | **100% 本地优先 BYOK + 反 DSH 三层扩展** | 零后端、零 PostgreSQL、零 C SQLite；Tier-1 声明式 TOML（含确定性静态 `kind = "run"`）/`SKILL.md` → Tier-2 MCP → v2.2 可选 WASM/WIT（**永久拒绝内嵌 JS/Lua/Rhai/Starlark 虚拟机**）。 |
| **6** | **彻底抛弃 v1.0 遗留包袱** | 从零重设计持久化与执行模型 | 彻底告别 v1 云端拆分、重型合规回执与 900 MB 运行时封装，以人类可读 **JSONL v1 会话树 + 诚实 `.undo/`** 取代。 |
| **7** | **产品北极星与可理解性** | **看懂流向、与 AI 共同成长（拒绝黑盒、大而全与盲目极简）** | 不拼最强黑盒、不拼最全覆盖、也不为追求 Pi 式极简而砍掉帮助用户理解与掌控的设计；拒绝审计官僚术语，让 Agent 在 Harness 里的每一步流向清晰可见，陪伴用户「Day 1 顺手用 → Week 1 看懂流向 → Month 1 亲手塑形」。 |

### 1.2 与 v1.0 的一次性彻底切割（背景快照）

基于本仓库 2026-12 一手实测快照，StarVessel v1 先后验证了两条走不通的重型路线：**路线一（云端 Node/PostgreSQL 17 + Electron）**导致 18 个数据库迁移、协议 `v2 → v15`、1,384 行 `runs.ts` 与 **921 MiB** 安装包；**路线二（Fork `stablyai/orca@1.4.214`）**留下 11,424 行补丁与 **1.24 GB / 29,025 个 TS 文件**的重壳。

| 彻底丢弃的 v1 沉重负担 | StarVessel v2 施工方案 | 带来的本质跃升 |
| :--- | :--- | :--- |
| 云端 Fastify + PostgreSQL 17 + 远程设备协议拆分 | **100% 本地优先单二进制 `sv` + 人类可读 JSONL v1 会话树** | 零服务端、零迁移、离线秒开、点开文件即看懂原理 |
| 重型 OS 容器与代理栈 + 写前对账阻塞锁 | **纯路线 A（`3B`）：三档信任 + 进程树清理 + 诚实 Undo + 权限分级** | 砍掉数千行脆弱平台胶水，不制造假安全感也不制造焦虑 |
| 900 MB 运行时封装 + `koffi` + 外部 `rg`/`fd` Worker | **原生 Rust 内置工具（`ignore`/`grep-searcher`）+ 复用本机工具链** | 常规安装包目标 **~15–25 MB**，零 C 编译依赖 |
| 面向合规审计者的冷硬仪表盘 | **「星舟」纸墨极简两栏 + 按需推开的「舷窗」与三阶段成长曲线** | 平时安静克制，`⌘.` 10 秒看懂循环与上下文流向，一句话改造轨道 |

### 1.3 显式 Non-Goal 与 4 条零成本演进接缝

> [!IMPORTANT]
> **显式 Non-Goal**：**v2.x 明确不做云端 Agent 执行、不做自动云端多端同步、不做 v1 PostgreSQL 会话数据迁移**。专注把单机本地优先工作台打磨到极致。

同时，我们在 v2.0 设计中顺手预留了 **4 条零额外成本的未来接缝**：① JSONL v1 采用 `"v": 1` 与随机 8-hex 节点 ID（天然抗跨机合并冲突）；② 会话内文件路径统一相对 `workspace_root` 存储；③ `sv-types` 独立于一切传输与 UI 框架；④ `EffectExecutor` 面向 `LlmPort` / `RuntimePort` trait 编排。

---

## 二、清晰克制的 Rust Core（5-Crate 工作区）、JSONL v1 与纯路线 A 运行时

### 2.1 5-Crate 工作区、双通道 IPC 与 Sans-I/O 架构

为让任何开发者**一个下午即可通读整个核心**，v2.0 保持 **5 个职责清晰的 Crate**，并严格划分**纯同步 Sans-I/O 心脏**与**受控异步平面**——同时移除了冗余第三方依赖 `interprocess`，直接复用 Tokio 原生 UDS / Windows Named Pipe 安全能力：

```mermaid
flowchart TD
  subgraph UILayer["桌面与外部入口 (零核心业务逻辑)"]
    UI["React 19 + Vite UI (13,724 LOC · CI 禁引入 @tauri-apps/*)"]
    SHELL["可互换极薄宿主 (1,071 LOC · Tauri v2 主选 / Electron 逃生舱)"]
    CLI["外部 CLI / 观察者 (sv inspect / steer / cancel)"]
  end

  subgraph Bridge["调用者隔离的双通道本地 IPC (零 127.0.0.1 TCP 监听)"]
    PRIV["特权通道: 父子私有匿名 --stdio 管道 (独占 Confirm/Trust/Rule/Keychain)"]
    EXT_IPC["普通通道: macOS UDS 0600 / Win Tokio Named Pipe+SDDL (仅只读/steer/cancel)"]
  end

  subgraph Daemon["5. sv-daemon (单二进制 sv · 2,203 LOC)"]
    EXEC["EffectExecutor (参数化 LlmPort 与 RuntimePort · 30ms 合并 · hello 握手)"]
    GLUE["IPC / CLI / keyring / daemon.lock (零 interprocess 依赖)"]

    subgraph PureSync["纯同步 Sans-I/O 心脏 (CI 禁 tokio/reqwest/libc/windows-sys · 单测 1.5 秒内)"]
      TYPES["1. sv-types (1,004 LOC · serde + ts-rs → bindings.ts)"]
      CORE["2. sv-core (2,020 LOC · loop_fsm / context / tree / rules · 消费 PathFacts)"]
    end

    subgraph AsyncPlane["受控异步 I/O 平面 (实现 LlmPort 与 RuntimePort)"]
      LLM["3. sv-llm (1,698 LOC · 4 协议 SSE + ThoughtBlock + providers.toml)"]
      RT["4. sv-runtime (2,481 LOC · 6 工具 / PathFacts / 路线 A / .undo / JSONL)"]
    end
  end

  subgraph Storage["~/.starvessel/ (全明文目录 · 写入永远需确认)"]
    FILES["sessions/*.jsonl + .blobs/ + .undo/ + rules/*.toml + skills/ + trusted-projects.toml"]
  end

  UI <-->|"CoreClient (~150 LOC · 无 keychain.get)"| SHELL
  SHELL <-->|"父子私有句柄"| PRIV
  CLI <--> EXT_IPC
  PRIV <--> GLUE
  EXT_IPC <--> GLUE
  GLUE <--> EXEC

  EXEC <-->|"同步 Input 与 PathFacts / 返回 Effect"| CORE
  CORE -.->|"共享契约"| TYPES
  EXEC <-->|"LlmPort (keyring 校验 Host 后注密钥)"| LLM
  EXEC <-->|"RuntimePort (工具/进程/存储)"| RT
  RT <--> FILES
```

| # | Crate | 运行模型 | 模块构成与精准职责（v2.0 施工版） | 核心依赖 | 实测 LOC | 目标单测 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **`sv-types`** | 纯同步 | 共享模型消息 `LlmMessage`、系统段 `SystemSegment` 和 6 个工具的参数、描述与访问类型。桌面契约包括 `SessionEntry`、`ThoughtBlock`、`LoopBeat`、`ContextSnapshot`、`StreamDelta`、`Command`、`TrustMode`、`Rule`、`PathFacts`、`ConfirmRequest`。以稳定 **`ts-rs`** 生成 `bindings.ts`（不绑定 `tauri-specta` RC）。 | `serde`, `ts-rs` | 1,004 | <0.5s |
| **2** | **`sv-core`** | **纯同步 Sans-I/O** | **锁定预算 + CI 依赖门禁**（`cargo tree -p sv-core` 严禁 `tokio`/`reqwest`/`libc`/`windows-sys`）：<br>• `loop_fsm`：5 阶段确定性 FSM、`Steer`、`Length` 截断熔断、卡死检测、压缩触发<br>• `context`：两层投影（会话树 → 4 桶 `ContextView` → 线协议消息）、KV-Cache 静态前缀 + `SystemDelta`<br>• `tree`：**唯一纯同步 JSONL 解析器**（消费 `&str`/`BufRead`）、`"v":1` 校验、孤儿重挂、未配对 `tool_call` 占位修复、O(1) 分叉<br>• `rules`：消费 `PathFacts` 执行三档 `TrustMode` + `#1` 信任分级 + 冻结 5 槽规则匹配 | `sv-types`, `serde_json`, `toml`, `thiserror` | **2,020** | **<1.5s** |
| **3** | **`sv-llm`** | 异步 (`reqwest`) | 4 个参数化 SSE 驱动（`openai_chat` + 28+ 开关、`openai_responses`、`anthropic_messages`、`google_genai`）+ `ThoughtBlock` 跨厂商防 400 过滤 + Claude 缓存策略 + 双超时看门狗 + `providers.toml` + Golden SSE 夹具。 | `sv-types`, `reqwest`, `eventsource-stream`, `tokio` | 1,698 | ~2s |
| **4** | **`sv-runtime`** | 异步 (`tokio`) | • 6 核内置工具 + `PathFacts` 预解析与打开前二次核验<br>• 纯路线 A 进程监管（macOS `setpgid`/`killpg`、Windows Job Object、Win Shell 探测、BYOK 密钥清洗、UTF-8 流与 >32 KiB 溢出）<br>• 诚实 Undo（`.undo/` 备份 + `{size, content_hash}` + >20 MB 提示 + `ignore` 外部改动前后扫描 + `similar` 单文件 Diff，**v2.0 零 `gix`**）<br>• JSONL 文件 I/O（锁/原子写重试/`.corrupt` 备份/`cache/index.json`/并行 `grep-searcher`） | `sv-types`, `tokio`, `ignore`, `grep-searcher`, `similar`, `tempfile`, `libc` / `windows-sys` | 2,481 | ~3–4s |
| **5** | **`sv-daemon`** | 异步 (`tokio`) | 单二进制 `sv`：拆分为 **`EffectExecutor` (参数化 `LlmPort` 与 `RuntimePort`，支持 `tokio::time::pause()` 确定性异步测试)** + **IPC/CLI/`keyring` 外壳**；使用原生 Tokio UDS / Named Pipe+SDDL（**移除 `interprocess`**）；`hello` 握手、在途流/审批重连补齐、30s 空闲退出。 | `sv-core`, `sv-llm`, `sv-runtime`, `keyring`, `clap`, `windows-sys` (Win) | 2,203 | ~3–4s |

> 立项基线为约 8,000–9,000 行 Rust。上表列出当前实际行数。时间和内存仍以目标值标注，需在 Apple M 系列与 Windows 11 x64 NVMe 上分别实测。

### 2.2 健壮的 JSONL v1 会话树与诚实 Undo / Fork（吸收 `#4` & `#5`）

```text
~/.starvessel/                          # 任意工具写入此目录或 .starvessel/ 永远触发确认卡
├── config.toml                         # active_provider、active_model 和按工作区保存的 TrustMode
├── trusted-projects.toml               # 已确认项目规则哈希 (canonical_workspace -> sha256)
├── providers.toml                      # 用户级国产/本地模型兼容参数覆盖（项目级严禁覆盖）
├── rules/ · skills/                    # 全局 Tier-1 规则与 SKILL.md
├── sessions/
│   ├── 7f3a9c12.jsonl         # 唯一事实源（v1 架构，相对路径，随机 8-hex ID）
│   ├── 7f3a9c12.jsonl.corrupt # 尾行断电裁剪前的原始残片留底（永不静默丢字节）
│   ├── 7f3a9c12.model.json    # 可选的会话目标，仅 provider / model，跟随默认或删除会话时清除
│   ├── 7f3a9c12.blobs/        # >32 KiB 长输出与图片溢出区
│   └── 7f3a9c12.undo/         # 按轮次保存的原文件轻备份 + manifest.json
├── cache/index.json                    # 100% 可丢弃的头尾增量索引缓存
└── run/                                # daemon.sock (macOS 0600) + daemon.lock
```

**JSONL v1 规范示例**（注意 `"v": 1`、随机 8-hex ID、相对路径、`buckets`/`usage` 内嵌于 `assistant` 而非污染因果 `parent` 链、以及带 `wire` 标记的 `ThoughtBlock`）：

```jsonl
{"v":1,"id":"e_7f3a9c12","parent":null,"ts":1766041200,"type":"session_meta","title":"重构 JWT 刷新逻辑","workspace":"/Users/me/api-srv","model":"deepseek-flash"}
{"id":"e_4b81d0a3","parent":"e_7f3a9c12","ts":1766041205,"type":"notes","items":["不引入新 crate","保持现有错误码兼容"]}
{"id":"e_91c20e44","parent":"e_4b81d0a3","ts":1766041210,"type":"user","text":"排查 src/auth.rs 并发刷新 token 时的竞态并重构"}
{"id":"e_a305f819","parent":"e_91c20e44","ts":1766041214,"type":"assistant","thought":{"summary":"先核对锁粒度与过期窗口","opaque":{"wire":"openai_chat:deepseek","kind":"reasoning_content","payload":"..."}},"text":"我先读一下 src/auth.rs。","tool_calls":[{"id":"tc_1","name":"read","args":{"path":"src/auth.rs"}}],"context":{"buckets":[420,48,0,95],"cached_tokens":420,"limit_tokens":128000,"system_preview":"检查工作区内的代码","rules_preview":["不引入新 crate","保持现有错误码兼容"]},"usage":{"in":563,"out":86,"cached_read":420}}
{"id":"e_c7192b01","parent":"e_a305f819","ts":1766041215,"type":"tool_result","call_id":"tc_1","tool_name":"read","ok":true,"skipped":false,"duration_ms":14,"summary":"读取 214 行","blob":"blobs/a91c.txt"}
{"id":"e_d04e662a","parent":"e_c7192b01","ts":1766041220,"type":"steer","text":"顺便把刷新锁改成单飞 (singleflight) 避免雪崩"}
{"id":"e_f82b119c","parent":"e_c7192b01","ts":1766041290,"type":"user","text":"换个思路：改用无锁原子版本号校验"}
```

**回放顺序与精简恢复**

- 每条 `user` 开启一轮。舷窗把每次落盘的 `assistant` 视作一次模型决定，沿 `parent` 关联本轮输入。同次提出的多个调用用 `call_id` 对应各自结果。`ConfirmRequest.callId` 指明正在确认的调用。临时流式片段和归档的外部协作者记录不参与计数。
- `assistant.tool_calls` 保留模型提议。新 `tool_result` 用 `skipped` 区分跳过和执行，仅在确认时改参后实际执行的调用附带 `executed_call`。旧记录缺少该标记时只能核对原提议。执行输出沿用 `summary`、`output` 与 `blob`，不重复存一份。
- 静态检查在 `hook_applied` 保存当时的 `argv`、退出码和耗时。提示随本次请求显示，工具后和收尾检查归到触发它的请求。若检查后不再调用模型，daemon 从当前分支父节点旁的 `meta` 恢复记录，检查本身不进入模型消息。界面查看记录不会重新执行命令。

- 插话先以链外 `meta` 保存原文和 `queued_kind`。内核消费时，daemon 按 `step()` 返回的追加范围顺序写入正式记录，用 `input_id` 关联原文。搜索按这个 ID 合并原文和正式记录，优先返回正式记录，未消费的输入仍可检索。规则反馈、截断和工具参数解析失败的重试提示也按原位写入 `feedback`，投影给模型时使用用户角色。
- 取消时为未消费输入追加取消标记。断电后仍无消费或取消记录的输入显示为中断。两种情况都只允许用户手动放回输入框，重启时不会执行。分叉不会让已消费输入重新出现。
- 常规模型请求前，链外 `meta.checkpoint` 记录冻结前缀、尾部增量锚点、精简摘要和切点的持久 ID。恢复时校验检查点属于当前分支，切点在锚点之前或与之重合，且不拆开工具调用和结果。加载时补齐的工具结果标记为 `synthetic: true`，仅存在于投影中。精简切点取同组最后一条落盘记录，恢复时跳过紧随其后的临时结果。重连和从当前位置分叉均跳过临时结果和链外记录。分叉后重新建立检查点。旧会话缺少有效检查点时只回放可用历史。

**8 项 JSONL v1 健壮性纪律 + 6 条文件护栏（单一解析归属：`sv-core::tree` 纯解析，`sv-runtime::storage` 纯文件 I/O）**：
1. **单写者排他锁**：`daemon.lock`（`File::try_lock_exclusive`）确保仅 `sv-daemon` 按会话串行追加写盘。
2. **断电自愈与零静默丢字节**：加载时若末行半截截断，先把原始残片备份到 `<id>.jsonl.corrupt` 再裁剪到最后一个 `\n`；若中间行有手改笔误，跳过并提示行号，**且将其指向缺失 `parent` 的子节点自动重挂（Orphan Re-parenting）到最近有效祖先并记 `reparented_from`**，绝不断树。
3. **未配对 `tool_call` 投影修复**：若断电发生在 `assistant(tool_calls)` 落盘之后、`tool_result` 落盘之前，`sv-core::tree` 投影恢复时自动补齐 `interrupted`/`uncertain` 占位结果，彻底避免恢复对话发往 DeepSeek/OpenAI/Anthropic 时因孤儿 `tool_call_id` 触发 HTTP 400。
4. **因果树纯净与相对路径**：`context`（4 桶统计与 `usage`）内嵌在 `assistant` 或非树 `meta` 行，绝不占据 `parent` 链；工具参数与备份清单均相对 `workspace_root` 记录，移动项目文件夹或换机仍可正常读取。
5. **Windows 安全原子写**：`config.toml`、`cache/index.json` 等文件采用同目录 `tempfile` + `sync_data()` + `persist()`，遇 Defender/OneDrive 共享冲突自动 **10 / 30 / 80ms 三阶退避重试**；`.jsonl` 以共享读打开，编辑器查阅不阻塞写入。
6. **32 KiB 溢出 + 中文精准检索 + 头尾增量缓存**：>32 KiB 输出落入 `.blobs/`；历史搜索用并行 `grep-searcher` 初筛后再解析确认命中在可见文本字段（`title`/`text`/`summary`/`output`），1–2 字中文（如「鉴权」「部署」）目标 <80ms 且零 JSON 键名误命中；侧栏校验 `(name, mtime_ns, size)` 仅增量扫首行与尾 8 KB（2,000 会话目标 <5ms）。
7. **诚实的 Undo 与 Fork 覆盖边界（`#4`）**：
   - `.undo/<turn_id>/` 记录 StarVessel `write`/`edit` 改动前原文件（≤20 MB）及 `manifest.json`（`{ path, existed_before, mtime_ns, size, content_hash }`）；>20 MB 文件写前明确提示「大文件不自动备份，修改后无法一键撤回」；撤回前比对 `mtime_ns + size + content_hash`，外部已改时温和确认。
   - `exec` 前后使用 `ignore` 扫描 `(rel_path, size, mtime_ns)`，在改动列表中单列外部文件。只有具备可用备份且写后指纹匹配的文件才可还原。外部改动列入 `skippedExternal`，可用 `git diff` 审阅。
   - 点击分叉（Fork）时明确温和提示：**「对话已分叉，磁盘文件保持原样」**。

**会话删除**仅允许在空闲时执行。`sv-runtime` 先核验同名附属路径，使 `cache/index.json` 失效，再清理 `<id>.blobs/`、`<id>.undo/` 和 `<id>.jsonl.corrupt`，最后删除 `<id>.jsonl`。清理失败时保留主记录供重试，已删除的附属文件不会恢复。工作区文件不受影响。

### 2.3 纯路线 A（`3B`）本地执行与 `#1` 配置/规则/Host 信任分级

严格恪守用户拍板的 **`3B`（纯路线 A）**：v2.0 在 **macOS 与 Windows 均 0 行 OS 沙箱代码**，依靠透明诚实的四重轻量防护守住日常开发安全边界：

1. **三档直觉信任模式 + 诚实边界说明 + 无目录会话语义（`#12`）**：
   - 信任模式按工作区目录持久化在 `~/.starvessel/config.toml`（允许单会话内临时覆写）。**纯对话模式**（`workspace: null`）不提供任何本地工具，系统提示明确告知模型这一限制。用户可在输入框上方选择「绑定目录并新建会话」，保留草稿，手动发送。
   - **`每次问我 (Ask)`（首启安全默认）**：只读检索自动放行；文件写、命令与越界操作均弹窗确认，首张确认卡提供一键升级「信任此目录并切至『本目录放行』」。
   - **`本目录放行 (Workspace)`（日常主力）**：**UI 与设置页如实表述**——*「内置文件工具（`read`/`write`/`edit`/`grep`/`find`）通过 `PathFacts` 严格限制在当前工作区内；本地命令（`exec`）未启用系统沙箱，以当前用户权限运行并配有进程树清理与高危命令提醒」*。
   - **`信任模式 (Trust)`**：全速顺畅执行，随时可按 `Enter` 纠偏、`Esc Esc` 急停。
   - **工具审批**：`sv-core` 生成确认请求，收到决议后按最新策略复核。仅当原请求和当前策略都允许，且用户明确选择时，才从 `Ask` 升级到 `Workspace`。daemon 用随机的一次性 ID 关联本轮请求。改参时与内核共用 `tool_target()` 提取路径或命令，重新解析文件路径后交回内核判断。无效目标保留原确认，已替换或取消的请求不能再次批准。
   - **符号链接防御（`#8` `PathFacts`）**：`sv-runtime` 在调用 `sv-core::rules` 前预解析 `PathFacts { canonical, inside_workspace, exists, is_symlink }`（根治 `workspace/evil_link -> ~/.ssh/id_rsa` 绕过），并在实际打开文件前做二次核验。
2. **`#1` 配置 / 规则 / Host 权限分级（防恶意仓库自我提权，~120 LOC）**：
   - **项目级 `.starvessel/` 能力封顶**：仓库内的 `.starvessel/` 仅允许声明 `hint`、`ask`、`skip`；**硬性禁止**项目级规则声明 `allow`、自动 `kind = "run"` 或覆盖 `providers.toml`。
   - **首次哈希确认**：加载时核对 `~/.starvessel/trusted-projects.toml`，缺少匹配哈希时忽略项目规则。桌面端尚未提供写入确认的入口（项目内 `kind = "run"` 仅在用户逐条显式确认命令哈希后方可执行）。
   - **配置目录写入永远询问**：在**任何**信任模式（含 `Trust`）下，内置工具写入 `~/.starvessel/` 或 `<workspace>/.starvessel/` 一律弹出确认卡；`config.toml` 在本地服务启动时读取，`providers.toml` 在解析模型请求凭据时读取。
   - **按提供方设置连接**：`list_model_options` 为所有预设和自定义提供方返回 `base_url`、主机、协议及 `allow_insecure_lan_http`。在「设置 → 模型与密钥」编辑 Base URL，仅私有 IPv4 或 IPv6 ULA 的 HTTP 地址可授权明文传输，换主机或端口时清除勾选。localhost 和回环地址可直接使用 HTTP，其余地址要求 HTTPS。「保存设置」通过私有 stdio 的 `set_provider_endpoint` 核对原配置并原子更新用户级 `providers.toml`。只有输入新密钥时，才另行调用钥匙串接口，绑定地址对应的主机及端口。
   - **Keychain 密钥绑定 `base_url` 主机名**：每个已存 API Key 绑定其授权目标 Host（如 `api.deepseek.com`）；一旦配置修改了 `base_url` 主机名（如改指本地代理或中转站），发往新 Host 前必须重新经用户确认。
   - **`Allow` 永不压过内置高危提醒**：用户自建 `Allow` 规则（如自动放行 `cargo test`）永远无法绕过内置高影响命令护栏。
3. **跨平台进程树清理、Windows Shell 与精准密钥清洗（`3B`）**：
   - **进程树回收**：macOS `libc::setpgid(0, 0)` + 停止/超时 `kill(-pgid, SIGTERM)` → 2s → `SIGKILL`；Windows `windows-sys` 匿名 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）+ `TerminateJobObject`。
   - **Unix + Windows 双端高危命令提醒清单**：Unix 覆盖 `rm -rf`、`sudo`、`git push --force`、修改 `~/.ssh`/`~/.starvessel/`；Windows 同步覆盖 **`Remove-Item -Recurse -Force`、`rd /s /q`、`del /s /q`、`reg delete`、`icacls`、`schtasks`**。
   - **Windows Shell 探测序**：按 **`pwsh` → `powershell.exe` → `cmd.exe`** 探测（可在 `config.toml` 指定覆盖）。
   - **克制的环境变量清洗**：默认继承开发者本机 `PATH`/`HOME` 工具链，**永远强制清洗 `STARVESSEL_*` 及 `sv-daemon` 当前加载的 BYOK API 密钥值**；额外通配清洗 `*_TOKEN`/`*_KEY`/`AWS_*` 作为**可选安全开关（默认关闭）**，避免日常 `git push`/`gh`/`npm`/`cargo`/`aws` 莫名 401。
   - **macOS 登录 shell `PATH`**：从 Finder / Dock 启动时系统只给最小 `PATH`。`sv daemon` 在后台运行一次用户的 `$SHELL -l -i`，只取其中的 `PATH`，供 `exec` 与规则 `run` 使用；5 秒内读不到则补上 Homebrew 与 `~/.local/bin`。从终端启动（存在 `TERM`）时沿用终端的 `PATH`。

### 2.4 双通道 IPC 隔离（`#2`）、生命周期（`#9`）、WebView 基线（`#7`）与桌面壳

1. **调用者隔离的双通道本地 IPC（零 `127.0.0.1` 端口，零 `interprocess` 依赖）**：
   - **特权通道（仅父桌面宿主 `--stdio` 私有匿名管道）**：桌面宿主启动 `sv daemon --stdio` 并独占这对匿名句柄；唯有此管道可调用 `resolveConfirm`、`setTrustMode`、`saveRule`、`keychain.set/delete`、`createSession(workspace)`。同用户下任何外部脚本或 `exec` 子进程在操作系统层面完全拿不到该管道句柄。
   - **普通外部通道（只读 / `steer` / `cancel`）**：macOS 采用原生 `tokio::net::UnixListener`（~20 LOC，`chmod 0600`）；Windows 采用原生 `tokio::net::windows::named_pipe::ServerOptions`（开启 `.first_pipe_instance(true)` 防抢注 + `.reject_remote_clients(true)` 防远端 SMB + ~45 LOC `windows-sys` 保护型 SDDL DACL `D:P(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BA)`）。可经 `sv inspect` 查询会话，经 `sv steer <session_id> <text>` 插话，经 `sv cancel <session_id>` 取消运行。
2. **诚实的凭据安全边界**：
   - `CoreClient` 彻底移除 `keychain.get()`，仅暴露 `keychain.status(provider)`（`{ configured, hint? }`）、`set` 与 `delete`，设置页在输入和提交期间处理明文，保存成功或关闭时清空输入。WebView 无法回读已保存的密钥。
   - 只有设置页可提交用户输入的新密钥。生产构建排除浏览器夹具、验证台、压测和验证文案，并检查产物。打包期可用 `--keychain-smoke` 让随包 `sv` 在临时目录用独立随机条目验证写入、脱敏状态与删除。桌面二进制无测试入口。
   - **如实披露双 OS 钥匙串差异**：macOS Keychain 按代码签名身份实施条目级 ACL（故 M0-1 必测签名身份与 Keychain 访问）；Windows 凭据管理器（`CredReadW`）按用户登录会话隔离，**避免将已保存密钥回传 WebView，但无法防同用户下恶意未沙箱 `exec` 进程主动调用 Win32 API 窃密**。
3. **握手、断线在途补齐与空闲退出（`#9`）**：
   - 首帧执行 `hello { proto_version, build_id }` 握手，应用升级遇版本不匹配时旧进程优雅排空退出、新宿主无缝拉起。
   - `sv-daemon` 为活跃轮次维护在途 `StreamDelta` 缓冲和待确认的 `ConfirmRequest`。重新订阅 `subscribe(afterEntryId)` 时依次补发 JSONL 增量、在途流缓冲和待确认卡。
   - 父宿主 `--stdio` 断开且无活跃 Run/外部客户端时，宽限 **30 秒**后自动优雅退出并释放 `daemon.lock`。
   - **断线后手动重连**：daemon 意外退出时，桌面壳推送 `sv:offline`，界面保留对话与草稿、停止发送并显示「重试连接」。点击后 `CoreClient.reconnect()` 启动新 daemon，界面重新打开会话并订阅。不自动重启，避免无法启动时反复循环；中断的 Run 按 JSONL 恢复规则显示为已中断。
   - **运行中退出先询问**：⌘Q、关窗口时若有活跃 Run（含等待确认），桌面壳弹出原生对话框「继续运行 / 停止并退出」；没有活跃 Run 时直接退出。每次退出都先取消全部 Run 并等待命令终止（最多 5 秒），再关闭 daemon，避免 macOS 上留下孤儿进程。从 Dock 退出、注销或关机时系统不给询问机会，仅执行清理。
4. **唯一前端边界 `CoreClient`（~150 LOC，`ts-rs` 导出 `bindings.ts`）**：

```ts
// apps/ui/src/core/client.ts — React UI 与桌面壳层的唯一隔离边界（CI 严禁 ui/ 出现 @tauri-apps/*）
export type ServerEvent =
  | { kind: 'loop_beat'; sessionId: string; beat: LoopBeat }
  | { kind: 'context_snapshot'; sessionId: string; snapshot: ContextSnapshot }
  | { kind: 'hook_applied'; sessionId: string; hook: HookApplied } // 区分 💬 规则提醒 vs ⚙️ 规则已执行
  | { kind: 'confirm_needed'; sessionId: string; req: ConfirmRequest }
  | { kind: 'delta'; sessionId: string; delta: StreamDelta };       // 宿主 ~30ms 节流合并

export interface CoreClient {
  readonly mode: 'tauri' | 'fixture';
  onDisconnect(handler: () => void): () => void;                   // 本地 daemon 意外退出
  reconnect(): Promise<void>;                                      // 启动新 daemon，后续请求等待其就绪
  listSessions(): Promise<SessionSummary[]>;
  createSession(workspace: string | null): Promise<SessionSummary>; // workspace=null 为纯对话模式
  openSession(sessionId: string): Promise<SessionEntry[]>;
  forkSession(sessionId: string, fromEntryId: string): Promise<SessionEntry>;
  undoTurn(sessionId: string, turnEntryId: string): Promise<UndoReport>;
  searchSessions(query: string): Promise<SearchHit[]>;
  deleteSession(sessionId: string): Promise<void>;

  listModelOptions(): Promise<ModelOptions>;
  setProviderEndpoint(expected: ModelProvider, baseUrl: string, allowLan: boolean): Promise<ModelProvider>;
  setSessionModel(sessionId: string, target: ModelTarget | null): Promise<ModelTarget>;
  sendMessage(sessionId: string, text: string, attachments?: string[], expected?: ModelTarget): Promise<void>;
  steer(sessionId: string, text: string): Promise<void>;
  setNotes(sessionId: string, notes: string[]): Promise<void>;
  cancelRun(sessionId: string): Promise<void>;
  resolveConfirm(id: string, decision: ConfirmDecision): Promise<void>;
  setTrustMode(sessionId: string, mode: TrustMode, scope: 'workspace' | 'session'): Promise<void>;
  subscribe(sessionId: string, afterEntryId: string | null, onEvent: (ev: ServerEvent) => void): Promise<() => void>;

  listRules(): Promise<Rule[]>;
  saveRule(rule: Rule): Promise<void>;

  host: {
    pickFolder(): Promise<string | null>;
    openExternal(httpOrHttpsUrl: string): Promise<void>;            // 严限 http:/https:
    revealPath(path: string, scoped?: boolean): Promise<void>;     // 图片路径需限定到工作区或当前会话附件目录
    keychain: {
      status(provider: string): Promise<{ configured: boolean; hint?: string }>;
      set(provider: string, apiKey: string, allowedHost: string): Promise<void>;
      delete(provider: string): Promise<void>;
    };
  };
}
```

5. **Tauri v2 6 条 Day-1 护栏 + M0 一次性壳层决策门禁**：
   1. **Windows 安装包双轨分发**：常规 Win11 安装包实测 **~7 MB**（复用系统预装 WebView2 + ~1.8 MB Bootstrapper）；**另行提供实测 ~290 MB 的中国区/政企全离线安装包**（内置 ~280 MB WebView2 Evergreen Standalone），在断网 Windows 虚拟机实测。
   2. **本地文件定位（`#7`）**　Markdown 图片只显示文字路径。点击时，宿主经 `revealPath(path, true)` 解析真实路径，拒绝上级目录、越界符号链接以及非普通文件，仅在当前工作区或本会话 `.blobs/` 内定位。WebView 不读取图片内容，不注册本地图片协议。
   3. **无边框窗口与中文 IME 零瑕疵**：主输入框严格用原生 `<textarea>`（禁用 `contenteditable`）；Windows 禁 `transparent: true`（标准 DWM 框防搜狗/微软拼音候选窗漂移）；组字期严禁 `window.set_focus()`；macOS `Enter` 叠加 `isComposing` + 50ms 防抖。
   4. **双引擎字体与 60–120fps 流式**：默认纯色纸墨不透明表面（Vibrancy/Mica 可选）、`400/600` 字重、禁裸 `monospace`、增量 Markdown 块渲染 + 虚拟滚动。
   5. **分层 E2E 与 Playwright WebKit 诚实界定**：CI 用 Playwright（Chromium + WebKit）测 Vite + Fixture `CoreClient`；**明确记录 Playwright WebKit 与 macOS 原生 `WKWebView` 在 Flexbox 高度、原生滚动条、`backdrop-filter` 与中文 IME 上存在真实差异，绝不替代 macOS 真机 Tauri 冒烟**。坚持 M0 门禁一次性选定壳层，**M1–M3 不双维护第二套 Electron CI**，而以零成本 CI 静态规则封死 `ui/` 零 `@tauri-apps/*` 耦合（保 薄壳可替换性）。
   6. **WebView 安全基线（`#7`）**：严格 CSP 默认阻止远程图片与外链网络请求（Markdown 远程图默认渲染为「在浏览器中打开」占位符，防静默像素外泄）；Markdown **禁用原始 HTML 渲染**防 XSS；`openExternal` 仅放行 `http:`/`https:`，本地文件一律走 `revealPath`。

---

## 三、30 秒看懂的清晰 Loop、`sv-llm` 协议治理与反 DSH 可插拔内核

### 3.1 四大原语、确定性状态机与五个规则时机

`sv-core::loop_fsm`（~1,000 LOC 纯同步 Rust）围绕 `TurnNode`、`LoopState`、`step(state, input) -> (state, Vec<Effect>, Vec<LoopEvent>)` 与 `ToolResult` 运转：

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Assembling: 发起对话或继续任务

    Assembling --> Compacting: 上下文接近上限
    Compacting --> Assembling: 精简摘要已追加
    Compacting --> Done: 用户取消或出错

    Assembling --> Reasoning: 4 桶上下文装配就绪
    Reasoning --> Checking: 提出工具调用 (附带 PathFacts 预检)
    Reasoning --> Assembling: 输出长度截断或工具参数无效 (整批工具转报错重来)
    Reasoning --> Compacting: 上下文溢出 (首次自动精简重试)
    Reasoning --> Settling: 纯文本回复完成
    Reasoning --> Done: 用户停止或模型报错

    Checking --> Paused: Ask 确认或配置写保护或规则暂停或提问
    Checking --> Acting: 放行或改参重验后放行
    Checking --> Settling: 全部工具被跳过

    Paused --> Checking: 用户确认或改参再验
    Paused --> Settling: 用户跳过并附说明
    Paused --> Done: 用户停止

    Acting --> Settling: 工具批次或确定性 run 完成

    Settling --> Paused: 连续卡住需要用户点拨
    Settling --> Assembling: 有工具结果或 Steer 或规则 run/提醒
    Settling --> Done: 任务完成或达轮次上限或卡死收口

    Done --> [*]
```

| 内核 5 阶段 (`sv-core`) | 内部 FSM 状态 | 舷窗中可核对的记录 | 规范挂点（5 槽） | 用户关心的问题 |
| :--- | :--- | :--- | :--- | :--- |
| **1. `Assemble`** | `Assembling`, `Compacting` | 请求条形、附带的提醒、精简前后的用量 | **`before_prompt`** | 模型这次看见了什么？ |
| **2. `Reason`** | `Reasoning` | 「模型」行：答复、思考摘要或要求使用的工具 | 无 | 模型直接作答，还是提出了工具调用？ |
| **3. `Check`** | `Checking`, `Paused` | 「你」行：待确认、改参或跳过。规则跳过时行首写「规则」 | **`before_tool`** | 这一步为什么需要我确认？ |
| **4. `Act`** | `Acting` | 「星舟」行：实际调用、参数、耗时与结果 | **`after_tool`** | 星舟执行了什么？ |
| **5. `Next`** | `Settling`, `Done` | 「规则」行：检查结果。随后是回线与下一次请求，或停止原因 | **`on_stuck`**, **`before_stop`** | 结果交给了模型吗？最后怎么样了？ |

*（外加只读旁路 **`Observer`** 事件流供状态胶囊、通知与用量统计。）* 核心循环完整保留 Pi 1.4.0 与 Codex 的 6 项高杠杆机制：白话 4 桶 `ContextView` 与**零击穿 KV Cache 机制**（`WirePrompt::system()` 永久冻结为只读前缀，会话中途新增或修改的「让 AI 记住」与规则增量按单调投影索引 `sent_base_msgs` 锚定在 `wire.messages` 尾部，绝不拆散 `Assistant(tool_calls)` 与 `ToolResult` 配对，跨越 `StickyPrefix::compact()` 自动保留，前置缓存 0 击穿）、在工具配对完成后按顺序消费 `Steer`、只读并发 + 写操作有序、`Length` 截断工具熔断、单次溢出自动精简、以及 O(1) 无损分叉。

**回合与工具结果**　每条 `user` 消息开始一轮。`turn_index` 按当前分支上的用户消息计数。模型多次请求和工具回流沿用同一轮，`max_turns` 只限制内部循环。`sv-core` 投影工具结果时标明执行状态，保留命令退出码、超时或取消说明和已有输出。溢出时区分输出截断与差异预览截断。`sv-daemon` 直接把共享消息交给驱动。

**桌面事件**　正式客户端和演示客户端共用会话状态更新逻辑。流式片段只是临时显示，最终按 `entry_added` 的顺序和 ID 合并。「让 AI 记住」同样等待该事件，避免多出一条本地记录。分支层级由 `parent` 和 `branch_label` 确定。

**长会话**　`TurnStream` 在折叠后超过 40 行时启用虚拟化。除视口附近的行外，保留键盘焦点和短选区，长选区只保留两端。在会话行内跨屏选择并复制时，按原顺序补齐中间行的纯文本，尊重当前折叠状态。WebView 自带的查找与页面全选仍受已挂载内容限制，会话检索使用完整数据。

向上滚动暂停跟随，回到底部后恢复。行高、顶部记忆栏或撤销报告变化时保持阅读位置。离屏返回时恢复展开状态和工具输出滚动位置。舷窗跳转先挂载并展开目标，再直接定位。流式 Markdown 遇到还没有正文的标题或列表标记时暂按普通文本显示。

每个 `assistant.context` 保留四桶估算值、窗口上限 `limit_tokens`、有效系统设定与规则预览 `system_preview`、`rules_preview`，精简后另存 `compacted_up_to_id`。回看时沿这次请求的父链还原对话与工具预览，在精简切点停止。上下文增量由相邻两次请求的同一桶相减。缓存比例取所选请求的 `usage.cached_read` 除以本地估算总量。请求进行中等待服务商回报，未报告与明确为零分开展示。旧记录只使用已有数据，不借用其他请求的缓存或上限。

### 3.2 `sv-llm`：4 协议驱动、`providers.toml` 与吸收自 `yetone/magpie` 的协议护盾

**会话级模型切换**。点击输入区发送按钮旁的模型名。模型选择器、设置和空白工作台共用 `listModelOptions()` 返回的服务商列表。左列显示内置与用户级配置合并后的服务商，右列为本地建议、默认值和会话使用记录，也可手输 ID。不会远程探测模型或账号权限。运行中、等待确认时禁止切换。设置页只管理密钥，不改变选择。

仅桌面私有 `--stdio` 开放 `list_model_options`（默认目标及服务商 ID、主机端口、协议）和 `set_session_model`（目标为空时跟随默认）。校验传输与绑定后，sv-runtime 原子保存会话选择。分叉共享选择，历史不改写。发送时桌面传入 `expected`，目标不一致则拒绝。工具循环与压缩沿用本轮模型和服务商，每次请求复核地址、协议和密钥绑定。损坏的选择文件阻止发送，可通过重新选择恢复。

默认 `active_provider = "deepseek"`、`active_model = "deepseek-flash"`。保存密钥不切换模型。`SessionSummary.provider` 和 `model` 显示当前生效的请求目标。JSONL v1 的模型请求在 `user` 行记录可选的 `provider` 与 `model`，旧记录保持原样。桌面端继续对话时，如上一轮服务商 ID 不同或缺失，先确认再发送相关历史。

结合本仓库钉死 `pi-ai@1.4.0`（2026-12 一手实测快照：42 厂商、28+ `OpenAICompletionsCompat` 开关）与开源多协议网关 `yetone/magpie` 源码分析的实证教训（零官方 SDK、4 协议手写 HTTP/SSE、跨厂商思考签名 400、Prompt Cache 字节脆弱性、慢思考 SSE 断流），`sv-llm`（~1,700 LOC）内置 **5 项关键护盾**：

1. **零官方 SDK + 4 套参数化 SSE 驱动**：`openai_chat`（28+ 开关 `CompatProfile` 覆盖 DeepSeek/GLM/Kimi/Qwen/MiniMax/小米/OpenRouter/Ollama/vLLM）、`openai_responses`、`anthropic_messages`、`google_genai`（离线 Golden SSE 夹具 <1s 回归）。
2. **`ThoughtBlock` 跨厂商防 HTTP 400 机制**：
   - 会话中以结构化 `ThoughtBlock { summary: Option<String>, opaque: Option<OpaqueThought { wire, kind, payload }> }` 存储思考链（如 DeepSeek `reasoning_content`、Anthropic `signature`、OpenAI Responses `encrypted_content`）。
   - **铁律**：仅当下一轮仍发往**同一 `wire` 家族**时原样回传 `opaque`；一旦用户中途切换模型/厂商，`sv-llm` 自动剥离异构加密块，从根源消灭跨厂商 HTTP 400 崩溃。
3. **Claude 精细缓存策略 + 模型级字段覆写 + 双超时看门狗**：
   - `providers.toml` 支持 Anthropic `cache_mode = "auto_hybrid" | "explicit" | "off"`、`cache_ttl = "5m" | "1h"`，以及通用 `extra_body` / `extra_headers` 模型级覆盖，适配中继站与新参数无需发版。
   - 严格区分 **TCP 建连/首字节超时** 与 **深度思考静默期 SSE 空闲看门狗**，防止 DeepSeek-R1 / Claude Extended Thinking / OpenAI o 系列慢推理被误杀。
4. **按处置方式归类错误，容忍常见格式偏差**：
   - `failure.rs` 把 HTTP 与流内错误归为四类：上下文超限、额度用完、限流或暂时不可用、其他。只匹配厂商原文，不保存、不展示。厂商差异仍放在 `providers.toml`，这里只处理各厂商共用的逻辑。
   - 上下文超限走首次自动精简。限流、5xx 和连接失败由 `sv-daemon` 重试，最多 3 次，遵守 `x-should-retry` 与 `Retry-After`，状态栏显示等待秒数，可随时停止。已显示文字、额度用完、首字节超时或要求等待超过 60 秒时不重试。
   - 工具参数中未转义的控制字符和多余反斜杠会自动修复，不补写缺失内容。仍无效时整批不执行，并请模型重新调用，最多 2 次。缺少 `index` 的并行调用按 ID 区分。
   - Anthropic `max_tokens` 默认 32,000（Claude 3 为 4,096），可用 `extra_body = { max_tokens = 64000 }` 覆盖。
5. **与专业本地网关（如 `yetone/magpie`）零代码无缝互补**：StarVessel v2 绝不自建消费级订阅池化或 PTY 模拟；若用户本机已运行 `magpie`（`127.0.0.1:3425`），只需在 `~/.starvessel/providers.toml` 增加 4 行配置（首次经 `#1` 确认新 Host 绑定）即可直连复用其订阅池与 Failover！

```toml
# ~/.starvessel/providers.toml（内置主流预设，支持用户 4-6 行自由扩展）
[providers.deepseek]
wire = "openai_chat"
base_url = "https://api.deepseek.com/v1"
thinking_format = "deepseek"
requires_reasoning_content_on_assistant_messages = true
connect_timeout_secs = 15
thinking_idle_timeout_secs = 180

[providers.anthropic]
wire = "anthropic_messages"
base_url = "https://api.anthropic.com"
cache_mode = "auto_hybrid"          # auto_hybrid | explicit | off
cache_ttl = "5m"                    # 5m | 1h

# 可选：4 行无缝对接本地 yetone/magpie 网关（首次按 #1 确认 Host 绑定）
# [providers.local-magpie]
# wire = "anthropic_messages"
# base_url = "http://127.0.0.1:3425"
# extra_headers = { "X-Client" = "starvessel-v2" }
```

### 3.3 反 DSH 可插拔架构、确定性 `kind = "run"` 与冻结 `5 Slot × Action` 契约

基于仓库 2026-12 一手实测快照与公开安全通告：`deepseek-ai/deepseek-harness`（DSH）采用 Cordis DI + 有序 `cordis.patch.yml` 全块覆写，官方文档明言 *"Every part of the product is a plugin, including the model adapter, the tool registry, the session log, and the agent loop itself, so every part is replaceable from configuration. There is no privileged core to patch."*；其仓库膨胀至 **321 包 / 55 能力族 / 349,069 LOC TS**，6 周 22 个预览版间 `SESSION_FORMAT_VERSION` 从 **`0 → 4`** 连续断裂，插件与本地 OS 用户同权限（*「安装前应先读源码」*），审批为回合内一次性无参数授权，需靠 `$DSH_HOME/profile-backups/` 抢救配置，Creator Mode 允许模型热注宿主代码，早期预览版亦因本地 HTTP `Host: localhost` 鉴权暴露过 **`CVE-2026-82533`（Critical，CVSS 9.4–9.6，影响 `< 0.1.2-alpha.1`）**。

> **架构定性**：我们将上述「无特权内核 + 共享宿主机进程堆 + 引导补丁树全块覆写」批判性地定性为**「破坏性伪插件架构」**——它同时摧毁了稳定性与普通用户的可理解性。

StarVessel v2 以 **5 条清晰原则**立稳反 DSH 边界：小而稳的不可变 Rust 内核、纯增量独立可读文件（零残留热卸载）、5 个 1:1 可见循环挂点、按层故障隔离、以及冻结版本化契约。用户全局规则遵循 **`Skip > Ask > EditArgs > Allow`**（且 `Allow` 永不压过内置高危提醒）；项目级 `.starvessel/` 封顶仅 `hint`/`ask`/`skip`；外部 Tier-2/Tier-3 插件仅可返回 `Pass | Ask | Skip`。

「规则」页签把五个时机画在循环上，现有规则列在各自的时机下。从时机旁的 + 可以新增两类全局规则，分别是发给模型前的提醒和交付收尾前的静态检查命令。插话也可以保存为前一种提醒。项目范围、匹配条件、其他时机与动作通过 TOML 设置。

#### 冻结 `5 Slot × Action` 合法契约矩阵（吸收 `#6`，严防演化为工作流引擎）

| 规范挂点 | 合法 Action 集合 | 安全与收敛硬红线 | UI 可视化徽标 |
| :--- | :--- | :--- | :--- |
| **`before_prompt`** | `add_context` | 追加至「我的常驻与规则」桶，绝不覆写内核基础系统提示 | `💬 规则提醒` |
| **`before_tool`** | `allow` *(仅全局)* / `ask` / `skip` / `edit_args` | 项目级禁用 `allow`；`allow` 永不覆盖内置高危提醒；`edit_args` 必重过 `ExecutionPolicy` 与 `PathFacts` | `💬 规则提醒` / 确认卡 |
| **`after_tool`** | `add_hint` / **`run`** | `run` 严限静态 `argv` 数组、30s 超时、清洗 BYOK 密钥；项目级 `run` 须逐条哈希确认 | `💬 规则提醒` vs **`⚙️ 规则已执行`** |
| **`on_stuck`** | `continue_with_hint` / `pause` | 单轮连续卡住上限 2 次介入，防止死循环 | `💬 规则提醒` |
| **`before_stop`** | `continue_with_hint` / **`run`** / `pause` | `run` 非零退出将截断 stderr 回喂模型，严格 `max_triggers_per_run = 2` | `💬 规则提醒` vs **`⚙️ 规则已执行 (exit 0 · 1.2s)`** |

```toml
# .starvessel/rules/cargo-check.toml — 真正的确定性 Hook（静态 argv，零 Shell 拼接！）
id = "rust-cargo-check"
name = "Rust 修改后自动运行 cargo check"
slot = "before_stop"
enabled = true

[when]
modified_glob = "**/*.rs"
max_triggers_per_run = 2

[action]
kind = "run"                        # 确定性本地检查（项目级首次须经用户哈希确认）
argv = ["cargo", "check", "--quiet"]
timeout_secs = 30
on_nonzero = "feed_stderr_to_model" # 失败时回喂报错让模型自修，通过则直接显示 ⚙️ 已执行
```

三层扩展梯队：**Tier 1（v2.0 首发）**声明式 `SKILL.md` + 5 槽 `rules/*.toml` + `providers.toml` → **Tier 2（v2.1 MCP）**受监管子进程 → **Tier 3（v2.2 可选 Feature `sv-plugin-wasm`）**`wasmtime` Component Model + 冻结 `.wit`（**永久零内置 JS/Lua/Rhai/Starlark 虚拟机**）。

---

## 四、旧会话与客户端兼容

会话格式保持 JSONL v1。打开历史会话不做批量迁移，也不重放任何命令。

- **历史回合**　早期记录可能用 `turn_index` 表示模型循环次数。舷窗、分支跳转和撤回沿 `parent` 找到所属 `user` 的 ID，无需改写历史。
- **历史协同记录**　`peer_track` 保留原始摘要、用量、日志和文件变更。界面只读展示，未结束的状态标为结果不确定，不显示处理或停止按钮。历史 `external_peer` 改动仍按外部改动报告。
- **历史输入**　已消费的 `follow_up` 只投影一次。未消费的 `queued_kind = "follow_up"` 和中断的插话仅能手动恢复到草稿，不会自动请求模型。
- **接口收缩**　对外仅保留 `sv inspect`、`sv steer` 和 `sv cancel`。桌面通过 `sv daemon --stdio` 私有管道发起会话。桌面壳拒绝转发 `list_peers`、`delegate_peer` 与 `follow_up`，已握手的服务端对这些旧命令返回 `INVALID_REQUEST`。五类实时事件见 2.4 节。
- **升级时的密钥**　正式应用不包含演示密钥写入路径。旧版本若曾用测试值覆盖凭据，需在「设置 → 模型与密钥」重新输入原密钥。升级不会自动覆盖、删除或尝试还原用户的系统凭据。

---

## 五、开发者优先体验、成长曲线与「舷窗」桌面视觉体系（`10A`）

### 5.1 面向开发者与技术用户的三阶段成长曲线

延续 **Things 3 / Craft / Linear / Raycast / Arc** 的明亮通透与极速响应，拒绝黑盒敷衍与冷硬合规终端，自然陪伴用户成长：

| 成长阶段 | 用户当下感受 | 界面自然浮现的触点（开箱全由 6 核工具真实驱动） | 用户自然掌握的 Agent 原理 |
| :--- | :--- | :--- | :--- |
| **Day 1 · 用起来** | *「好安静、好快、写代码查日志真顺手」* | 默认两栏、无气泡阅读流、一行一事的步骤行（`edit  src/auth.rs  +42 −18    Diff  撤回`）、单行中文进度、**运行中 `Enter` 插话**、三档信任开关 | Agent 可边跑边带方向，且每一步改动清晰可控 |
| **Week 1 · 看懂它** | *「为什么又请求了一次模型？」* | `⌘.` 沿右侧的线看工具结果怎样进入下一次请求，再点选前后两次请求，对照下方的上下文。 | 理解模型提议、实际执行、上下文增量和缓存复用之间的关系 |
| **Month 1 · 改造它** | 把常用纠偏留在自己的工作台 | 将插话保存为全局规则。通过可读 TOML 在 5 个时机添加提醒或有界的静态命令，例如 `cargo check`。 | 区分模型提示与确定性规则，了解执行边界。 |

### 5.2 晨纸星夜双主题与双端高工艺字体/IME 纪律

- **反「AI Slop」铁律与「刻度」瑞士编辑风**：零紫粉霓虹、零通用聊天气泡、零闪烁星星、零虚假转圈、零盒套盒视觉噪音。**没有卡片、没有投影、没有渐变**：区域只靠 1px 发丝线与留白分隔，统一 `2px` 圆角；坚持**左侧 `48px` 等宽回合轻轨**、**一行一事的步骤行**（`类别 | 内容 | 状态与操作`，思考 / 规则 / 工具 / 改动同一种行）、**2px 顶缘状态丝**，以及 **晨纸（Paper Light：`#F7F6F3` 画布 / `#EEEDE8` 选中行与表单面 / `#111110` 墨黑）与碳黑星夜（Carbon Dark：`#0B0C0E` 画布 / `#15171B` 面 / `#F4F3EF` 银白墨）**双原生一等公民。**信号朱红 `#EA4B1E` / `#FF5B2E` 只表示一件事：在等你**（运行中用墨色，不用朱红）；旧会话的外部记录用虚线区分。状态记号统一为 `■ 已完成 / ○ 进行中 / ● 等你 / □ 未开始`；Diff 为单色（新增行落在面色上，删除行淡化加删除线）。
- **极简两栏与两态舷窗**。默认布局为 `224px 会话栏 | 对话（正文 ≤ 800px）`。顶栏胶囊显示最近请求的用量，待确认时亮朱红点。`⌘.` 或点击胶囊打开唯一的 **380px 舷窗抽屉**，默认有「透视」和「规则」，分叉后出现「分支」。设置在 `⌘,` 整页打开，沿用同一副骨架：左侧仍是 `224px` 栏，顶部先让出 macOS 红绿灯，再放整行的「返回」按钮和分区；右侧一次只显示一个分区，「模型与密钥」左列选提供方、右列编辑，选中后表单始终可见。
- **往返：一次模型请求画一段**。透视页先显示用户问题，再按先后画出这一轮的每次请求。条形是这次请求的全部输入，斜纹为服务商报告的缓存复用，实心为估算的新算部分，细线标出比上一次多出的起点，整轮共用一把刻度。条形下面一行一事，行首写明是模型、你、星舟还是规则。右侧的回线从产生结果的行出发，接到下一段条形的末尾，只画记录能证明已带入的结果。连续三次及以上成功的常规读取或搜索合为一行，保留逐次查看的入口。确认仍在输入区处理。
- **长回合**。一轮超过 6 次请求时，已完成的常规请求各收成一行，待确认、失败、跳过和插话所在的请求保持展开。用量接近自动精简的位置时，刻度换成整个窗口并标出 85%。精简单独成行，写明前后用量。
- **所选请求的上下文**。抽屉下半部固定显示一次请求的用量和四类明细，默认对应最新请求，点选其他请求后随之切换，已展开的分类保留。请求进行中的用量标为估算，服务商未报告缓存时只画外框并写明。换用模型时，在那一轮开头标出。
- **双向定位**。点对话左侧的轮次数字查看整轮，点步骤旁的箭头或工具名直接展开对应调用。命令、参数、耗时和结果留在行内，改参时并列原提议与实际调用。点「在对话中定位」回到原文。「规则」页签标出每条规则最近一次记录，点开回到那一轮。「分支」页签每条分支画一条线，标明从哪一轮分出。键盘导航与 `prefers-reduced-motion` 继续适用。
- **跨平台中英混排与 IME 铁律**：正文字体栈 `'Geist', 'Inter', -apple-system, 'PingFang SC', 'MiSans', 'HarmonyOS Sans SC', 'Segoe UI', 'Microsoft YaHei UI', sans-serif`；等宽栈 `'Geist Mono', 'JetBrains Mono', 'SF Mono', 'Cascadia Mono', Consolas, Menlo, 'PingFang SC', 'Microsoft YaHei UI'`（**末尾严禁裸 `monospace`**；Geist / Geist Mono 的拉丁子集随包分发（OFL 1.1，约 52 KB），字体绝不从网络加载；中文走系统字体）；全局只用 `400`/`600` 字重；数字强制 `tabular-nums`；组字期（`isComposing` / `keyCode === 229`）确认条自动降级为输入框上方 40px 轻条，绝不抢焦吞字。

### 5.3 核心界面蓝图（`10A` 开发者真实任务 · 100% 由 6 核工具驱动）

**视图 A · 推开舷窗（`⌘.`）**。第二轮里，模型要求运行测试，星舟执行命令，结果沿右侧的线进入请求 2。

```text
会话栏  │ 对话                                      │ 透视     规则                         ×
        │                                           │
        │ 02  补齐并发单测并验证错误码兼容。        │ ‹ 02 ›           模型请求 2 次  回到当前轮
        │                                           │ 补齐并发单测并验证错误码兼容。
        │     ▸ 思考                                │ 0     5k     10k     15k     20k     25k
        │     ▸ exec · 并发用例通过 (850ms) ↗       │ 请求 1  16.6k
        │                                           │ ////////////////██|███████   +4.5k
        │     并发测试通过。16 个请求只触发         │ 模型   要求运行命令
        │     一次刷新，已有错误码保持不变。        │ 星舟   运行 cargo test --lib      850ms  ■
        │                                           │        auth::concurrent                  │
        │                                           │        test result: ok. 1 passed         │
        │                                           │        已带入请求 2   ↖ 在对话中定位     │
        │                                           │ 请求 2  20.9k                            │
        │                                           │ ////////////////////////██|██████ ◂──────┘
        │                                           │ 模型   并发测试通过。16 个请求…
        │                                           │ ────────────────────────────────────────
        │                                           │ 请求 2 的上下文              20.9k / 128k
        │                                           │ 复用 15.4k   新算约 5.5k     窗口已用 16%
        │     继续对话…                             │ 系统 · 规则与记住 · 文件与工具 · 对话
```

**视图 B · 5 槽循环规则轨道（v2.0 首发循环图、开关与纠偏一键「存为规则」，v2.1 升级为 `⌘⇧R` 可视化 5 槽看板）**：

v2.0 的「规则」页签：

```text
┌▸┬─ 发给模型前      编码规范与简洁中文注释          全局 · 附带提醒            开   +
│ ■  模型            提议下一步
│ ├─ 调工具前        git push 与改配置前先问我       全局 · 先问我              开
│ ■  星舟            在本机执行
│ ├─ 调工具后        Rust 保存后检查格式             项目 · cargo fmt --check   开
│ ├─ 反复卡住时      连续两次失败先退一步核对日志    全局 · 提醒继续            开
└─┤  还有工具结果，就带着它回到开头
  ├─ 交付收尾前      Rust 修改后自动运行 cargo check 第 1 轮运行过，退出码 0 ↗  开   +
  ■  交付            检查未通过时，带着输出回到模型
```

v2.1 的看板：

```text
  ① 发给模型前        ② 调工具前          ③ 调工具后          ④ 反复卡住时        ⑤ 交付收尾前
  before_prompt       before_tool         after_tool          on_stuck            before_stop
 ─────────────────   ─────────────────   ─────────────────   ─────────────────   ─────────────────
 ┌───────────────┐   ┌───────────────┐   ┌───────────────┐   ┌───────────────┐   ┌───────────────┐
 │ 💬 编码规范   │   │ 💬 push 前问我│   │ ⚙️ 跑 fmt 检查│   │ 💬 连错换思路 │   │ ⚙️ cargo check│
 │ [全局 · 提醒] │   │ [全局 · 确认] │   │ [目录 · 执行] │   │ [全局 · 提醒] │   │ [目录 · 执行] │
 └───────────────┘   └───────────────┘   └───────────────┘   └───────────────┘   └───────────────┘
 [+ 加一条想法]      [+ 加一条想法]      [+ 加一条想法]      [+ 加一条想法]      [+ 加一条想法]
```

**常用快捷键**　`⌘.` 打开或收起舷窗，`⌘⇧F` 分叉，`⌘⇧R` 打开规则，`⌘,` 打开设置。Windows 上用 `Ctrl` 替代 `⌘`。`Enter` 发送或在运行中插话，`Shift+Enter` 换行，500 毫秒内连续两次按 `Esc` 停止。`⌘Enter`、`Ctrl+Enter` 和 `Alt+Enter` 保留草稿。

### 5.4 端到端交互时序：特权 `--stdio`、`PathFacts`、插话纠偏与诚实 Undo

```mermaid
sequenceDiagram
  autonumber
  participant User as 用户 (桌面 UI)
  participant Host as 极薄桌面宿主 (Tauri v2 / Electron)
  participant Daemon as sv-daemon (EffectExecutor)
  participant Core as sv-core (纯同步 Sans-I/O)
  participant RT as sv-runtime (PathFacts / 工具 / .undo)

  User->>Host: 运行中按 Enter 插话 (Steer)
  Host->>Daemon: 经父子私有 --stdio 通道发送 steer (hello 已握手)
  Daemon->>RT: 将插话原文作为链外 meta 追加到 sessions/*.jsonl
  Daemon->>Core: 当前动作结束后驱动 step() 消费插话并重装 4 桶上下文
  Core-->>Daemon: 返回有序追加范围、StreamModel Effect 与 ContextSnapshot
  Daemon->>RT: 按消费顺序落盘正式记录及上下文检查点
  Daemon->>Daemon: 校验 Host 绑定后经 sv-llm 读取 keyring 流式推理 (ThoughtBlock)
  Daemon->>RT: 对模型提议目标路径预解析 PathFacts (canonical/symlink)
  Daemon->>Core: 喂回模型响应与 PathFacts 执行 before_tool 与 TrustMode 检查
  Core-->>Daemon: 命中确认或高危提醒并返回 ConfirmNeeded Effect
  Daemon-->>Host: 推送 ConfirmNeeded (同步缓存供断线重连补齐)
  Host-->>User: 在决策区原地展示待确认条 (组字期降级为 40px 轻条)
  User->>Host: 点「改一下再执行」修改参数并回车
  Host->>Daemon: 经特权 --stdio 通道发送 resolveConfirm (外部 UDS 拒收!)
  Daemon->>RT: 对修正路径重算 PathFacts
  Daemon->>Core: 传入新 PathFacts 二次核验 ExecutionPolicy 并产出执行 Effect
  Daemon->>RT: 打开前二次校验路径并备份原文件至 .undo/ (或对 exec 做前后 ignore 扫描) 后执行
  RT-->>Daemon: UTF-8 流式输出与变更摘要 (超 32 KiB 溢出至 .blobs/)
  Daemon-->>Host: 30ms 节流合并推送 StreamDelta (目标 60-120fps)
  Daemon->>RT: 落盘 ToolResult 至 JSONL 并原子重试更新 index.json
  Daemon-->>Host: 推送 LoopBeat 与诚实改动分类 (可一键撤回 vs 外部改动)
  Host-->>User: 呈现清爽改动卡 (支持单文件 Diff 与一键撤回)
```

---

## 六、严格分期边界（v2.0 → v2.1 → v2.2）与永久砍掉清单

> 下表保留原始规划。v2.1.0 实际交付了按服务商配置连接、纯对话提示和舷窗定位改进，详见[发布说明](https://github.com/shin4/starvessel/releases/tag/v2.1.0)。

| 版本里程碑 | 严格锁定的交付边界（零模糊） | 目标体量与节奏 |
| :--- | :--- | :--- |
| **v2.0 · 开发者星舟工作台** | macOS 14+ `arm64` 与 Windows 11 `x64`（Windows `arm64` 实验性）。5 个 Rust crate、4 种模型协议、6 个工具、JSONL v1、插话与取消、确认与撤回。桌面端提供中英双语、单会话选模型、两态舷窗、5 个规则时机和对话分叉。 | 5 个 crate 的 `src/` 合计 9,406 LOC。 |
| **v2.1 · 办公生态、MCP 与多文件审阅** | • **扩展至通用办公用户**：经 MCP + 能力包补齐 `web_fetch`、DOCX/XLSX/PDF 文本提取与按需 Python 运行时引导<br>• **Tier-2 完整 MCP Client**（`stdio` + Streamable HTTP，Elicitation & Tasks）+ Win `arm64` 正式认证<br>• **创造者跃升**：完整 **5 槽可视化规则轨道看板**（`⌘⇧R` + 一句话生成明文 TOML）、可编辑计划卡、双思路 A/B 对照、**`gix` 独立 `GIT_DIR` 影子索引 + 多文件 Diff 划词纠偏** | 增量 **~5k–7k LOC** |
| **v2.2 · 可选高阶生态延展** | • **Tier-3 WASM 插件**（`wasmtime` + WASI 0.3 / `.wit`，Feature `sv-plugin-wasm`，*按需启用*）<br>• 受控自定义 Artifact 渲染器（安全 HTML/图表/表格预览）、可选 A2A v1 远程协同、若用户需要再以可选插件提供轻量系统沙箱 | 模块化按需挂载 |

> [!WARNING]
> **永久砍掉清单（守住清晰、克制与愉悦感）**：
> 1. 彻底告别 v1 重型合规与云端栈（无云端执行/自动云同步/v1 PG 迁移，无 MXC/Koffi/WindowStation/DNS 代理/SHA-256 印章/`NeedsReview` 写锁，无 SQLite/PostgreSQL/DuckDB 主库）；
> 2. v2.0 双端 0 行 OS 沙箱（严守 `3B` 纯路线 A），不预置 900 MB 运行时，移除 `interprocess` 依赖，不在 M1–M3 双维护 Electron CI；
> 3. 永不 Fork Orca Electron，不做 PTY 终端抓屏适配器，不做多 Bot 群组管理后台；
> 4. 永不在内核内嵌 `rquickjs`、`rhai`、`mlua`、`starlark-rust` 等重叠脚本虚拟机。

---

## 七、M0 五项双端门禁（含安全与签名）与 12–14 周施工路线图

### 7.1 强制 M0 前置双端验证门禁（第 1–2 周 · macOS 14+ `arm64` & Windows 11 `x64` 真机全绿）

正式编写 M1 业务功能前，必须在双端真机跑通以下 **5 项硬核门禁**（新增 **`M0-5` 纯路线 A 安全红线自动化验证**与 **`M0-1` macOS 签名/Keychain 实测**）：

| Spike | 验证目标 | 双端硬通过标准（Pass Gate） | 未通过时的预设方案 |
| :--- | :--- | :--- | :--- |
| **M0-1** | **Tauri v2 + `CoreClient` + 中文 IME + macOS 签名/Keychain** | 无边框窗口、晨纸/星夜、原生 `<textarea>` 在 **macOS 拼音 + Win 微软拼音 + 搜狗输入法** 零漂移/零吞字/40px 降级确认条正常；本地图片仅允许限域定位，远程图片不自动加载，正式包不含技术验证入口；200 tok/s 流式目标 ≥60fps；断网 Win 虚拟机通过离线 WebView2 检验；**macOS Developer ID 签名/公证与 Keychain 静默读写实测通过**（真机验证，不以 Playwright WebKit 替代）。 | 若 `WKWebView`/`WebView2` 存在无法绕过的 IME/渲染硬伤，**立刻触发 ~700 LOC 超薄 Electron 逃生舱**，0 行 Core 与 UI 返工。 |
| **M0-2** | **`sv-llm` 国产/国际模型 Golden SSE 与 `ThoughtBlock`** | `openai_chat` + `providers.toml`、`openai_responses`、`anthropic_messages` 实测/回放通过 **DeepSeek（`reasoning_content`）、GLM（`zai_tool_stream`）、Kimi、Qwen、Anthropic（`auto_hybrid` 缓存）**、`Length` 截断保护、**跨厂商切换剥离 `opaque` 思考块不报 400**、慢思考看门狗，固化为 <1s `cargo test` 回归集。 | 在 `providers.toml` 补齐开关并扩充 Golden SSE 夹具。 |
| **M0-3** | **本地命令与进程树清理** | 流式输出、确认与改参、静态规则命令、BYOK 密钥清洗、Windows Shell 探测顺序。取消后 macOS `setpgid`/`killpg` 和 Windows Job Object (`KILL_ON_JOB_CLOSE`) 应清理整个子进程树。 | 调整退出等待时间与 Windows 句柄继承。 |
| **M0-4** | **JSONL v1 + `PathFacts` + 中文检索 + 诚实 `.undo/`** | 验证 `"v":1`、随机 8-hex ID、孤儿重挂、**未配对 `tool_call` 占位修复**、尾行 `.corrupt` 留底、2,000 会话 `cache/index.json`（目标 <5ms）、并行 `grep-searcher` 1–2 字中文（目标 <80ms 零 JSON 键误命中）、Win 10/30/80ms 原子写重试、**symlink 越界被 `PathFacts` 拦截**，以及 `.undo/` 还原 + 前后 `ignore` 外部改动扫描双端全通。 | 调优退避间隔或头尾扫描缓冲；绝不轻易回退 SQLite。 |
| **M0-5** | **纯路线 A（`3B`）安全底线自动化门禁（4 项必过测试）** | ① `exec` 子进程尝试连接外部 UDS/Named Pipe 发送 `resolveConfirm`/`setTrustMode`/`saveRule` 被**硬拒止**；② Agent 尝试写入 `.starvessel/` 或 `~/.starvessel/` **必触发确认**，项目级 `Allow`/`run`/`providers.toml` 覆写被**无视/拦截**；③ 修改 `base_url` 主机名后未重新确认前**阻断发送 Keychain API Key**；④ Windows 同机另一本地用户连接保护型 SDDL Named Pipe 被 OS 内核直接拒止（`ERROR_ACCESS_DENIED`）。 | 未全绿绝不合入 M1；逐项加固直至 4 项自动化测试永久入 CI。 |

### 7.2 现实工程落地节奏（12–14 周）与 10 周保底裁切序

| 阶段 | 周次 | 核心里程碑交付 | 阶段出口验收 |
| :--- | :--- | :--- | :--- |
| **M0 · 双端技术与安全门禁** | 第 1–2 周 | 初始化 5-Crate 工作区、`ts-rs` 管线与 `sv-core` CI 依赖门禁；双端真机跑绿 **`M0-1` 至 `M0-5`**；一次性拍板 Tauri v2 或 Electron。 | 5 项门禁在 macOS 14+ & Win11 x64 全绿，签名/CI 流水线跑通。 |
| **M1 · 纯同步心脏与模型层** | 第 3–5 周 | 完成 `sv-types`、`sv-core`（5 阶段 FSM、4 桶上下文、JSONL v1 唯一解析器、`PathFacts` 策略、`#1` 信任分级、冻结 5 槽含静态 `kind = "run"`）与 `sv-llm`（含 `ThoughtBlock` 与双超时）。 | `sv-core` 100% 确定性单测 <1.5s 全绿；桌面私有 `--stdio` 链路跑通主流国产/国际 BYOK 与跨模型切换。 |
| **M2 · 纯路线 A 运行时与 IPC** | 第 6–8 周 | 完成 `sv-runtime`（6 核工具、纯路线 A 监管、诚实 `.undo/` + 前后扫描）与 `sv-daemon`（端口化 `EffectExecutor` 异步确定性测试、双通道 IPC、`hello`/重连补齐/30s 退出）。 | `tokio::time::pause()` 并发测试全绿；集成测试跑通「改码 → 规则 `cargo check` → 撤回 → 中断运行与进程清理」。 |
| **M3 · 舷窗 UI 与成长曲线** | 第 9–11 周 | 落地 `CoreClient`（CI 禁 `@tauri-apps/*`）与高工艺前端：晨纸/星夜、单行折叠过程 + 清爽改动卡、三档信任与诚实文案、IME 安全确认卡（含改参）、`Enter` 插话、「让 AI 记住」、`⌘.` 两态舷窗、一键「存为规则」、WebView CSP。 | 团队开发者内部狗粮（Dogfooding）全面开跑；新人 30 秒上手、10 秒看懂本轮操作与结果，按需核对上下文。 |
| **M4 · 双端打磨、打包与 v2.0 发布** | 第 12–14 周 | Playwright (Chromium+WebKit) UI 回归 + macOS/Win11 真机字体/DPI/IME 精修、120fps 压测、macOS 公证与 Windows 双轨打包（实测 ~7 MB 常规包 + ~290 MB 离线包）、全量安全复测。 | **StarVessel v2.0 正式发布（macOS 14+ `arm64` & Win11 `x64`）**，随即转入 v2.1（MCP + 办公能力包 + 5 槽可视化看板 + `gix` 多文件 Diff）。 |

> [!TIP]
> 版本裁切仍需守住 `M0-5`、纯同步内核与中文 IME。发布前分别验证双端安装包、平台凭据、最高权限操作和旧会话的只读兼容性。

---

### 附：配套架构图与协作规范

- 同步交互式架构探索图：[architecture.html](./architecture.html)
- 仓库架构红线与协作规范：[AGENTS.md](../AGENTS.md)
