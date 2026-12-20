# StarVessel

**最容易理解的 Agent Harness。**  
把黑盒拆成一扇明窗：每一轮上下文装了什么、缓存省了多少、工具与规则如何运转，摊开给你看明白。

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml)

- **100% 本地优先 · BYOK**：会话、规则、备份全以人类可读的明文存在本机 `~/.starvessel/`，不绑账号、无云端托管。
- **双端原生桌面**：macOS 14+ (`arm64`) 与 Windows 11 (`x64`)；5-Crate Rust 核心 + Tauri v2 薄壳 + React 19 极简「明窗书桌」界面。
- **一下午能读完的心脏**：纯同步 Sans-I/O 内核 `sv-core` 锁定在 **2,200 行以内**，零异步/网络/系统依赖，行为 100% 确定性可测。

---

## 为什么做 StarVessel？

现在的 Agent Harness 很多，但大多走向了三个极端：

| 常见路线 | 顺的时候 | 一旦跑偏 |
| :--- | :--- | :--- |
| **卷“最强黑盒”** | 全自动很省心 | 猛烧 Token、改歪代码时，不知道哪一步歪了 |
| **卷“大而全平台”** | 插件、配置应有尽有 | 层层抽象又重又脆，查不清到底谁动了什么 |
| **卷“极致极简”** | 代码很少很酷 | 能帮你看懂过程、顺手纠偏、兜住底线的抓手也被砍掉了 |

**StarVessel 不走这三条路。我们的定位只有一个：成为最容易理解的 Agent Harness。**

我们用两条标准检验每一个设计：

1. **让你看懂 Agent 在 Harness 里的真实流向**  
   模型这一轮到底看见了哪些字节？KV Cache 命中了吗？为什么调这个工具？哪条规则拦了一下或自动跑了检查？改了哪些文件、哪些能撤回？不用猜，打开明窗一眼看清。
2. **陪你和 Harness、和 AI 一起成长**  
   第一天安静顺手干活，零配置负担；一周后自然看懂上下文、缓存与循环的脾气；一个月后把平时随口纠正 AI 的话一键存成几行 `.toml` 明文规则，把工作台调成自己顺手的样子。

---

## 30 秒看懂 StarVessel 怎么跑

在 StarVessel 里，Agent 的每一次运转都拆成 **4 拍闭环**，不再是一坨滚屏日志：

```text
  01 上下文  ──────────────────────────────▶  02 思考
  24.6k · 78% 缓存复用                        模型推理与决策
       ▲                                            │
       │  ↺ 工具与规则结果回流上下文                ▼
       └────────────────────────────────────  03 工具与规则
                                              edit auth.rs · cargo check ✓
  04 答复落盘  ◀────────────────────────────┘
  +2.0k · 写入 .jsonl · 诚实改动卡
```

### 看得见的上下文与「0 击穿」KV Cache

大模型本身无状态，每一轮都需要把上下文重新装填发给它。StarVessel 把模型眼前看见的一切拆成 **4 块清晰账本**，并用图形色带直观画出**缓存复用 vs 本轮新算**：

```text
[ 01 系统 (冻结) | ██████████ 复用缓存 78% (斜纹) ██████████ | ██ 新算 22% ██ | 📌 尾插 ]
```

- **01 系统**：首轮即永久冻结为只读前缀，绝不在会话中途改写。
- **02 规则与「让 AI 记住」**：会话中途随时补一条临时约定，系统不会重写顶部提示词，而是按单调投影索引**锚定在消息尾部**——既保证模型照做，又让前面的 KV Cache **0 击穿**（省钱、提速）。
- **03 文件与工具**：读过的文件与工具返回一目了然，点击路径即可在系统文件管理器中定位。
- **04 对话**：完整因果树存为明文 `.jsonl`，任意轮次可 `O(1)` 原地**分叉（Fork）**试新思路，不弄乱主线。

---

## 「明窗书桌」：平时安静，想看就透

界面采用极简瑞士编辑风（**晨纸 `#F7F6F3`** / **碳黑 `#0B0C0E`** 双原生主题 + 国际信号朱红焦点），没有聊天气泡、没有霓虹渐变、没有强迫阅读的满屏日志：

- **双态明窗透视（`⌘.` 侧栏 ↔ `⌘⇧.` 全景）**
  - 默认 348px 紧凑侧栏安静待命；点击 `⤢` 或按 `⌘⇧.` 平滑展开至 **64/36 全窗口明窗全景**。
  - 静态优先，点击 **演示** 才播放 4 拍闭环动效；右侧四胶囊（`执行` · `文件` · `记住` · `JSONL`）一次只聚焦一件事，并与左侧循环节点自动联动。
- **运行中随时纠偏**
  - 按 `Enter` 在当前步骤结束后立刻**插话（Steer）**换方向；按 `⌘Enter` **排队（FollowUp）**安排下一步；按 `Esc Esc` 优雅急停。
  - 中文输入法（IME）组字期间，任何权限确认卡自动降级为输入框上方 40px 轻条，绝不抢焦点、不吞字。
- **5 槽明文规则（可插拔、零残留）**
  - 把随口一句纠偏一键存为 `~/.starvessel/rules/*.toml`，挂在 5 个固定生命周期槽位：`before_prompt`、`before_tool`、`after_tool`、`on_stuck`、`before_stop`。
  - 严格区分 **💬 规则提醒** 与 **⚙️ 确定性静态执行**（如改完 Rust 自动跑 `cargo check`，严限静态 `argv` 数组、零 Shell 拼接），删文件即彻底卸载。
- **自带 Key 直连 + 本机外部 Agent 协同**
  - 原生 4 协议直连 DeepSeek / Claude / OpenAI / Gemini / GLM / Kimi / Qwen / Ollama 及本地网关（如 Magpie）；`ThoughtBlock` 跨厂商切换自动隔离防 400。
  - 支持通过 **ACP / Codex** 协议把本机已有的外部 Agent 请进折叠子轨一起干活。

---

## 清晰克制的 5-Crate 架构

把复杂性锁在清晰边界里，没有任何黑盒中间件或内嵌脚本虚拟机：

```text
apps/ui (React 19 · Vite) ── CoreClient (CI 禁引入 @tauri-apps/*) ──▶ apps/desktop-tauri (Tauri v2 薄壳)
                                                                                 │
                                                                 私有父子 --stdio 特权管道
                                                                                 ▼
  sv-types (契约真源 · ts-rs) ◀── sv-core (纯同步 Sans-I/O 心脏) ◀── sv-daemon (单二进制 sv)
                                                                       ├──▶ sv-llm (4 协议 SSE)
                                                                       └──▶ sv-runtime (6 工具 / .undo / Peers)
```

| 模块 | 职责边界 | 实测规模 | 硬不变量 |
| :--- | :--- | ---: | :--- |
| [crates/sv-types](crates/sv-types) | 全链路唯一类型契约，导出 [bindings.ts](apps/ui/src/core/bindings.ts) | 831 LOC | 零漂移校验、零 `tauri-specta` |
| [crates/sv-core](crates/sv-core) | 5 阶段 `loop_fsm`、4 桶零击穿 `context`、`tree`、`rules` | 2,195 / 2,200 LOC | **100% 纯同步**，CI 严禁 `tokio`/`reqwest`/OS 依赖，60 单测 0.00s |
| [crates/sv-llm](crates/sv-llm) | 4 套薄 HTTP/SSE 驱动 + `ThoughtBlock` + `providers.toml` | 1,512 LOC | 零厂商重型 SDK，7 组离线 Golden SSE 回归 |
| [crates/sv-runtime](crates/sv-runtime) | 6 内置工具、`PathFacts`、`.undo/`、JSONL v1、中文搜索、`codex`/`acp` | 3,056 LOC | 进程组 / Windows Job Object 零孤儿清场 |
| [crates/sv-daemon](crates/sv-daemon) | 单二进制 `sv`、`EffectExecutor`、双通道 IPC、系统钥匙串 | 2,266 LOC | 零 `interprocess` 依赖，端口化确定性异步测试 |
| [apps/desktop-tauri](apps/desktop-tauri) | 薄壳窗口、特权 `--stdio`、`sv-asset://` 限域、严格 CSP | 872 LOC | 壳层可互换，UI 零框架渗透 |
| [apps/ui](apps/ui) | 「明窗书桌」双主题极简前端与双态全景明窗 | 13,102 LOC | 零 `keychain.get()`、零原始 HTML、Vitest 36/36 + Playwright 18/18 |

> 浏览器直接打开 [docs/architecture.html](docs/architecture.html) 可交互式追踪数据流与每一层边界。

---

## 先把安全边界说透

我们不画“绝对安全”或“万能撤回”的饼，所有边界均在代码与界面里如实呈现：

- **双通道权限隔离**：确认审批、修改信任模式、保存规则、读写钥匙串、委派外部 Agent 等特权命令，**仅**允许父桌面壳通过私有 `--stdio` 匿名管道调用；外部 UDS（`0600`）与 Windows Named Pipe（受保护 SDDL DACL，受限 Token 直拒）仅限只读 / 插话 / 取消。
- **零明文密钥泄露**：API Key 仅存系统钥匙串（macOS Keychain / Windows 凭据管理器）并强制绑定 `base_url` 主机名（换 Host 必重确认）；前端永远拿不到明文，子进程环境自动清洗已加载密钥与 `STARVESSEL_*`。
- **v2.0 无系统级 OS 沙箱（诚实路线 A）**：内置文件工具（`read`/`write`/`edit`/`grep`/`find`）经 `PathFacts`（规范路径 + 软链接复核）严格锁在授权目录内；`exec` 以你当前用户权限运行，配进程树彻底清场、跨平台高危命令提醒与默认「每次问我」确认。
- **诚实撤回与项目规则封顶**：StarVessel 自己改的文件写前自动备份至 `.undo/` 支持一键撤回；`exec` 或外部 Agent 改的文件回合结束后如实列示外部改动清单（引导 `git diff`）。项目目录内的 `.starvessel/` 规则硬禁 `allow`、自动 `run` 与 `providers.toml` 覆写，首次加载或变更需哈希确认。

---

## 快速开始

### 环境要求

- Rust (`stable`)
- Node.js `>= 22` 与 `pnpm` (`11.21.0`)

### 本地验证与运行

```bash
# 1. 运行 5-Crate Rust 全部测试与安全门禁
cargo test --workspace

# 2. 安装前端依赖并跑单测 / 类型检查 / 构筑
pnpm install
pnpm run typecheck:ui
pnpm run test:ui
pnpm run build:ui

# 3. 校验全部架构硬不变量（sv-core 零异步依赖、bindings 零漂移、UI 零 Tauri 渗透）
bash scripts/check-invariants.sh

# 4. 前台 CLI 直接体验 Agent Loop
cargo run -p sv-daemon -- run "读一下 README.md 并总结核心设计"
```

### 打包桌面端

```bash
# macOS arm64（生成签名 .app 与 .dmg，可加 --keychain-smoke / --notarize）
bash scripts/package-macos.sh

# Windows x64（支持标准包与离线 WebView2 一体包）
pwsh -File scripts/package-windows.ps1
```

---

## 当前进度

- [x] **M0 – M3 全栈落地**：5-Crate Rust 核心、`sv run` CLI、Tauri v2 薄壳、极简「明窗书桌」三栏主界面与 64/36 全窗口明窗全景、零击穿 KV Cache 尾插锚定。
- [x] **双端 CI 7/7 全绿**：`macos-latest` 与 `windows-latest` 全量通过 Rust / Clippy / Tauri / UI 单测 / Playwright（Chromium + WebKit），含真实 Windows Named Pipe SDDL 拒止与 Job Object 进程树实测。
- [x] **macOS `arm64` 签名打包就绪**：Developer ID 签名 `StarVessel.app`（21 MB）与 `.dmg`（9.8 MB）实测及 Keychain ACL 冒烟通过。
- [ ] **v2.0 正式发布收尾**：Apple 公证（Notarization）、Windows 11 真机离线 WebView2 与中文 IME 实机复核。

---

## 延伸阅读

- [docs/blueprint.md](docs/blueprint.md) — v2.0 产品与工程完整蓝图
- [docs/architecture.html](docs/architecture.html) — 交互式分层架构图（浏览器直接打开）
- [docs/decisions/2026-12-18-architecture-review.md](docs/decisions/2026-12-18-architecture-review.md) — 外部架构评审与关键技术取舍
- [docs/research/magpie-protocol-analysis.md](docs/research/magpie-protocol-analysis.md) — 多协议网关实证调研
- [AGENTS.md](AGENTS.md) — 仓库架构红线与协作规范
