<div align="center">

**简体中文** &nbsp;·&nbsp; [English](README.en.md) &nbsp;·&nbsp; [日本語](README.ja.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" width="96" alt="StarVessel">
</picture>

# StarVessel

### AI 和 Harness 是这么干活的。

**看得懂的 Agent Harness。**<br>
推开舷窗，顺着你的问题看星舟读了哪些文件、执行了什么命令、最后得到了什么结果。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/local-first-dark.svg">
  <img src="docs/assets/local-first-light.svg" width="760" alt="StarVessel 100% 运行在你的本机，没有任何遥测上报、不绑定云端账号、不做云同步。模型请求发往你配置的服务商。获准运行的命令与规则 也可能自行联网。">
</picture>

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml) ![Rust Core](https://img.shields.io/badge/sv--core-2.0k%20LOC%20Sans--I%2FO-111111) ![Local First](https://img.shields.io/badge/100%25-Local%20BYOK-111111)<br>
![macOS](https://img.shields.io/badge/macOS%2014%2B%20arm64-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows%2011%20x64-0078D4?logo=windows&logoColor=white) [![入选 Product Hunt 首页精选](docs/assets/product-hunt-featured.svg)](https://www.producthunt.com/products/starvessel)

**[跟着一轮走一遍](#跟着一轮走一遍)** &nbsp;·&nbsp; **[整张工作台](#整张工作台)** &nbsp;·&nbsp; **[下载与快速开始](#快速开始)** &nbsp;·&nbsp; **[整体结构](#整体结构)** &nbsp;·&nbsp; **[安全与隐私](#安全与隐私)** &nbsp;·&nbsp; **[总蓝图](docs/blueprint.md)** &nbsp;·&nbsp; **[交互式架构图](docs/architecture.html)**

<br>

<a href="https://shin4.github.io/starvessel/#demo">
  <img src="docs/assets/porthole-demo-zh.webp" width="832" alt="观看 30 秒舷窗演示，一条消息，两次请求。跟着测试结果看它如何进入下一次请求。">
</a>

</div>

<br>

## 跟着一轮走一遍

**怎样才能真正理解并掌控自己的 Agent？先看清它的一轮是怎么跑的。**

你发出一条消息，就开启了一轮对话。舷窗把这一轮里的每次模型请求画成一段：条形是发给模型的全部内容，下面列出模型、你、星舟和规则各做了什么。下图里，模型要求跑测试，星舟执行 `cargo test`，右侧的线把结果带进请求 2，模型据此作答。点开任意一行，可以核对实际命令、耗时和输出。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/loop-dark.png">
  <img src="docs/assets/loop-light.png" width="420" alt="第 2 轮的两次模型请求。请求 1 里模型要求运行命令，星舟执行 cargo test 用时 850ms，测试输出已展开。右侧的线把结果带进请求 2，模型给出答复。">
</picture>
</p>

### 上下文里有什么

舷窗下半部固定显示所选请求的上下文，分成 **系统、规则与记住、文件与工具、对话** 四类。下图是读取 `tests/auth_test.rs` 后的那次请求。文件与工具增加了约 1.9k 个 token，对话增加了 100 个，合计增加约 2.0k。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/context-dark.png">
  <img src="docs/assets/context-light.png" width="420" alt="请求 2 的上下文：24.6k / 128k，复用 19.2k，新算约 5.4k。文件与工具已展开，可以定位文件。">
</picture>
</p>

同一次请求共占用约 24.6k，服务商报告复用了约 19.2k，估算新算约 5.4k。构成尺上的斜纹表示缓存复用，实心表示新算，留白表示余量。点选上方另一次请求，这里就换成它的上下文，展开的分类不会收起，方便对照。服务商未报告缓存时，界面会标明。首轮装配后系统前缀保持不变，**让 AI 记住** 新增的约定追加到消息尾部。

<details>
<summary><b>上下文的三条保证</b>（冻结前缀 · 尾插锚定 · 不拆工具配对）</summary>

<br>

| | 保证 |
| :-- | :-- |
| **系统前缀永久冻结** | `WirePrompt::system()` 在首轮装配后即永久只读，绝不在会话中途改写顶部字节 |
| **尾部追加** | 通过 **让 AI 记住** 修改约定时，已有的系统前缀字节保持不变 |
| **绝不拆散工具配对** | 锚定位置严格避开 `Assistant(tool_calls)` 与 `ToolResult` 之间，跨越自动压缩 `compact()` 后依然保留 |

</details>

### 为什么一轮里有多次模型请求

模型可以直接回答，也可以先让星舟查文件、跑测试，再根据结果作答。每拿到一批结果，就要再请求一次模型。同一轮的条形共用一把刻度尺，哪次请求多了多少，一眼就能看出。点开「模型」那一行，可以看到所用模型、输出量和已记录的思考摘要。一轮超过 6 次请求时，已完成的常规请求各收成一行，失败和待确认的操作仍完整显示。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/steps-dark.png">
  <img src="docs/assets/steps-light.png" width="700" alt="展开第二轮的思考摘要，并从测试步骤旁的箭头打开舷窗。">
</picture>
</p>

### 核对实际执行的操作

星舟按规则检查模型提议的操作。需要你决定时，底部决策区会显示待确认命令，支持执行、改参数和跳过。朱红只表示**在等你**。

点对话步骤旁的 ↗ 直达对应调用，或在舷窗点开「星舟」「规则」的任意一行，查看参数、耗时和输出。改过参数时可以对照原提议和实际调用。跳过、中断和结果不确定会分别标明，旧记录只展示能核实的信息。「在对话中定位」会展开原步骤。撤回仍按整轮处理。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/decision-dark.png">
  <img src="docs/assets/decision-light.png" width="716" alt="底部决策区：待确认的 exec 命令、信任说明与输入框">
</picture>
</p>

- **运行中插话**。按 <kbd>Enter</kbd> 让 Agent 在当前步骤结束后调整方向，连按两次 <kbd>Esc</kbd> 停止并清理子进程树。中断后可以手动把未发送的指令放回输入框。
- **中文输入法（IME）零干扰**：主输入框坚持原生 `<textarea>`（禁用 `contenteditable`），叠加 `isComposing` + `keyCode === 229` + 50ms 防抖；拼音/五笔组字期间确认条自动降级为 40px 轻条，绝不抢焦吞字。
- **诚实的改动与撤回**：StarVessel 自己改的文件写前自动备份至 `.undo/`，支持单文件 Diff 与一键撤回；`exec` 命令 改的磁盘文件，回合结束后如实列为「外部改动 · 不可撤回」，引导用 `git diff` 审阅，绝不假装全能还原。
- **打开旧会话**。以往的外部协作记录可供查看，未发送的续做指令可手动恢复为草稿。打开会话不会执行这些指令。

### 哪些规则起了作用

触发过的提醒和检查会列在对应的请求里。「规则」页签把规则画在循环上，发给模型前、调工具前后、反复卡住时、交付收尾前各有哪些规则，最近在哪一轮起过作用，都标在原处。点时机旁的 + 可以新增全局提醒或交付前的静态检查（如 `cargo check`），插话也能存为提醒。按项目、文件或命令限定条件，请编辑 `.toml`。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/rules-dark.png">
  <img src="docs/assets/rules-light.png" width="420" alt="舷窗规则页：循环从上到下画成一条线，5 个时机上挂着全局规则和经哈希确认的项目规则，交付前的检查标出上次运行结果">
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

按 `⌘.` 或点顶栏的**舷窗**，打开右侧 **380px 抽屉**。点对话左侧的轮次数字也能直接查看那一轮。连续三次以上的成功查阅合为一行，点开能逐条检查。展开一行后点「在对话中定位」，回到对话里的原文。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lens-states-dark.png">
  <img src="docs/assets/lens-states-light.png" width="832" alt="两态舷窗对照：顶栏静息胶囊与 380px 推开舷窗抽屉，附读图图例">
</picture>

| 按键 | 做什么 |
| :-- | :-- |
| <kbd>⌘</kbd> <kbd>.</kbd> | 顶栏胶囊 ⇄ 推开 380px 舷窗抽屉 |
| <kbd>Enter</kbd> / <kbd>Shift</kbd> <kbd>Enter</kbd> | 运行中插话 / 换行 |
| <kbd>Esc</kbd> <kbd>Esc</kbd> | 急停并清场子进程树 |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>F</kbd> / <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>R</kbd> | 原地分叉试新思路 / 打开规则 |
| <kbd>⌘</kbd> <kbd>,</kbd> | 打开设置 |

<sub>Windows 上把 <kbd>⌘</kbd> 换成 <kbd>Ctrl</kbd>。</sub>

<details>
<summary><b>推开舷窗时的完整画面</b>（对话与 380px 舷窗并排对照）</summary>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lens-dark.png">
  <img src="docs/assets/lens-light.png" width="832" alt="右侧舷窗画出本轮的两次模型请求：读取的文件带进请求 2，待确认的命令标成朱红，下方是请求 2 的上下文。">
</picture>

| | |
| :-- | :-- |
| **一来一回都画出来** | 每次模型请求是一段，写明模型、你、星舟和规则各做了什么。右侧的线表示结果进入了下一次请求 |
| **上下文与增量** | 构成尺和四类明细随所选请求切换。展开「文件与工具」可在文件管理器定位文件 |
| **「让 AI 记住」与规则分工清晰** | 临时交代仅管本次会话；长期规矩放在「规则」页签，全白话展示 5 个时机且零底层枚举黑话；`分支` 页签仅在实际分叉后按需出现 |

</details>

<details>
<summary><b>O(1) 分叉：任意一轮原地试一条新思路</b></summary>

<br>

任意一轮想换个方向试探，原地 `O(1)` **分叉**出一条新思路，磁盘文件保持原样，不污染原主线；产生分叉后，舷窗会自动浮现 `分支` 页签，每条分支画成一条线，标出从哪一轮分出。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/branches-dark.png">
  <img src="docs/assets/branches-light.png" width="420" alt="按需出现的分支页签：每条分支画成一条线，新分支从第 03 轮分出">
</picture>
</p>

</details>

## StarVessel 适合你吗？

多数 Agent 工具把上下文、缓存和工具循环藏在黑盒里。顺的时候确实省心，可一旦跑偏、猛烧 Token 或改坏代码，你根本不知道哪一步歪了。另一头，纯极简工具又把帮你看清过程、顺手纠偏和兜住底线的抓手一并砍掉了。

StarVessel 把整套运转搬到明面上：

- **看清每一轮发生了什么**。按 `⌘.` 打开舷窗，看模型和星舟的每一次往返。需要核对细节时，点开工具、规则或单次请求，查看执行结果、输入变化和缓存复用量。
- **跑着跑着随时接管方向**：按 `Enter` 在当前步骤结束后立刻插话纠偏。中文输入法组字期间确认卡自动降级为 40px 轻条，绝不抢焦吞字。
- **越用越顺手，把习惯写成几行明文**：随口一句纠偏一键存成 `~/.starvessel/rules/*.toml`（提醒模型或自动跑静态 `cargo check`），删文件就彻底卸载，没有黑盒插件税。
- **本地存储** 使用纯文本 `.jsonl` 保存会话，API Key 存入系统钥匙串。删除会话时会一并清理关联附件、撤回备份和损坏尾段，工作区文件保持原样。

如果你想弄懂 **AI 和 Harness 是怎么配合干活的**，看重过程透明、随时能插话纠偏，也喜欢一步步把工作台调成自己顺手的样子，它就适合你。如果你需要无人值守的超长程复杂任务，或者只想要一个完全不管过程、全权托管在云端的黑盒，那你不需要 StarVessel。

支持 **macOS 14+ (`arm64`)** 与 **Windows 11 (`x64`)**（Win `arm64` 实验性），100% 本地优先 BYOK，提供桌面应用与 `sv` 命令行。界面有中文与英文两种语言：中文系统显示中文，其他系统显示英文，也可以在设置里固定；本地服务的报错与规则提示目前仍是中文。

## 快速开始

**1 · 下载安装 [StarVessel v2.0.0](https://github.com/shin4/starvessel/releases/tag/v2.0.0)**

| 系统 | 安装包 | 安装说明 |
| --- | --- | --- |
| macOS 14+ · Apple 芯片 | [DMG · 8.9 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-macos-arm64.dmg) | 打开 DMG，将 StarVessel 拖入「应用程序」。 |
| Windows 11 x64 | [标准版 · 7.1 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-win-x64-setup.exe) | 推荐。若系统缺少 WebView2，安装时会联网补装。 |
| Windows 11 x64 | [离线版 · 290.5 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-win-x64-offline-webview2-setup.exe) | 内置完整的 WebView2 运行时，可断网安装。 |

两个 Windows 安装包均未签名，首次运行时可能出现 SmartScreen 提示。可对照 [SHA256SUMS.txt](https://github.com/shin4/starvessel/releases/download/v2.0.0/SHA256SUMS.txt) 校验下载的文件。

<details>
<summary><b>从源码构建（可选）</b></summary>

**校验环境并运行基础测试**。需要 Rust `stable`、Node.js `>= 22.13` 与 `pnpm`（`11.21.0`）。

macOS 需要 Xcode Command Line Tools。Windows 需要 MSVC C++ 生成工具、Windows SDK、WebView2、PowerShell 7 和 Git Bash（用于运行 Bash 脚本）。参见 [Tauri 环境准备](https://v2.tauri.app/start/prerequisites/)。

```sh
cargo test --workspace
pnpm install && pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
bash scripts/check-invariants.sh
```

**在本机编译桌面应用**。按你的平台选择一条命令。macOS 本地构建使用临时签名，无需 Developer ID 证书。

```sh
# macOS arm64（仅供本机使用，生成的 .dmg 位于 dist/macos/）
bash scripts/package-macos.sh --ad-hoc

# Windows x64（支持标准包与离线 WebView2 一体包）
pwsh -File scripts/package-windows.ps1
```

也可以在 GitHub Actions 中手动运行 **Package Windows** 工作流，生成两种 Windows 安装包。

</details>

**2 · 填好 Key，打开目录开工**。按 <kbd>⌘</kbd> <kbd>,</kbd>（Windows 为 <kbd>Ctrl</kbd> <kbd>,</kbd>）打开设置写入 API Key（存系统钥匙串并绑定目标 Host），打开一个本地代码目录或先从纯对话开始。

纯对话无法访问本地文件或执行命令。点击输入框上方的「绑定目录并新建会话」，选择目录后，草稿会保留在新会话中，等你发送。

默认使用 `deepseek / deepseek-flash`。点击**发送旁的模型名**。左栏选服务商，右栏选模型或输入完整模型 ID。列表来自本地预设、配置与会话记录，不会联网查询账号权限。缺少密钥时点「管理密钥」，保存后返回选择器。保存密钥本身不会切换模型。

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

输入区显示下一次请求使用的服务商和模型。中途换过模型时，舷窗会在那一轮开头标明。已有的显式配置会保留。

<details>
<summary><b>从终端查看和控制运行中的桌面会话</b></summary>

<br>

保持桌面应用运行。用 `inspect` 查看会话，把示例的 `SESSION_ID` 换成运行中的会话 ID。`sv daemon --stdio` 是桌面壳的私有通道。

```sh
cargo run -p sv-daemon -- inspect
cargo run -p sv-daemon -- steer SESSION_ID "先只读检查，不修改文件"
cargo run -p sv-daemon -- cancel SESSION_ID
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

公证前，将 `SV_NOTARY_PROFILE` 设为已保存在钥匙串中的 `notarytool` 配置名称。也可以同时设置 `APPLE_ID`、`APPLE_TEAM_ID` 和 `APPLE_APP_SPECIFIC_PASSWORD`。两条命令都可追加 `--keychain-smoke`，在签名后验证钥匙串访问权限。该测试使用独立的临时条目，完成后删除。

</details>

## 支持的模型

DeepSeek · Anthropic Claude · OpenAI (Chat & Responses) · Google Gemini · 智谱 GLM · Kimi · 通义千问 Qwen · MiniMax · Ollama · LM Studio · 本地多协议网关（yetone/magpie · vLLM）· 任何兼容 OpenAI / Anthropic 的地址

设置、空白工作台和模型选择器共用同一份本地服务商列表，包含 11 个内置预设和 `~/.starvessel/providers.toml` 中的用户配置。跨协议时，驱动会丢弃不兼容的加密思考数据。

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
<summary><b>查看 5-Crate 与桌面端源码规模及硬不变量</b>（总计 9,406 LOC Rust）</summary>

<br>

| 模块 | 职责 | 实测规模 | CI 硬不变量 |
| :-- | :-- | --: | :-- |
| [`crates/sv-types`](crates/sv-types) | 唯一类型契约真源，导出 `bindings.ts` | 1,004 LOC | `ts-rs` 零漂移校验，零 `tauri-specta` |
| [`crates/sv-core`](crates/sv-core) | 5 阶段 `loop_fsm`、前缀固定的 `context`、`tree`、5 槽 `rules` | 2,020 / 2,200 LOC | **100% 纯同步**，严禁 `tokio`/`reqwest`/OS 依赖，57 项测试 |
| [`crates/sv-llm`](crates/sv-llm) | 4 套薄 HTTP/SSE 驱动 + `ThoughtBlock` + `providers.toml` | 1,698 LOC | 零厂商 SDK，7 组离线 Golden SSE 回归 |
| [`crates/sv-runtime`](crates/sv-runtime) | 6 工具、`PathFacts`、`.undo/`、JSONL v1、中文检索 | 2,481 LOC | macOS `killpg` + Windows Job Object 零孤儿进程 |
| [`crates/sv-daemon`](crates/sv-daemon) | 单二进制 `sv`、`EffectExecutor`、双通道 IPC、系统钥匙串 | 2,203 LOC | 零 `interprocess` 依赖，`m0_5` 安全测试（macOS 19 项，Windows 20 项） |
| [`apps/desktop-tauri`](apps/desktop-tauri) | 极薄 Tauri v2 宿主、`--stdio`、限域定位文件、严格 CSP | 1,071 LOC | 5 文件可互换壳层 |
| [`apps/ui`](apps/ui) | 极简两栏工作台与两态「舷窗」前端 | 13,670 LOC | `@tauri-apps/*` 严限于 `tauri-bridge.ts`，Vitest 93/93 + Playwright 68/68 |

</details>

## 安全与隐私

除了开头的 100% 本机运行与零遥测承诺，StarVessel 在权限边界上也同样直白：

- **双通道权限隔离**：确认审批、修改信任模式、保存规则、管理密钥、授权工作区 等特权指令，**仅**接受父桌面壳经私有 `--stdio` 匿名管道发来的请求；外部 UDS（`0600`）与 Windows Named Pipe（受保护 SDDL DACL，受限 Token 由内核直接返回 `ERROR_ACCESS_DENIED`）只开放只读、插话与取消。
- **密钥与主机绑定**。输入和提交时，设置页会短暂处理明文密钥。保存成功或关闭设置后清空输入，界面只能查询配置状态和脱敏提示。密钥存入系统钥匙串，更换主机或端口需重新授权。`exec` 和规则 子进程会清除环境中的 `STARVESSEL_*` 和已加载的密钥值。
- **密钥升级提示**。正式版已移除技术验证入口。若旧版的测试写入曾覆盖 DeepSeek 密钥，请在「设置 → 模型与密钥」重新输入有效密钥。程序无法恢复被覆盖的值。
- **网络边界**。模型请求会把提示词、相关代码和工具结果发给所选服务商。默认要求 HTTPS，`localhost` 与回环 IP 可用 HTTP。在「设置 → 模型与密钥」选中任一提供方，编辑服务地址（Base URL）后点「保存设置」。仅当地址使用局域网私有 IP 和 HTTP 时，才可勾选「允许局域网明文 HTTP」。仅在可信网络中开启，密钥和内容将明文传输。地址和授权一同保存在用户级 `providers.toml` 的 `[providers.<id>]` 中。更换主机或端口后需重新输入密钥。获准执行的命令和规则 可按自身配置联网。
- **坦诚的路线 A 边界（无系统级 OS 沙箱）**：v2.0 在 macOS 与 Windows 上均未启用 OS 沙箱。内置 6 个工具中的文件工具（`read`/`write`/`edit`/`grep`/`find`）经 `PathFacts`（规范路径 + 软链接复核）严格锁在授权工作区内；本地 `exec` 则以你当前用户权限运行，配 macOS `setpgid`/`killpg` 与 Windows Job Object 进程树清场、跨平台高危命令提醒，以及默认「每次问我」的确认模式。
- **项目规则信任封顶**：代码仓库自带的 `<workspace>/.starvessel/` 规则硬禁 `allow`、`providers.toml` 覆写与未确认的自动 `run`；首次加载或内容变更必须经哈希确认，写入配置目录在任何信任模式下始终弹窗询问。当前桌面端尚未提供项目规则哈希确认入口，未确认的项目规则不会生效。

## 文档

| | |
| :-- | :-- |
| **[产品与工程总蓝图](docs/blueprint.md)** | 完整架构决议、5-Crate 边界、状态机、JSONL v1 规范与分期路线 |
| **[交互式架构图](docs/architecture.html)** | 浏览器直接打开，按场景逐步追踪插话、撤回、停止与壳层切换 |
| **[仓库架构红线](AGENTS.md)** | 硬不变量、依赖方向与工程验证纪律 |

## 当前进度

- [x] **M0 – M3 全栈落地**：5-Crate Rust 核心、受限 CLI（`inspect` / `steer` / `cancel`）、Tauri v2 薄壳、固定系统前缀与尾插锚定、「刻度」两栏主界面与两态「舷窗」抽屉。
- [x] **[v2.0.0 正式版](https://github.com/shin4/starvessel/releases/tag/v2.0.0)已发布**。[标签 CI](https://github.com/shin4/starvessel/actions/runs/51946034921) 的 6 项检查全部通过。
- [x] **macOS `arm64`** 应用和 DMG 均已使用 Developer ID 签名。DMG 已通过 Apple 公证并附加公证票据，Gatekeeper 和钥匙串访问测试均通过。
- [x] **Windows 11 `x64` 真机验收通过**，覆盖 WebView2 离线安装、中文输入法和 `sv.exe` 进程管理。

## 许可证与贡献

StarVessel 以 [MIT 许可证](LICENSE) 开源；内置的 Geist / Geist Mono 字体遵循 SIL OFL 1.1，许可全文在 [`apps/ui/public/licenses/`](apps/ui/public/licenses)。想参与请先读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请不要开公开 Issue，按 [SECURITY.md](SECURITY.md) 私下报告。
