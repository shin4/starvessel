# StarVessel v2

**别让 Agent 一直躲在黑盒里。**  
把它拆开给你看的桌面 Harness，看懂怎么跑，边用边调。

> 当前进度：**macOS 14+ (`arm64`) 已完成 M0–M4 本地验证、极简瑞士编辑风双态明窗迭代与 Developer ID 签名打包就绪**（5-Crate Rust 核心 `9,860 LOC`、零击穿 KV Cache 尾插、`sv run`、Tauri v2 薄壳、签名 `21 MB` `.app` / `9.8 MB` `.dmg`）；**Windows 11 (`x64`)** 已通过 `x86_64-pc-windows-msvc` 交叉编译并备齐 CI 与双轨 NSIS 打包底座，原生运行、中文输入法与离线 WebView2 待 GitHub Actions `windows-latest` 及真机复核。想看细节可以直接翻 [总蓝图](docs/blueprint.md)，或者用浏览器打开 [交互式架构图](docs/architecture.html)。

---

## 我们想做什么

现在 Agent Harness 已经挺多了，但大多都在卷三件事：

- **卷“最强”**：拼跑分、拼全自动。顺的时候确实省心，但一跑偏、猛烧 Token 或改坏代码，里面全是个黑盒，根本不知道哪一步歪了。
- **卷“最全”**：想覆盖所有人和所有场景，塞进几百个插件和层层配置，最后又重又脆，出了问题连谁动了什么都查不清。
- **卷“极简”**：Pi 的极简很酷，但我们不想为了“少”而少——如果盲目照搬极简，很多能帮你**看懂过程、顺手纠偏、兜住底线**的东西也会跟着被砍掉。

**StarVessel v2 不走这三条路。**

我们不做最强的 Harness，不做最全、覆盖面最大的 Harness，也不盲目跟着 Pi 搞极简。我们就想认真做好两件事：

1. **让你看懂 Agent 在 Harness 里的流向**  
   这一轮到底往上下文里塞了什么？缓存复用上没有？模型为什么决定调这个工具？哪条规则拦了一下，或者自动跑了检查？改了哪些文件、能不能退回去？不再靠猜，想看的时候直接能看明白。
2. **让你和 Harness、和 AI 一起成长**  
   刚上手不用先啃一堆配置，安静顺手就能干活；用熟了，自然能摸清上下文、缓存和循环的脾气；再往后，把平时随口纠正 AI 的话存成几行明文规则，把工作台一点点改造成自己顺手的样子。AI 在变强，你驾驭 AI 的能力也在跟着长。

---

## 用起来大概是什么样

在 StarVessel 里，Agent 每一轮怎么跑，都拆成了 4 步给你看：

```text
① 准备上下文 → 模型这一轮到底看见了什么？（4 块占比 · 缓存复用率 · 本轮新增）
      ↓
② 模型思考   → 它为什么决定下一步这么做？
      ↓
③ 规则与工具 → 动文件或跑命令前谁在把关？干了什么、返回了什么？
      ↓
④ 下一步     → 改了哪些文件？卡住没有？交卷前还要补什么检查？
```

平时界面安安静静，不被满屏日志刷屏；需要时随时展开：

- **双态明窗透视（`⌘.` 侧栏 / `⌘⇧.` 全景）**：随时查看 4 拍闭环回流动效、45° 斜纹纯图形缓存色带与单视图四胶囊（`执行 | 文件 | 记住 | JSONL`），一眼看清上下文装了啥、缓存省了多少。
- **「让 AI 记住」零击穿缓存**：系统前缀永久冻结，会话中途新增的记住条目按投影索引锚定在消息尾部，前置 KV Cache 0 击穿，同时提供原理说明 Popover。
- **跑着跑着随时按 `Enter` 插话**：发现方向不对直接纠偏，按 `⌘Enter` 排队安排下一步，不用傻等它跑完重来。
- **所有会话都是明文 `.jsonl`**：存在本地 `~/.starvessel/`，拿任意编辑器就能打开看懂；哪一步想换个思路，原地**分叉（Fork）**试新方案，不弄乱主线。
- **按你的习惯加点小规则**：把一句纠偏一键存成可读的 `.toml` 文件（挂在发给模型前、调工具前/后、卡住时、收尾前这 5 个固定位置），既可以给模型提个醒（💬），也可以自动跑 `cargo check` 这类静态检查（⚙️），删文件就彻底卸载。
- **自带 Key，也能叫上本机其他 Agent**：内置主流模型直连（DeepSeek / GLM / Kimi / Qwen / Claude / OpenAI / 本地模型与网关），也支持通过 ACP / Codex 协议把本机已有的外部 Agent 请进来一起干活。

---

## 先把边界说在前面

不画“绝对安全”或“万能撤回”的饼，几个关键边界直接说透：

- **100% 本地优先**：没有云端托管，不绑账号。API Key 存系统钥匙串并绑定域名，明文不进前端，也不会透给子进程；仓库自带的 `.starvessel/` 规则默认受限，没法偷偷提权。
- **v2.0 没有系统级沙箱**：内置文件工具（读/写/改/搜）会做真实路径和软链接检查，严格限在当前项目目录里；但终端命令（`exec`）就是以你当前用户权限跑的，配了进程树彻底清理、高危命令提醒和默认「每次问我」确认——老老实实告诉你，不装作有沙箱。
- **撤回也说实话**：StarVessel 自己改的文件会自动留底、支持一键撤回；如果是 `exec` 命令或外部 Agent 改的文件，回合结束后老实把改动清单列给你看（方便 `git diff`），不假装能一键全能还原。

---

## 平台、架构与进度

- **平台与范围**：v2.0 先面向开发者与技术用户，支持 **macOS 14+ (`arm64`)** 和 **Windows 11 (`x64`)**（Win `arm64` 实验性）；v2.1 再通过 MCP 扩展到更通用的办公场景。
- **技术栈**：5 个职责清晰的 Rust Crate（实测 `9,860 LOC`，纯同步零 I/O 核心 `sv-core` 锁定 `2,195 / 2,200 LOC`）+ Tauri v2 薄壳（`872 LOC`）+ React 19 / Vite 前端。

**路线图**
- [x] 定位对齐、外部架构评审加固、v2.0 施工蓝图定稿
- [x] **M0（macOS `arm64` 本地全绿 · Windows 待 `windows-latest` CI 与真机复核）**：5 项基础与安全门禁（Tauri v2 + `CoreClient` + Developer ID 签名/Keychain、`sv-llm` 四协议 + 实测活流 SSE、`codex-client`/`acp-client` + 进程树清理、JSONL v1 + `PathFacts` + 诚实 `.undo/`、双通道 IPC + Host 绑定 + `m0_5` 19/19 安全自动化测试）
- [x] **M1**：纯同步 Sans-I/O 心脏完整化（`sv-core` 5 阶段 `loop_fsm`、4 桶 `context` 与零击穿 KV Cache 尾插冻结、冻结 5 槽规则与静态 `argv` `kind = "run"`）
- [x] **M2**：纯路线 A 运行时与调度中枢（`sv-runtime` 6 工具统一调度、规则执行器与协同驱动，`sv-daemon` 全量 `EffectExecutor` 与前台 `sv run` CLI）
- [x] **M3**：「明窗书桌」极简瑞士编辑风桌面端与全栈联调（晨纸 `#F7F6F3` / 碳黑 `#0B0C0E` 双主题、低文字密度三栏主界面、348px 侧栏 + 64/36 全窗口明窗全景与 5 槽规则看板、WAI-ARIA 键盘漫游、Vitest 36/36 + Playwright Chromium/WebKit 18/18、真实 `apps/desktop-tauri` ↔ `sv daemon --stdio` E2E 与 5-Crate 活流 `sv run` 冒烟）
- [ ] **M4（macOS 签名打包已就绪 · 待 Windows CI/真机与公证）**：macOS `arm64` Developer ID 签名 `.app` (`21 MB`) / `.dmg` (`9.8 MB`)（`scripts/package-macos.sh`）与 Windows 双轨打包底座（`scripts/package-windows.ps1` 标准包 + 离线 WebView2 一体包）已落地；待 `windows-latest` CI、macOS 公证及 Win11 断网虚拟机复核后正式发布 v2.0

---

## 相关文档

- 📘 [docs/blueprint.md](docs/blueprint.md) — v2.0 工程与产品总蓝图
- 🗺️ [docs/architecture.html](docs/architecture.html) — 交互式架构图（浏览器直接打开）
- 🧭 [docs/decisions/2026-12-18-architecture-review.md](docs/decisions/2026-12-18-architecture-review.md) — 外部架构评审与技术取舍记录
- 🔍 [docs/research/magpie-protocol-analysis.md](docs/research/magpie-protocol-analysis.md) — 多协议网关（`yetone/magpie`）调研笔记
- 📜 [AGENTS.md](AGENTS.md) — 仓库架构约束与协作规范
