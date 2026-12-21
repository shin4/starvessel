# 安全策略 · Security Policy

## 报告漏洞 · Reporting a vulnerability

请**不要**为安全问题开公开 Issue。请使用 GitHub 的私密漏洞报告：仓库页 **Security → Report a vulnerability**。

Please do **not** open a public issue for security problems. Use GitHub's private vulnerability reporting instead: **Security → Report a vulnerability** on the repository page.

报告里最好包含：受影响的版本或提交、操作系统、复现步骤，以及你认为的影响范围。请不要附带真实的 API Key 或私有代码。

A useful report includes the affected version or commit, the operating system, steps to reproduce, and the impact you expect. Please do not include real API keys or private code.

## 支持范围 · Supported versions

StarVessel 尚未发布正式版本，目前只对 `main` 分支的最新提交修复安全问题。

StarVessel has not shipped a stable release yet. Security fixes land only on the latest commit of `main`.

## 安全边界 · What the security model does and does not cover

StarVessel v2.0 走「路线 A」：**没有操作系统级沙箱**。下面这些是设计如此，不算漏洞：

StarVessel v2.0 follows "Route A": there is **no OS-level sandbox**. The following are by design and are not vulnerabilities:

- `exec` 工具以当前用户权限运行命令；默认每次执行前都会询问你。<br>The `exec` tool runs commands with your user's privileges; by default it asks before every run.
- 你主动确认或用自己的 `allow` 规则放行的操作。<br>Actions you confirmed yourself or allowed through your own `allow` rules.
- 获准执行的命令、规则和外部 Agent 可按自身配置联网。<br>Authorized commands, rules and external agents can access the network independently.
- 设置页在输入和提交时短暂处理明文密钥，保存成功或关闭后清空输入。<br>Settings handles plaintext keys during entry and submission and clears the input on successful save or close.
- 模型请求默认使用 HTTPS。`localhost` 和回环 IP 可使用 HTTP。仅对私有 IP，可在用户级 `providers.toml` 中为对应服务商设置 `allow_insecure_lan_http = true`，此时请求内容和密钥均为明文。<br>Model requests require HTTPS except on localhost and loopback IPs. For private IPs only, `allow_insecure_lan_http = true` in the user's provider profile permits HTTP, which transmits keys and content in cleartext.
- 继续旧会话时，桌面端显示当前服务商和模型。若上次的服务商 ID 不同或未记录，会在发送相关历史前要求确认。<br>When resuming a conversation, the desktop app shows the active provider and model. It asks before sharing relevant history if the previous provider ID differs or is unknown.
- 你在 `providers.toml` 里配置的模型服务商能看到发给它的提示词、代码与工具结果。<br>The model providers you configured in `providers.toml` see the prompts, code, and tool results sent to them.

下面这些属于我们承诺守住的边界，绕过它们的方法就是漏洞，欢迎报告：

The following are boundaries we commit to hold; a way around any of them is a vulnerability we want to hear about:

- 内置文件工具（`read` / `write` / `edit` / `grep` / `find`）越出已授权的工作区，包括经由软链接。<br>Built-in file tools escaping the authorized workspace, including through symlinks.
- 外部 IPC 连接（UDS / Windows Named Pipe）执行了特权指令：确认审批、修改信任模式、保存规则、读写钥匙串、委派外部 Agent。<br>An external IPC connection (UDS / Windows Named Pipe) performing a privileged command: resolving confirmations, changing the trust mode, saving rules, touching the keychain, or delegating to an external Agent.
- WebView 可回读已保存的 API Key，或密钥明文泄露至日志、会话文件、子进程环境、未授权的目标或传输通道。<br>The WebView can retrieve a stored key, or a key leaks to logs, session files, child process environments, an unauthorized destination or an unauthorized transport.
- 项目内 `.starvessel/` 规则未经哈希确认就自动执行，或获得了 `allow` 权限、覆写了 `providers.toml`。<br>Project `.starvessel/` rules running without hash confirmation, gaining `allow`, or overriding `providers.toml`.
- 任何未经用户配置的出站网络请求（遥测、更新检查、远程资源加载）。<br>Any outbound network request the user did not configure (telemetry, update checks, remote resource loading).
- 中途新增的规则或记忆改写了已冻结的系统前缀。<br>Mid-session rules or notes rewriting the frozen system prefix.

完整的不变量清单见 [AGENTS.md](AGENTS.md) 与 [docs/blueprint.md](docs/blueprint.md)。

The full list of invariants is in [AGENTS.md](AGENTS.md) and [docs/blueprint.md](docs/blueprint.md).
