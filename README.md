<div align="center">

**简体中文** &nbsp;·&nbsp; [English](README.en.md) &nbsp;·&nbsp; [日本語](README.ja.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" width="96" alt="StarVessel">
</picture>

# StarVessel

### AI 和 Harness 是这么干活的。

**最容易理解的 Agent Harness。**<br>
每一轮上下文装了什么、缓存省了多少、工具与规则如何接力，推开舷窗一眼看清。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/local-first-dark.svg">
  <img src="docs/assets/local-first-light.svg" width="760" alt="StarVessel 100% 运行在你的本机，没有任何遥测上报、不绑定云端账号、不做云同步。模型请求发往你配置的服务商。获准运行的命令与外部 Agent 也可能自行联网。">
</picture>

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml) ![Rust Core](https://img.shields.io/badge/sv--core-2.2k%20LOC%20Sans--I%2FO-111111) ![Local First](https://img.shields.io/badge/100%25-Local%20BYOK-111111)<br>
![macOS](https://img.shields.io/badge/macOS%2014%2B%20arm64-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows%2011%20x64-0078D4?logo=windows&logoColor=white)

**[跟着一轮走一遍](#跟着一轮走一遍)** &nbsp;·&nbsp; **[整张工作台](#整张工作台)** &nbsp;·&nbsp; **[快速开始](#快速开始)** &nbsp;·&nbsp; **[整体结构](#整体结构)** &nbsp;·&nbsp; **[安全与隐私](#安全与隐私)** &nbsp;·&nbsp; **[总蓝图](docs/blueprint.md)** &nbsp;·&nbsp; **[交互式架构图](docs/architecture.html)**

<br>

<img src="docs/assets/hero-concept.png" width="832" alt="StarVessel 核心概念：中心折纸星梭代表 AI 模型思考，外环由 01 装填上下文、02 规则与确认、03 工具回流构成的 Harness 透明工作台——AI 负责思考，Harness 负责把每一步摊在明面上">

</div>

<br>

## 跟着一轮走一遍

**怎样才能真正理解并掌控自己的 Agent？先看清它的一轮是怎么跑的。**

你说一句话，Harness 会在背后做四件事，然后带着工具结果回到模型再想一轮——这就是 Agent 循环。下面每一步配的图，都是界面里真实的一块。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/loop-dark.png">
  <img src="docs/assets/loop-light.png" width="420" alt="四拍循环：01 上下文、02 思考、03 工具（待确认）、04 答复，工具结果回流到 01">
</picture>
</p>

### 01 · 装填上下文

大模型本身没有记忆，每一轮都得把上下文重新装好发过去。StarVessel 把它拆成 **系统 / 规则与记住 / 文件与工具 / 对话** 4 桶明账，画在一根构成尺上：斜纹是复用的缓存，实心是本轮新算，留白是窗口余量。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/context-dark.png">
  <img src="docs/assets/context-light.png" width="420" alt="上下文构成尺与四桶表：24.6k / 128k，78% 缓存复用，点击即可原地展开文件定位">
</picture>
</p>

首轮装配后，系统前缀保持不变。通过 **让 AI 记住** 新增的约定会追加到消息尾部。实际缓存命中由模型服务商决定。舷窗根据最近一次返回的缓存用量和本地估算的上下文大小显示比例，切换历史轮次时不会还原该轮的缓存快照。

<details>
<summary><b>上下文的三条保证</b>（冻结前缀 · 尾插锚定 · 不拆工具配对）</summary>

<br>

| | 保证 |
| :-- | :-- |
| **系统前缀永久冻结** | `WirePrompt::system()` 在首轮装配后即永久只读，绝不在会话中途改写顶部字节 |
| **尾部追加** | 通过 **让 AI 记住** 修改约定时，已有的系统前缀字节保持不变 |
| **绝不拆散工具配对** | 锚定位置严格避开 `Assistant(tool_calls)` 与 `ToolResult` 之间，跨越自动压缩 `compact()` 后依然保留 |

</details>

### 02 · 模型思考

模型只负责推理。已完成的思考、只读查阅与规则提醒平时安静收拢成一行摘要，点开即见每步明细。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps-dark.png">
  <img src="docs/assets/steps-light.png" width="700" alt="展开后的步骤明细：思考摘要 62 字，以及调工具前触发的规则提醒">
</picture>
</p>

### 03 · 调工具 ↺ 回流

模型想调工具时，先过规则，再过你。确认与输入合在底部同一个决策区；朱红在整个界面里只表示一件事：**在等你**。工具结果写回「文件与工具」桶，再回到 01 进入下一拍。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/decision-dark.png">
  <img src="docs/assets/decision-light.png" width="716" alt="底部决策区：待确认的 exec 命令、信任说明与输入框，上方是虚线画出的外部 Agent 子轨">
</picture>
</p>

- **运行中插话与排队**：不用干等它跑歪再重来——按 <kbd>Enter</kbd> 在当前步骤完成后立刻插话纠偏，按 <kbd>⌘</kbd> <kbd>Enter</kbd> 排队续做，按 <kbd>Esc</kbd> <kbd>Esc</kbd> 优雅急停并清场子进程树。取消或中断后，尚未执行的插话和续做可手动放回输入框，不会自动发送。
- **中文输入法（IME）零干扰**：主输入框坚持原生 `<textarea>`（禁用 `contenteditable`），叠加 `isComposing` + `keyCode === 229` + 50ms 防抖；拼音/五笔组字期间确认条自动降级为 40px 轻条，绝不抢焦吞字。
- **诚实的改动与撤回**：StarVessel 自己改的文件写前自动备份至 `.undo/`，支持单文件 Diff 与一键撤回；`exec` 命令或外部 Agent 改的磁盘文件，回合结束后如实列为「外部改动 · 不可撤回」，引导用 `git diff` 审阅，绝不假装全能还原。
- **外部 Agent** 可在设置中查看本机检测结果。后端已支持 Codex 和 ACP 委派，桌面输入框尚未接入委派操作。图中的协同子轨使用演示数据。

### 04 · 答复与收尾

交付前，挂在「交付收尾前」槽位上的规则会确定性地跑一遍检查。规则就是把平时随口纠偏 AI 的话存成一条可读的 `.toml`，挂在 5 个固定生命周期槽位上：**发给模型前**、**调工具前**、**调工具后**、**反复卡住时**、**交付收尾前**。既可以给模型提个醒，也可以确定性地自动跑静态命令（如 `cargo check`），删文件就彻底卸载。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/rules-dark.png">
  <img src="docs/assets/rules-light.png" width="420" alt="舷窗规则页：5 个白话时机、区分全局与经哈希确认的项目规则，提醒与自动执行命令一目了然">
</picture>
</p>

<details>
<summary><b>一条确定性规则长什么样</b>（<code>~/.starvessel/rules/cargo-check.toml</code>）</summary>

<br>

```toml
id = "rust-cargo-check"
name = "Rust 修改后自动检查"
slot = "before_stop"
enabled = true

[when]
modified_glob = "**/*.rs"
max_triggers_per_run = 2

[action]
kind = "run"                  # 严格静态 argv 数组，零 Shell 拼接，默认 30s 超时
argv = ["cargo", "check", "--quiet"]
```

</details>

## 整张工作台

主工作台采用「刻度」极简两栏排版：没有卡片和阴影，只用发丝线分区。左侧收纳会话与信任边界，右侧是专注的对话与底部决策区；**舷窗**平时安静收在顶栏右上角的一枚微缩构成胶囊里，不占用视野。晨纸（`#F7F6F3`）与碳黑（`#0B0C0E`）双主题原生适配，全局只用 `400`/`600` 字重与等宽对齐数字。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/desk-dark.png">
  <img src="docs/assets/desk-light.png" width="832" alt="StarVessel 极简两栏主界面：单行折叠过程、诚实文件改动卡、底部决策区与顶栏微缩舷窗胶囊">
</picture>

舷窗只有两种状态：**静息胶囊**与 **380px 抽屉**。平时零干扰，按 `⌘.` 推开即见 4 拍循环、唯一一把构成尺、四桶明细与 5 时机规则；点 **演示** 才按 4 拍逐格走一遍循环，播完安静定格，严格遵从 `prefers-reduced-motion`。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lens-states-dark.png">
  <img src="docs/assets/lens-states-light.png" width="832" alt="两态舷窗对照：顶栏静息胶囊与 380px 推开舷窗抽屉，附读图图例">
</picture>

| 按键 | 做什么 |
| :-- | :-- |
| <kbd>⌘</kbd> <kbd>.</kbd> | 顶栏胶囊 ⇄ 推开 380px 舷窗抽屉 |
| <kbd>Enter</kbd> / <kbd>⌘</kbd> <kbd>Enter</kbd> | 运行中插话纠偏 / 排队下一步 |
| <kbd>Esc</kbd> <kbd>Esc</kbd> | 急停并清场子进程树 |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>F</kbd> / <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>R</kbd> | 原地分叉试新思路 / 打开规则 |
| <kbd>⌘</kbd> <kbd>K</kbd> / <kbd>⌘</kbd> <kbd>,</kbd> | 命令面板 / 设置 |

<sub>Windows 上把 <kbd>⌘</kbd> 换成 <kbd>Ctrl</kbd>。</sub>

<details>
<summary><b>推开舷窗时的完整画面</b>（对话与 380px 舷窗并排对照）</summary>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lens-dark.png">
  <img src="docs/assets/lens-light.png" width="832" alt="推开舷窗后的主工作台：右侧 380px 舷窗抽屉展示本轮 4 拍循环、单根构成尺与四桶明细">
</picture>

| | |
| :-- | :-- |
| **4 拍循环，点哪停哪** | `01 上下文 · 02 思考 · 03 工具 · 04 答复` 四行随时可点击定格到任意一拍，并自动联动高亮对应上下文桶；顶部 `‹ T02 ›` 可随时切换轮次 |
| **一把尺与四桶原地展开** | 只留一根构成尺（斜纹 = 复用缓存，实心 = 本轮新算，留白 = 窗口余量）；点击四桶即可原地展开明细并一键在文件管理器定位读过的文件 |
| **「让 AI 记住」与规则分工清晰** | 临时交代仅管本次会话；长期规矩放在「规则」页签，全白话展示 5 个时机且零底层枚举黑话；`分支` 页签仅在实际分叉后按需出现 |

</details>

<details>
<summary><b>O(1) 分叉：任意一轮原地试一条新思路</b></summary>

<br>

任意一轮想换个方向试探，原地 `O(1)` **分叉**出一条新思路，磁盘文件保持原样，不污染原主线；产生分叉后，舷窗会自动浮现 `分支` 页签。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/branches-dark.png">
  <img src="docs/assets/branches-light.png" width="420" alt="按需出现的分支页签：O(1) 因果分叉树，原地分叉试新思路">
</picture>
</p>

</details>

## StarVessel 适合你吗？

多数 Agent 工具把上下文、缓存和工具循环藏在黑盒里。顺的时候确实省心，可一旦跑偏、猛烧 Token 或改坏代码，你根本不知道哪一步歪了。另一头，纯极简工具又把帮你看清过程、顺手纠偏和兜住底线的抓手一并砍掉了。

StarVessel 把整套运转搬到明面上：

- **看清每一轮到底发生了什么**：上下文装了哪 4 块、KV Cache 复用了多少、模型为什么调这个工具、哪条规则拦了手或自动跑了检查，按 `⌘.` 推开舷窗一眼明白。
- **跑着跑着随时接管方向**：按 `Enter` 在当前步骤结束后立刻插话纠偏，按 `⌘Enter` 排队安排下一步；中文输入法组字期间确认卡自动降级为 40px 轻条，绝不抢焦吞字。
- **越用越顺手，把习惯写成几行明文**：随口一句纠偏一键存成 `~/.starvessel/rules/*.toml`（提醒模型或自动跑静态 `cargo check`），删文件就彻底卸载，没有黑盒插件税。
- **本地存储** 使用纯文本 `.jsonl` 保存会话，API Key 存入系统钥匙串。删除会话时会一并清理关联附件、撤回备份和损坏尾段，工作区文件保持原样。

如果你想弄懂 **AI 和 Harness 是怎么配合干活的**，看重过程透明、随时能插话纠偏，也喜欢一步步把工作台调成自己顺手的样子，它就适合你。如果你需要无人值守的超长程复杂任务，或者只想要一个完全不管过程、全权托管在云端的黑盒，那你不需要 StarVessel。

支持 **macOS 14+ (`arm64`)** 与 **Windows 11 (`x64`)**（Win `arm64` 实验性），100% 本地优先 BYOK，提供桌面应用与 `sv` 命令行。界面有中文与英文两种语言：中文系统显示中文，其他系统显示英文，也可以在设置里固定；本地服务的报错与规则提示目前仍是中文。

## 快速开始

**1 · 校验环境并运行基础测试**。需要 Rust `stable`、Node.js `>= 22.13` 与 `pnpm`（`11.21.0`）：

macOS 需要 Xcode Command Line Tools。Windows 需要 MSVC C++ 生成工具、Windows SDK、WebView2、PowerShell 7 和 Git Bash（用于运行 Bash 脚本）。参见 [Tauri 环境准备](https://v2.tauri.app/start/prerequisites/)。

```sh
cargo test --workspace
pnpm install && pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
bash scripts/check-invariants.sh
```

**2 · 在本机编译桌面应用**。按你的平台选择一条命令。macOS 本地构建使用临时签名，无需 Developer ID 证书。

```sh
# macOS arm64（仅供本机使用，生成的 .dmg 位于 dist/macos/）
bash scripts/package-macos.sh --ad-hoc

# Windows x64（支持标准包与离线 WebView2 一体包）
pwsh -File scripts/package-windows.ps1
```

<sub>Windows 脚本会生成轻量标准包与内置 Evergreen Standalone WebView2 的离线安装包，也可以在 GitHub Actions 手动运行 **Package Windows** 工作流拿到安装包；两者目前都未签名（首次运行会出现 SmartScreen 提示），尚未经过 Windows 11 真机验收。</sub>

> [!NOTE]
> **Windows 下载哪个安装包？** 一般下载 `StarVessel-<版本>-win-x64-setup.exe`（约 7 MB）即可：Windows 11 自带 WebView2，缺失时安装程序会联网自动补装。只有电脑**既没有 WebView2、安装时又连不上微软下载服务器**（断网电脑、政企内网、精简或禁用了 WebView2 的系统镜像）时，才需要 `StarVessel-<版本>-win-x64-offline-webview2-setup.exe`（约 290 MB），它内置完整的 WebView2 运行时，安装全程不联网。

**3 · 填好 Key，打开目录开工**。按 <kbd>⌘</kbd> <kbd>,</kbd>（Windows 为 <kbd>Ctrl</kbd> <kbd>,</kbd>）打开设置写入 API Key（存系统钥匙串并绑定目标 Host），打开一个本地代码目录或先从纯对话开始。

默认使用 `deepseek / deepseek-flash`。点击**发送旁的模型名**，或在命令面板中选择「切换模型」。左栏选服务商，右栏选模型或输入完整模型 ID。列表来自本地预设、配置与会话记录，不会联网查询账号权限。缺少密钥时点「管理密钥」，保存后返回选择器。保存密钥本身不会切换模型。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/models-dark.png">
  <img src="docs/assets/models-light.png" width="832" alt="在发送旁切换当前会话的服务商和模型">
</picture>

选择只影响当前会话，重启后保留，同一会话的分支共享选择。运行中和等待确认时锁定模型。跨服务商继续对话或上次服务商未知时，发送前会询问是否共享相关历史。

点「跟随默认」恢复全局选择。要修改新会话和跟随默认的会话，请编辑 `~/.starvessel/config.toml` 的顶层字段并重启应用。

```toml
active_provider = "deepseek"
active_model = "deepseek-flash"
```

输入区和舷窗显示下一次请求使用的服务商和模型。已有的显式配置会保留。

<details>
<summary><b>也可以全程在终端里跑</b>（<code>sv run</code> · <code>sv daemon --stdio</code>）</summary>

<br>

运行 `sv run` 前先退出使用同一配置目录的桌面应用。`--workspace .` 授权访问当前目录，省略时为纯对话。可用 `--provider` 和 `--model` 临时覆盖默认配置。

```sh
cargo run -p sv-daemon -- run --workspace . "读一下 README.md 并总结核心设计"   # 前台交互确认模式
cargo run -p sv-daemon -- daemon --stdio                         # 父桌面壳特权管道模式
```

</details>

<details>
<summary><b>发布 macOS 安装包 · Developer ID 签名与 Apple 公证</b></summary>

正式签名需要钥匙串中有可用的 `Developer ID Application` 签名身份。脚本会自动查找，也可以用 `--identity` 指定。以下命令二选一，均不加 `--ad-hoc`。

```sh
# 仅签名
bash scripts/package-macos.sh

# 签名、提交 Apple 公证并将公证票据附加到 .dmg
bash scripts/package-macos.sh --notarize
```

公证前，将 `SV_NOTARY_PROFILE` 设为已保存在钥匙串中的 `notarytool` 配置名称。也可以同时设置 `APPLE_ID`、`APPLE_TEAM_ID` 和 `APPLE_APP_SPECIFIC_PASSWORD`。两条命令都可追加 `--keychain-smoke`，在签名后验证钥匙串访问权限。

</details>

## 支持的模型与外部协同

DeepSeek · Anthropic Claude · OpenAI (Chat & Responses) · Google Gemini · 智谱 GLM · Kimi · 通义千问 Qwen · MiniMax · Ollama · LM Studio · 本地多协议网关（yetone/magpie · vLLM）· 任何兼容 OpenAI / Anthropic 的地址

以上为协议驱动和预设的支持范围。桌面设置当前可保存 DeepSeek、Anthropic、OpenAI、Google 和 `local-magpie` 的密钥。跨协议时，驱动会丢弃不兼容的加密思考数据。

<details>
<summary><b>复用本机已有的网关或推理服务</b>（<code>~/.starvessel/providers.toml</code>）</summary>

<br>

在 `~/.starvessel/providers.toml` 添加本机 [magpie](https://github.com/yetone/magpie) 的地址。然后为 `local-magpie` 保存与地址匹配的密钥，并按上面的步骤选择该服务商和模型。

```toml
[providers.local-magpie]
wire = "openai_chat"
base_url = "http://127.0.0.1:3425/v1"
```

</details>

## 整体结构

5 个职责清晰的 Rust Crate 加一层极薄的 Tauri v2 壳，没有内嵌脚本虚拟机，也没有黑盒中间件。最核心的 `sv-core` 锁定在 **2,200 行纯同步 Rust** 以内，CI 静态禁止任何异步、网络或系统依赖，一下午就能通读完。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
  <img src="docs/assets/architecture-light.svg" width="832" alt="StarVessel 整体结构：React UI 经 CoreClient 连至 Tauri v2 薄壳，通过父子私有 --stdio 管道驱动 sv-daemon、纯同步心脏 sv-core、4 协议 sv-llm 与本地运行时 sv-runtime">
</picture>

<details>
<summary><b>查看 5-Crate 与桌面端源码规模及硬不变量</b>（总计 10,672 LOC Rust）</summary>

<br>

| 模块 | 职责 | 实测规模 | CI 硬不变量 |
| :-- | :-- | --: | :-- |
| [`crates/sv-types`](crates/sv-types) | 唯一类型契约真源，导出 `bindings.ts` | 895 LOC | `ts-rs` 零漂移校验，零 `tauri-specta` |
| [`crates/sv-core`](crates/sv-core) | 5 阶段 `loop_fsm`、前缀固定的 `context`、`tree`、5 槽 `rules` | 2,200 / 2,200 LOC | **100% 纯同步**，严禁 `tokio`/`reqwest`/OS 依赖，59 单测 0.00s |
| [`crates/sv-llm`](crates/sv-llm) | 4 套薄 HTTP/SSE 驱动 + `ThoughtBlock` + `providers.toml` | 1,712 LOC | 零厂商 SDK，7 组离线 Golden SSE 回归 |
| [`crates/sv-runtime`](crates/sv-runtime) | 6 工具、`PathFacts`、`.undo/`、JSONL v1、中文检索、`codex`/`acp` | 3,306 LOC | macOS `killpg` + Windows Job Object 零孤儿进程 |
| [`crates/sv-daemon`](crates/sv-daemon) | 单二进制 `sv`、`EffectExecutor`、双通道 IPC、系统钥匙串 | 2,559 LOC | 零 `interprocess` 依赖，`m0_5` 安全测试（macOS 19 项，Windows 20 项） |
| [`apps/desktop-tauri`](apps/desktop-tauri) | 极薄 Tauri v2 宿主、`--stdio`、`sv-asset://`、严格 CSP | 1,103 LOC | 4 文件可互换壳层 |
| [`apps/ui`](apps/ui) | 极简两栏工作台与两态「舷窗」前端 | 13,218 LOC | `@tauri-apps/*` 严限于 `tauri-bridge.ts`，Vitest 41/41 + Playwright 28/28 |

</details>

## 安全与隐私

除了开头的 100% 本机运行与零遥测承诺，StarVessel 在权限边界上也同样直白：

- **双通道权限隔离**：确认审批、修改信任模式、保存规则、读写钥匙串、委派外部 Agent 等特权指令，**仅**接受父桌面壳经私有 `--stdio` 匿名管道发来的请求；外部 UDS（`0600`）与 Windows Named Pipe（受保护 SDDL DACL，受限 Token 由内核直接返回 `ERROR_ACCESS_DENIED`）只开放只读、插话与取消。
- **密钥与主机绑定**。输入和提交时，设置页会短暂处理明文密钥。保存成功或关闭设置后清空输入，界面只能查询配置状态和脱敏提示。密钥存入系统钥匙串，更换主机或端口需重新授权。`exec` 和外部 Agent 子进程会清除环境中的 `STARVESSEL_*` 和已加载的密钥值。
- **网络边界**。模型请求会把提示词、相关代码和工具结果发给所选服务商。默认要求 HTTPS，`localhost` 与回环 IP 可用 HTTP。仅对可信局域网的私有 IP，可在用户级 `providers.toml` 对应的 `[providers.<id>]` 下显式设置 `allow_insecure_lan_http = true`。此时密钥与内容将明文传输。获准执行的命令、规则和外部 Agent 可按自身配置联网。
- **坦诚的路线 A 边界（无系统级 OS 沙箱）**：v2.0 在 macOS 与 Windows 上均未启用 OS 沙箱。内置 6 个工具中的文件工具（`read`/`write`/`edit`/`grep`/`find`）经 `PathFacts`（规范路径 + 软链接复核）严格锁在授权工作区内；本地 `exec` 则以你当前用户权限运行，配 macOS `setpgid`/`killpg` 与 Windows Job Object 进程树清场、跨平台高危命令提醒，以及默认「每次问我」的确认模式。
- **项目规则信任封顶**：代码仓库自带的 `<workspace>/.starvessel/` 规则硬禁 `allow`、`providers.toml` 覆写与未确认的自动 `run`；首次加载或内容变更必须经哈希确认，写入配置目录在任何信任模式下始终弹窗询问。当前桌面端尚未提供项目规则哈希确认入口，未确认的项目规则不会生效。

## 文档

| | |
| :-- | :-- |
| **[产品与工程总蓝图](docs/blueprint.md)** | 完整架构决议、5-Crate 边界、状态机、JSONL v1 规范与分期路线 |
| **[交互式架构图](docs/architecture.html)** | 浏览器直接打开，按场景逐步追踪插话、撤回、协同与壳层切换 |
| **[仓库架构红线](AGENTS.md)** | 硬不变量、依赖方向与工程验证纪律 |

## 当前进度

- [x] **M0 – M3 全栈落地**：5-Crate Rust 核心、`sv run` CLI、Tauri v2 薄壳、固定系统前缀与尾插锚定、「刻度」两栏主界面与两态「舷窗」抽屉。
- [x] **双端 CI 与 Git 历史密钥扫描**：`main` 上的 [e9724c9](https://github.com/shin4/starvessel/commit/e9724c9) 在 `macos-latest` 与 `windows-latest` 全量通过 Rust / Clippy / Tauri / UI 单测 / Playwright Chromium & WebKit（最新状态见页首徽章），含 Windows 原生 Named Pipe SDDL 拒止与 Job Object 实测。
- [x] **macOS `arm64` 签名与公证实测（记录于 [e38fdb2](https://github.com/shin4/starvessel/commit/e38fdb2)）**：Developer ID 签名 `StarVessel.app`（21 MB）与 `.dmg`（9.8 MB）通过 Apple 公证并已 staple，Gatekeeper 识别为 Notarized Developer ID；Keychain ACL 冒烟通过。
- [ ] **v2.0 发布收尾**：Windows 11 真机复核（离线 WebView2 安装包与中文 IME）。

## 许可证与贡献

StarVessel 以 [MIT 许可证](LICENSE) 开源；内置的 Geist / Geist Mono 字体遵循 SIL OFL 1.1，许可全文在 [`apps/ui/public/licenses/`](apps/ui/public/licenses)。想参与请先读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请不要开公开 Issue，按 [SECURITY.md](SECURITY.md) 私下报告。
