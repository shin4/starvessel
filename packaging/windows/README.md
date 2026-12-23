# StarVessel v2 Windows 双轨打包指南（M4 发布底座）

StarVessel v2 在 **Windows 11 (`x64`)** 上采用双轨 NSIS 安装包策略（`arm64` 列为实验性，v2.1 正式认证），确保普通开发者获得轻盈体积、同时中国区与离线政企环境零网络即装即用：

| 发行轨 | Overlay 配置 | WebView2 模式 | 体积 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **标准版 (`standard`)** | `packaging/windows/tauri.standard.conf.json` | `embedBootstrapper` (`silent: true`) | **~7 MB**（实测） | 常规 Windows 11 环境（复用系统预装 WebView2，仅内嵌 ~1.8 MB 引导程序） |
| **中国区 / 离线一体包 (`offline`)** | `packaging/windows/tauri.offline.conf.json` | `offlineInstaller` (`silent: true`) | **~290 MB**（实测） | 断网虚拟机、政企内网、无外网或 WebView2 下载受限环境（内嵌 ~280 MB Evergreen Standalone WebView2 安装器） |

## 1. 兄弟守护进程 `sv.exe` 打包约定

`apps/desktop-tauri/src-tauri/src/daemon.rs` 在 Release 模式下直接从 `starvessel-desktop.exe` 同级目录启动 `sv.exe daemon --stdio`（携带 `CREATE_NO_WINDOW` 标志）。

两个 Overlay 配置均声明：

```json
"externalBin": ["../../../target/tauri-sidecar/sv"]
```

`scripts/package-windows.ps1` 会先编译 Release 版 `sv.exe` 并拷贝至 `target/tauri-sidecar/sv-<target-triple>.exe`，Tauri v2 Bundler 在打包 NSIS 时会自动剥离 target triple 后缀，将其安装为与 `starvessel-desktop.exe` 同级的 `sv.exe`。

## 2. 本地或 CI 执行构建

前置依赖：Windows 11 (`x64`)、Rust stable (`x86_64-pc-windows-msvc`)、MSVC C++ Build Tools、Windows SDK、WebView2、PowerShell 7、Node.js 22.13+、`pnpm@11.21.0`。

```powershell
# 同时构建标准版与离线版（输出至 dist\windows\ + SHA256SUMS.txt）
pwsh -File scripts/package-windows.ps1 -Track both -Arch x64

# 仅构建标准版（实测 ~7 MB）
pwsh -File scripts/package-windows.ps1 -Track standard -Arch x64

# 仅构建中国区/政企离线一体包（实测 ~290 MB）
pwsh -File scripts/package-windows.ps1 -Track offline -Arch x64
```

可选代码签名：在运行构建前设置证书环境变量或通过 Tauri `bundle.windows.certificateThumbprint` / `signCommand` 调用 `signtool.exe`（SHA-256 + RFC 3161 时间戳）。

## 3. 断网 Windows 11 虚拟机验收清单（M0-1 / M4）

1. **离线安装验证**：准备已断网且未预装（或已移除）WebView2 的 Windows 11 `x64` 虚拟机，运行 `StarVessel-<ver>-win-x64-offline-webview2-setup.exe`，确认全程零网络请求完成安装。
2. **启动与安全边界**。确认安装目录中有 `starvessel-desktop.exe` 和 `sv.exe`，正式版没有技术验证入口或测试写入按钮。Markdown 本地图片仅在点击时定位到授权工作区或当前会话 `.blobs/` 中的文件，越界路径拒绝定位。远程图片仅在主动点击后交由外部浏览器打开。
3. **中文 IME 与窗口工艺**：在**微软拼音**与**搜狗输入法**下测试主输入框 `<textarea>` 组字无候选窗漂移、无吞字，组字期间确认卡正确降级为 40px 暖琥珀轻条；窗口采用标准 DWM 边框（`transparent: false`）。
4. **原生安全与进程门禁**：在 Windows 真机或 GitHub Actions `windows-latest` 运行 `cargo test --workspace m0_5` 与 `cargo test -p sv-runtime --test process`，验证 Named Pipe SDDL `ERROR_ACCESS_DENIED` 与 Job Object (`KILL_ON_JOB_CLOSE`) 零残留。

## 4. Release 下载说明（发布时粘贴进 GitHub Release 正文）

```markdown
### Windows 11 x64 选哪个安装包？ · Which Windows installer?

- **`StarVessel-<ver>-win-x64-setup.exe`（约 7 MB，推荐）**：适合绝大多数电脑。Windows 11 自带 WebView2，缺失时安装程序会联网自动补装。
  Recommended for almost everyone. Windows 11 ships with WebView2; if it is missing, the installer fetches it over the network.
- **`StarVessel-<ver>-win-x64-offline-webview2-setup.exe`（约 290 MB）**：仅当电脑既没有 WebView2、安装时又连不上微软下载服务器时使用，例如断网电脑、政企内网、精简或禁用了 WebView2 的系统镜像。内置完整 WebView2 运行时，安装全程不联网。
  Only for machines that have no WebView2 and cannot reach Microsoft's download servers during installation (offline machines, corporate intranets, trimmed images with WebView2 removed or disabled). Bundles the full WebView2 runtime and installs without any network access.

两个安装包目前都未签名，SmartScreen 可能发出警告。请先核实构建来源和提交，再用 PowerShell 的 `Get-FileHash -Algorithm SHA256 <安装包路径>` 与可信构建的 `SHA256SUMS.txt` 核对。来源不明或校验失败时请勿运行。
Both installers are unsigned and may trigger a SmartScreen warning. Verify the build source and commit, then compare `Get-FileHash -Algorithm SHA256 <installer-path>` in PowerShell with the trusted build’s `SHA256SUMS.txt`. Do not run the installer if its origin is unclear or the checksum differs.
```
