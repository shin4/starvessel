# 参与贡献 · Contributing

感谢你愿意花时间。StarVessel 的目标是「最容易理解的 Agent Harness」，所以我们宁可少做，也要保持小而清楚。动手之前请先读这两份：

Thanks for taking the time. StarVessel aims to be the easiest Agent Harness to understand, so it would rather do less and stay small and clear. Please read these two first:

- [AGENTS.md](AGENTS.md)：产品定位、Crate 边界与不可妥协的安全不变量。<br>Product positioning, crate boundaries, and the non-negotiable safety invariants.
- [docs/blueprint.md](docs/blueprint.md)：完整设计（中文）。<br>The full design, written in Chinese.

## 提交之前 · Before you open a pull request

**先开 Issue 聊一下**。较大的改动、新功能或新依赖请先开 Issue 说明动机；下面这些明确不在 v2.x 范围内，相关 PR 不会合并：云端执行与同步、遥测或任何未经用户配置的出站请求、内嵌脚本虚拟机、官方厂商 LLM SDK、无人值守的超长程自主任务。

**Open an issue first.** For larger changes, new features, or new dependencies, describe the motivation in an issue. These are explicit v2.x non-goals and pull requests for them will not be merged: cloud execution or sync, telemetry or any outbound request the user did not configure, embedded script VMs, official vendor LLM SDKs, and unattended ultra-long-horizon autonomous tasks.

**保持小**。`sv-core` 有 2,200 行的硬预算，往里加代码需要同时删掉等量的代码；I/O 与异步逻辑属于 `sv-runtime` / `sv-daemon`。

**Keep it small.** `sv-core` has a hard 2,200-line budget: adding code there means removing as much. I/O and async concerns belong in `sv-runtime` / `sv-daemon`.

**跑一遍 CI 跑的东西**。需要 Rust `stable`、Node.js `>= 22.13`、`pnpm@11.21.0`：

**Run what CI runs.** You need Rust `stable`, Node.js `>= 22.13`, and `pnpm@11.21.0`:

用 Bash 执行下面的命令（Windows 使用 Git Bash）。原生依赖见 [快速开始](README.md#快速开始)。<br>Run these commands in Bash (Git Bash on Windows). See [Quick start](README.en.md#quick-start) for platform prerequisites.

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked
cargo test --workspace --locked m0_5 -- --nocapture
bash scripts/check-invariants.sh

pnpm install --frozen-lockfile
pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
pnpm --filter @starvessel/ui exec playwright install chromium webkit
pnpm run test:e2e
cargo build --locked -p sv-daemon --bin sv
pnpm run check:desktop && SV_REQUIRE_REAL_DAEMON=1 pnpm run test:desktop
```

## CI 平台选择 · CI platforms

普通代码 PR 在 Linux 和 Windows 上检查。Linux 跑 Chromium 和 WebKit，Windows 跑原生桌面和进程树测试。桌面壳、钥匙串、运行时、守护进程、打包和 CI 等敏感改动还要通过 macOS 检查。纯文档变更只跑密钥扫描。具体路径见 [CI 配置](.github/workflows/ci.yml)。

Code PRs run on Linux and Windows. Linux runs Chromium and WebKit. Windows covers the native shell and process tree. Changes to native code, credentials, the runtime, daemon, packaging or CI also run macOS checks. Documentation-only changes run the secrets scan. See the [CI workflow](.github/workflows/ci.yml) for the path filters.

本地 Mac 提交前仍跑完整检查。`main` 的代码推送、`v*` 标签和手动触发都跑三平台。发布前须确认候选提交的完整 CI 通过，并完成真机验收。

Run the full checks locally on a Mac before submitting. Code pushes to `main`, `v*` tags and manual runs cover all three platforms. Before publishing, verify the full CI run for the release commit and the hardware checks.

## 几条硬规矩 · A few hard rules

- `m0_5` 安全测试不能删除、跳过或放宽。<br>The `m0_5` security tests must never be removed, skipped, or weakened.
- `apps/ui/src/core/bindings.ts` 是生成文件，不要手改；改了 `sv-types` 之后运行 `bash scripts/export-bindings.sh`。<br>`apps/ui/src/core/bindings.ts` is generated; never hand-edit it. Run `bash scripts/export-bindings.sh` after changing `sv-types`.
- 除 `apps/ui/src/core/tauri-bridge.ts` 外，UI 代码不得导入 `@tauri-apps/*`。<br>No UI file other than `apps/ui/src/core/tauri-bridge.ts` may import `@tauri-apps/*`.
- 界面文案写在 `apps/ui/src/i18n/`，中文（`zh/`）与英文（`en/`）同时修改，两种语言都要简洁清楚；视觉遵循「刻度」规范（发丝线、零阴影、朱红只表示「在等你」）。<br>User-facing strings live in `apps/ui/src/i18n/`; change Chinese (`zh/`) and English (`en/`) together and keep both concise and clear. Visuals follow the 「刻度」 spec (hairlines, zero shadows, vermilion means only "waiting on you").
- 关于输入法、签名、WebView 渲染或安装包的结论，必须来自真实的 macOS 14+ / Windows 11 硬件。<br>Claims about IME behavior, signing, WebView rendering, or installers must come from real macOS 14+ / Windows 11 hardware.
- 不要提交 API Key 或本地草稿；测试里的 IP 使用 RFC 5737 文档地址（`192.0.2.0/24`）。<br>Never commit API keys or local scratch files; test IPs use RFC 5737 documentation addresses (`192.0.2.0/24`).
- 改了契约、Crate 边界或界面，请同步 `docs/blueprint.md`、`docs/architecture.html` 与三份 README（`README.md` / `README.en.md` / `README.ja.md`）。<br>When a contract, crate boundary, or the visible UI changes, update `docs/blueprint.md`, `docs/architecture.html`, and all three READMEs.

## 安全问题 · Security issues

请不要开公开 Issue，按 [SECURITY.md](SECURITY.md) 私下报告。

Please do not open a public issue; report privately as described in [SECURITY.md](SECURITY.md).

## 许可 · License

提交贡献即表示你同意以 [MIT 许可证](LICENSE) 授权你的贡献。

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
