# StarVessel v2 Windows 双轨打包指南（M4 发布底座）

StarVessel v2 在 **Windows 11 (`x64`)** 上采用双轨 NSIS 安装包策略（`arm64` 列为实验性，v2.1 正式认证），确保普通开发者获得轻盈体积、同时中国区与离线政企环境零网络即装即用：

| 发行轨 | Overlay 配置 | WebView2 模式 | 目标体积 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **标准版 (`standard`)** | `packaging/windows/tauri.standard.conf.json` | `embedBootstrapper` (`silent: true`) | **~15–25 MB** | 常规 Windows 11 环境（复用系统预装 WebView2，仅内嵌 ~1.8 MB 引导程序） |
| **中国区 / 离线一体包 (`offline`)** | `packaging/windows/tauri.offline.conf.json` | `offlineInstaller` (`silent: true`) | **~140–170 MB** | 断网虚拟机、政企内网、无外网或 WebView2 下载受限环境（内嵌 ~127 MB Evergreen Standalone WebView2 安装器） |

## 1. 兄弟守护进程 `sv.exe` 打包约定

`apps/desktop-tauri/src-tauri/src/daemon.rs` 在 Release 模式下直接从 `starvessel-desktop.exe` 同级目录启动 `sv.exe daemon --stdio`（携带 `CREATE_NO_WINDOW` 标志）。

两个 Overlay 配置均声明：

```json
"externalBin": ["../../../target/tauri-sidecar/sv"]
```

`scripts/package-windows.ps1` 会先编译 Release 版 `sv.exe` 并拷贝至 `target/tauri-sidecar/sv-<target-triple>.exe`，Tauri v2 Bundler 在打包 NSIS 时会自动剥离 target triple 后缀，将其安装为与 `starvessel-desktop.exe` 同级的 `sv.exe`。

## 2. 本地或 CI 执行构建

前置依赖：Windows 11 (`x64`)、Rust stable (`x86_64-pc-windows-msvc`)、MSVC Build Tools、Node.js 22+、`pnpm`。

```powershell
# 同时构建标准版与离线版（输出至 dist\windows\ + SHA256SUMS.txt）
pwsh -File scripts/package-windows.ps1 -Track both -Arch x64

# 仅构建标准版（~15-25 MB）
pwsh -File scripts/package-windows.ps1 -Track standard -Arch x64

# 仅构建中国区/政企离线一体包（~140-170 MB）
pwsh -File scripts/package-windows.ps1 -Track offline -Arch x64
```

可选代码签名：在运行构建前设置证书环境变量或通过 Tauri `bundle.windows.certificateThumbprint` / `signCommand` 调用 `signtool.exe`（SHA-256 + RFC 3161 时间戳）。

## 3. 断网 Windows 11 虚拟机验收清单（M0-1 / M4）

1. **离线安装验证**：准备已断网且未预装（或已移除）WebView2 的 Windows 11 `x64` 虚拟机，运行 `StarVessel-<ver>-win-x64-offline-webview2-setup.exe`，确认全程零网络请求完成安装。
2. **启动与安全边界**：启动后核对安装目录内同时存在 `starvessel-desktop.exe` 与 `sv.exe`；核对 `https://sv-asset.localhost` 严格限域至已授权工作区与 `.blobs/`，远程图片默认显示「点击加载远程图片」。
3. **中文 IME 与窗口工艺**：在**微软拼音**与**搜狗输入法**下测试主输入框 `<textarea>` 组字无候选窗漂移、无吞字，组字期间确认卡正确降级为 40px 暖琥珀轻条；窗口采用标准 DWM 边框（`transparent: false`）。
4. **原生安全与进程门禁**：在 Windows 真机或 GitHub Actions `windows-latest` 运行 `cargo test --workspace m0_5` 与 `cargo test -p sv-runtime --test process`，验证 Named Pipe SDDL `ERROR_ACCESS_DENIED` 与 Job Object (`KILL_ON_JOB_CLOSE`) 零残留。
