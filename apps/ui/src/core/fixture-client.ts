/**
 * Rich realistic developer session fixture implementing CoreClient.
 * Used for offline Vite dev, unit tests, and Playwright Chromium/WebKit E2E.
 */
import { getLocale } from '../i18n';
import { assertSafeExternalUrl, type CoreClient, type KeychainStatus } from './client';
import type {
  ConfirmDecision,
  ConfirmRequest,
  ContextSnapshot,
  LoopBeat,
  PeerInfo,
  PeerTrackUpdate,
  Rule,
  SearchHit,
  ServerEvent,
  SessionEntry,
  SessionSummary,
  TrustMode,
  UndoReport,
} from './bindings';

export interface FixtureClientOptions {
  emptyInitial?: boolean;
}

export interface FixtureClientExtras {
  startStreamStress(sessionId: string, tokensPerSec?: number, totalTokens?: number): void;
  stopStreamStress(): void;
  triggerDemoConfirm(sessionId: string, highImpact?: boolean): void;
  triggerLiveDaemonStream(sessionId: string): void;
  triggerHostMismatchError(sessionId: string): void;
  getInitialContext(sessionId: string): ContextSnapshot;
  getInitialBeat(sessionId: string): LoopBeat;
  getInitialPendingConfirm(sessionId: string): ConfirmRequest | null;
}

export type FixtureCoreClient = CoreClient & { fixture: FixtureClientExtras };

/**
 * Demo content in the language that is active when it is read: the seeded session is built
 * once at page load, so it follows the language the page was opened in. Strings that stand in
 * for daemon errors stay Chinese in both languages, exactly as the real daemon reports them.
 */
export function L(zh: string, en: string): string {
  return getLocale() === 'zh' ? zh : en;
}

const defaultModel = { provider: 'deepseek', model: 'deepseek-flash' };

const INITIAL_SESSIONS: SessionSummary[] = [
  {
    id: 'sess_7f3a9c',
    title: L('重构 JWT 刷新逻辑', 'Refactor JWT refresh logic'),
    workspace: '/Users/me/api-srv',
    ...defaultModel,
    trustMode: 'workspace',
    updatedAt: 1766041320,
    jsonlPath: '~/.starvessel/sessions/2026-12-18_7f3a9c.jsonl',
    active: true,
    needsAttention: true,
    branchCount: 2,
  },
  {
    id: 'sess_2b9e41',
    title: L('排查 WebView2 中文输入法候选窗', 'Debug the WebView2 IME candidate window'),
    workspace: '/Users/me/starvessel-v2',
    ...defaultModel,
    trustMode: 'ask',
    updatedAt: 1766039100,
    jsonlPath: '~/.starvessel/sessions/2026-12-18_2b9e41.jsonl',
    branchCount: 1,
  },
  {
    id: 'sess_9d11f0',
    title: L('梳理 Rust Sans-I/O 边界清单', 'Map the Rust Sans-I/O boundary'),
    workspace: null,
    ...defaultModel,
    trustMode: 'ask',
    updatedAt: 1766034200,
    jsonlPath: '~/.starvessel/sessions/2026-12-18_9d11f0.jsonl',
    branchCount: 1,
  },
];

const AUTH_DIFF_PREVIEW = `@@ -84,18 +84,32 @@ pub struct TokenRefresher {
-    lock: Mutex<()>,
+    inflight: Mutex<Option<Arc<Notify>>>,
+    epoch: AtomicU64,
 }
 
 impl TokenRefresher {
     pub async fn refresh_if_expired(&self, now: u64) -> Result<Token, AuthError> {
-        let _guard = self.lock.lock().await;
-        self.fetch_remote_token(now).await
+        // ${L('Singleflight 合并并发刷新，保留既有 AuthError::Expired 错误码', 'Singleflight merges concurrent refreshes and keeps the AuthError::Expired code')}
+        if let Some(waiter) = self.join_inflight() {
+            waiter.notified().await;
+            return self.cached_token_or_err(now);
+        }
+        let res = self.fetch_remote_token(now).await;
+        self.finish_inflight();
+        res
     }
 }`;

const INITIAL_ENTRIES: Record<string, SessionEntry[]> = {
  sess_7f3a9c: [
    {
      v: 1,
      id: 'e_7f3a9c12',
      parent: null,
      ts: 1766041200,
      type: 'session_meta',
      text: L('重构 JWT 刷新逻辑', 'Refactor JWT refresh logic'),
    },
    {
      id: 'e_4b81d0a3',
      parent: 'e_7f3a9c12',
      ts: 1766041205,
      type: 'notes',
      items: [L('不引入新 crate', 'No new crates'), L('保持现有错误码兼容', 'Keep existing error codes compatible')],
    },
    {
      id: 'e_91c20e44',
      parent: 'e_4b81d0a3',
      ts: 1766041210,
      type: 'user',
      ...defaultModel,
      turn_index: 1,
      text: L('排查 src/auth.rs 并发刷新 token 时的竞态并重构，顺便把刷新锁改成单飞 (singleflight) 避免雪崩。', 'Find the race in src/auth.rs when tokens refresh concurrently and refactor it. While you are there, turn the refresh lock into a singleflight so it cannot stampede.'),
    },
    {
      id: 'e_a305f819',
      parent: 'e_91c20e44',
      ts: 1766041226,
      type: 'assistant',
      turn_index: 1,
      thought: {
        summary: L('已核对锁粒度与过期窗口：原 Mutex 仅串行化请求，未合并并发刷新导致重复命中上游鉴权接口。改用单飞通知器且不新增外部依赖。', 'Checked lock granularity and the expiry window: the old Mutex only serialized requests and never merged concurrent refreshes, so the upstream auth endpoint was hit repeatedly. Switching to a singleflight notifier with no new dependency.'),
        opaque: {
          wire: 'openai_chat:deepseek',
          kind: 'reasoning_content',
          payload: '[opaque-encrypted-reasoning-preserved-for-same-wire]',
        },
      },
      text: L(
        `已完成 \`src/auth.rs\` 的并发竞态定位与单飞（singleflight）重构：

1. **根因定位**：原实现使用粗粒度 \`Mutex<()>\` 串行化 \`refresh_if_expired\`，但在释放锁前未检查新签发的过期窗口，导致并发队列中的后续请求重复刷新 token。
2. **改造方案**：仅使用标准库与现有 \`tokio::sync::Notify\` 实现单飞等待队列，**零新增 crate**，并完整保留 \`AuthError::Expired\` / \`AuthError::UpstreamTimeout\` 错误码契约。
3. **验证结果**：触发确定性收尾规则执行 \`cargo check --quiet\`，已通过编译检查。`,
        `Found the concurrency race in \`src/auth.rs\` and refactored it to singleflight:

1. **Root cause**: the old code serialized \`refresh_if_expired\` behind a coarse \`Mutex<()>\` but never re-checked the freshly issued expiry window before releasing the lock, so queued requests refreshed the token again.
2. **Change**: a singleflight wait queue built only on the standard library and the existing \`tokio::sync::Notify\`, with **no new crates**, keeping the \`AuthError::Expired\` / \`AuthError::UpstreamTimeout\` error-code contract intact.
3. **Verification**: the deterministic before-stop rule ran \`cargo check --quiet\`, and it compiled cleanly.`,
      ),
      hook_applied: [
        {
          ruleId: 'rust-cargo-check',
          ruleName: L('Rust 修改后自动运行 cargo check', 'Run cargo check after Rust edits'),
          slot: 'before_stop',
          kind: 'run',
          summary: 'cargo check --quiet',
          exitCode: 0,
          durationMs: 1200,
        },
      ],
      changes: [
        {
          path: 'src/auth.rs',
          added: 42,
          removed: 18,
          source: 'starvessel',
          diffPreview: AUTH_DIFF_PREVIEW,
        },
        {
          path: 'target/debug/deps/',
          added: 0,
          removed: 0,
          source: 'external_exec',
        },
      ],
    },
    {
      id: 'e_c7192b01',
      parent: 'e_a305f819',
      ts: 1766041260,
      type: 'user',
      ...defaultModel,
      turn_index: 2,
      text: L('补齐并发单测并验证错误码兼容。', 'Add the concurrency unit tests and verify error-code compatibility.'),
    },
    {
      id: 'e_d04e662a',
      parent: 'e_c7192b01',
      ts: 1766041275,
      type: 'assistant',
      turn_index: 2,
      thought: {
        summary: L('先读取 tests/auth_test.rs 的现有夹具，再补充 16 并发 singleflight 用例并运行定向单测。', 'Read the existing fixtures in tests/auth_test.rs first, then add a 16-way concurrent singleflight case and run the targeted unit tests.'),
      },
      text: L('我先读取了 `tests/auth_test.rs`（214 行，耗时 `14ms`），准备运行 `cargo test --lib auth` 验证单飞锁与错误码兼容性。', 'I read `tests/auth_test.rs` first (214 lines, `14ms`) and am about to run `cargo test --lib auth` to verify the singleflight lock and error-code compatibility.'),
      hook_applied: [
        {
          ruleId: 'ask-before-config-write',
          ruleName: L('改配置前先问我', 'Ask me before changing config'),
          slot: 'before_tool',
          kind: 'hint',
          summary: L('改配置前先问我（本轮未触及配置文件）', 'Ask me before changing config (no config files touched this turn)'),
        },
      ],
    },
    {
      id: 'e_f82b119c',
      parent: 'e_d04e662a',
      ts: 1766041300,
      type: 'user',
      ...defaultModel,
      turn_index: 3,
      text: L('接口契约确认好了，让 @Codex 按第 3 节方案把支付路由一起重构吧。', 'The API contract is settled. Have @Codex refactor the payment routes too, following the plan in section 3.'),
    },
    {
      id: 'e_9b44a102',
      parent: 'e_f82b119c',
      ts: 1766041318,
      type: 'assistant',
      turn_index: 3,
      text: L('已将第 3 节方案与目录交给 Codex 协同处理（完成后自动扫描改动文件）：', 'Handed the section 3 plan and the folder to Codex (changed files are scanned automatically when it finishes):'),
      peer_track: {
        trackId: 'peer_codex_01',
        peerId: 'codex-cli',
        peerName: 'Codex',
        status: 'needs_confirm',
        elapsedSecs: 36,
        handoffSummary: L('「第 3 节接口设计摘要」 + 目录 ./server/api', '“Section 3 API design summary” + folder ./server/api'),
        handoffDir: './server/api',
        progressText: L('正在修改 routes/payment.ts (已改 2/3 个文件)', 'Editing routes/payment.ts (2 of 3 files changed)'),
        filesTouched: 2,
        filesPlanned: 3,
        pendingConfirmLabel: L('Codex 想运行 npm test 验证改动', 'Codex wants to run npm test to verify its changes'),
        usage: { kind: 'unknown' },
        logs: [
          L('00:02 已建立 codex app-server --stdio 握手（已清洗 STARVESSEL_* 与 BYOK 密钥）', '00:02 codex app-server --stdio handshake established (STARVESSEL_* and BYOK keys scrubbed)'),
          L('00:14 修改 routes/checkout.ts (+28 -11)', '00:14 Edited routes/checkout.ts (+28 -11)'),
          L('00:29 修改 routes/payment.ts (+51 -24)', '00:29 Edited routes/payment.ts (+51 -24)'),
          L('00:36 等待主工作台确认：npm test -- payment', '00:36 Waiting for confirmation on the desk: npm test -- payment'),
        ],
      },
    },
  ],
  sess_2b9e41: [
    {
      v: 1,
      id: 'e_2b9e4100',
      parent: null,
      ts: 1766039000,
      type: 'session_meta',
      text: L('排查 WebView2 中文输入法候选窗', 'Debug the WebView2 IME candidate window'),
    },
    {
      id: 'e_2b9e4101',
      parent: 'e_2b9e4100',
      ts: 1766039020,
      type: 'user',
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      turn_index: 1,
      text: L('检查 Windows 搜狗拼音在无边框窗口下候选窗定位是否漂移。', 'Check whether the Sogou Pinyin candidate window drifts in a frameless window on Windows.'),
    },
    {
      id: 'e_2b9e4102',
      parent: 'e_2b9e4101',
      ts: 1766039060,
      type: 'assistant',
      turn_index: 1,
      text: L(
        `已确认 3 条 M0-1 护栏必须同时满足：

- 主输入框仅使用原生 \`<textarea>\`，绝不引入 \`contenteditable\`。
- Windows 窗口禁用 \`transparent: true\`，保留标准 DWM 边框以稳定搜狗/微软拼音候选窗坐标。
- 组字期（\`isComposing\` / \`keyCode === 229\` / \`50ms\` 防抖）严禁抢焦，待处理确认卡自动降级为输入框上方 40px 暖琥珀轻条。`,
        `Confirmed the three M0-1 guardrails that must all hold:

- The main input uses a native \`<textarea>\` only, never \`contenteditable\`.
- The Windows window disables \`transparent: true\` and keeps the standard DWM frame so the Sogou / Microsoft Pinyin candidate window stays anchored.
- While composing (\`isComposing\` / \`keyCode === 229\` / \`50ms\` debounce) nothing may steal focus; a pending confirmation card drops to a 40px warm amber strip above the input.`,
      ),
    },
  ],
  sess_9d11f0: [
    {
      v: 1,
      id: 'e_9d11f000',
      parent: null,
      ts: 1766034100,
      type: 'session_meta',
      text: L('梳理 Rust Sans-I/O 边界清单', 'Map the Rust Sans-I/O boundary'),
    },
    {
      id: 'e_9d11f001',
      parent: 'e_9d11f000',
      ts: 1766034150,
      type: 'user',
      turn_index: 1,
      text: L('当前没有绑定工作区目录，帮我列一下 sv-core 绝对不能引入的依赖。', 'No workspace folder is bound right now. List the dependencies sv-core must never pull in.'),
    },
    {
      id: 'e_9d11f002',
      parent: 'e_9d11f001',
      ts: 1766034190,
      type: 'assistant',
      turn_index: 1,
      text: L(
        `当前为**纯对话模式**（未绑定本地目录，不暴露本地写与 \`exec\` 工具）。

\`cargo tree -p sv-core\` 硬门禁严禁出现以下 6 项依赖：
- \`tokio\`
- \`reqwest\`
- \`libc\`
- \`windows-sys\`
- \`keyring\`
- \`tauri\`

所有纯同步单测应在 \`1.5s\` 内确定性跑完。`,
        `This is **chat-only mode** (no local folder is bound, so local writes and the \`exec\` tool are not exposed).

The \`cargo tree -p sv-core\` hard gate forbids these 6 dependencies:
- \`tokio\`
- \`reqwest\`
- \`libc\`
- \`windows-sys\`
- \`keyring\`
- \`tauri\`

All pure-sync unit tests should finish deterministically within \`1.5s\`.`,
      ),
    },
  ],
};

const INITIAL_CONTEXT: ContextSnapshot = {
  totalTokens: 24600,
  limitTokens: 128000,
  cachedTokens: 19188,
  cacheHitRatio: 0.78,
  buckets: [
    {
      key: 'system',
      label: L('系统设定', 'System setup'),
      tokens: 800,
      preview: [L('StarVessel v2 不可变内核基础协议（Sticky Prefix 已锁定）', 'StarVessel v2 immutable kernel base protocol (sticky prefix locked)'), L('6 核内置工具声明（read / write / edit / grep / find / exec）', '6 built-in tool declarations (read / write / edit / grep / find / exec)')],
    },
    {
      key: 'rules_and_notes',
      label: L('我的常驻与规则', 'My standing notes and rules'),
      tokens: 700,
      detailCount: 3,
      preview: [L('让 AI 记住：不引入新 crate · 保持现有错误码兼容', 'Have AI remember: No new crates · Keep existing error codes compatible'), L('全局规则：改配置前先问我（调工具前）', 'Global rule: Ask me before changing config (before tool)'), L('项目规则：Rust 修改后自动运行 cargo check（收尾前）', 'Project rule: Run cargo check after Rust edits (before stop)')],
    },
    {
      key: 'files_and_tools',
      label: L('读过的文件与工具', 'Files read and tools'),
      tokens: 5400,
      preview: [L('src/auth.rs (214 行 · +1.9k)', 'src/auth.rs (214 lines · +1.9k)'), L('tests/auth_test.rs (214 行 · 14ms)', 'tests/auth_test.rs (214 lines · 14ms)'), 'cargo check --quiet (exit 0 · 1.2s)'],
    },
    {
      key: 'conversation',
      label: L('对话与执行记录', 'Conversation and run log'),
      tokens: 17700,
      preview: [L('第 01 轮：排查并发刷新竞态并完成 singleflight 改造', 'Turn 01: found the concurrent refresh race and finished the singleflight refactor'), L('第 02 轮：补齐并发单测并等待确认执行 cargo test', 'Turn 02: added concurrency tests, waiting to confirm cargo test'), L('第 03 轮：已派发 @Codex 协同重构支付路由', 'Turn 03: handed the payment route refactor to @Codex')],
    },
  ],
  turnDeltas: [
    { tokensDelta: 1900, label: L('读了 src/auth.rs (214 行)', 'Read src/auth.rs (214 lines)') },
    { tokensDelta: 100, label: L('插话：用 singleflight 锁', 'Steer: use a singleflight lock') },
  ],
};

const INITIAL_BEAT: LoopBeat = {
  turnIndex: 2,
  stepIndex: 2,
  stage: 'check',
  state: 'paused',
  headline: L('准备运行 cargo test --lib auth', 'About to run cargo test --lib auth'),
  rationale: L('刚完成 singleflight 锁改造，运行定向单测验证并发刷新竞态与既有错误码兼容。', 'The singleflight lock refactor just landed; running targeted unit tests to verify the concurrent refresh race and existing error-code compatibility.'),
};

const INITIAL_CONFIRM: ConfirmRequest = {
  id: 'cfm_auth_test_01',
  sessionId: 'sess_7f3a9c',
  toolName: 'exec',
  title: L('exec 命令确认', 'Confirm command'),
  commandOrPath: 'cargo test --lib auth',
  argsJson: JSON.stringify({ command: 'cargo test --lib auth' }, null, 2),
  trustMode: 'workspace',
  reason: L('以当前用户权限运行（无系统沙箱），支持进程树清理与高危命令提醒。', 'Runs with your user privileges (no OS sandbox), with process-tree cleanup and high-impact command reminders.'),
  isHighImpact: false,
  canUpgradeToWorkspace: false,
};

const INITIAL_RULES: Rule[] = [
  {
    id: 'coding-style',
    name: L('编码规范与简洁中文注释', 'Coding conventions and concise comments'),
    slot: 'before_prompt',
    scope: 'global',
    enabled: true,
    actionKind: 'add_context',
    description: L('追加至「我的常驻与规则」桶，不覆写内核基础系统提示。', 'Appended to the “My standing notes and rules” bucket; never overwrites the kernel base system prompt.'),
  },
  {
    id: 'ask-before-push',
    name: L('git push 与改配置前先问我', 'Ask me before git push or config changes'),
    slot: 'before_tool',
    scope: 'global',
    enabled: true,
    actionKind: 'ask',
    description: L('对 git push 及配置文件改动先停下来问你。', 'Stops to ask you before git push and config file changes.'),
  },
  {
    id: 'rust-fmt-after-edit',
    name: L('Rust 保存后检查格式', 'Check formatting after Rust saves'),
    slot: 'after_tool',
    scope: 'project',
    enabled: true,
    actionKind: 'run',
    argv: ['cargo', 'fmt', '--check'],
    modifiedGlob: '**/*.rs',
    timeoutSecs: 30,
    maxTriggersPerRun: 2,
    hashConfirmed: true,
    description: L('已通过项目哈希确认，自动执行静态校验命令。', 'Confirmed by project hash; runs a static check command automatically.'),
  },
  {
    id: 'on-stuck-pivot',
    name: L('连续两次失败先退一步核对日志', 'After two failures in a row, step back and read the logs'),
    slot: 'on_stuck',
    scope: 'global',
    enabled: true,
    actionKind: 'continue_with_hint',
    description: L('单轮最多介入 2 次，防止模型陷入无意义重试。', 'Steps in at most twice per run so the model cannot loop on pointless retries.'),
  },
  {
    id: 'rust-cargo-check',
    name: L('Rust 修改后自动运行 cargo check', 'Run cargo check after Rust edits'),
    slot: 'before_stop',
    scope: 'project',
    enabled: true,
    actionKind: 'run',
    argv: ['cargo', 'check', '--quiet'],
    modifiedGlob: '**/*.rs',
    timeoutSecs: 30,
    maxTriggersPerRun: 2,
    hashConfirmed: true,
    description: L('非零退出时截断 stderr 回喂模型自修，严格限制每轮最多 2 次。', 'On a non-zero exit, truncated stderr is fed back so the model can fix it; strictly capped at 2 per run.'),
  },
];

const INITIAL_PEERS: PeerInfo[] = [
  { id: 'codex-cli', name: 'Codex', driver: 'codex', available: true, version: '0.177.1' },
  { id: 'acp-opencode', name: 'ACP · OpenCode / DSH', driver: 'acp', available: true, version: 'ACP v1' },
];

const STRESS_MARKDOWN_SEGMENTS = [
  L('### 流式渲染压力验证（200 tok/s · 增量块渲染）\n\n', '### Streaming render stress check (200 tok/s · incremental blocks)\n\n'),
  L('正在按 `30ms` 节流窗口模拟高吞吐流式 Markdown 输出，混合中英文排版、等宽代码、表格与安全基线检查。\n\n', 'Simulating high-throughput streaming Markdown on a `30ms` throttle window, mixing prose, monospace code, tables, and security baseline checks.\n\n'),
  L('#### 1. Sans-I/O 确定性状态机片段\n\n', '#### 1. Sans-I/O deterministic state machine excerpt\n\n'),
  '```rust\n',
  'pub fn step(state: LoopState, input: LoopInput) -> (LoopState, Vec<Effect>, Vec<LoopEvent>) {\n',
  '    match (state, input) {\n',
  '        (LoopState::Reasoning, LoopInput::ToolProposed { calls, facts }) => {\n',
  L('            // 严格消费预解析 PathFacts，阻止 symlink 越界\n', '            // Consume the pre-resolved PathFacts strictly; block symlink escapes\n'),
  '            evaluate_before_tool(calls, facts)\n',
  '        }\n',
  '        (s, _) => (s, Vec::new(), Vec::new()),\n',
  '    }\n',
  '}\n',
  '```\n\n',
  L('#### 2. 性能与安全基线对照\n\n', '#### 2. Performance and security baseline\n\n'),
  L('| 检查项 | 目标基线 | 当前策略 |\n', '| Check | Target baseline | Current strategy |\n'),
  '| :--- | :--- | :--- |\n',
  L('| 渲染帧率 | ≥ 60fps（目标 120fps） | 已落定块 `React.memo` + `content-visibility: auto` |\n', '| Frame rate | ≥ 60fps (target 120fps) | Settled blocks use `React.memo` + `content-visibility: auto` |\n'),
  L('| 远程图片 | 严禁静默发起外链请求 | 仅可主动在浏览器中打开 |\n', '| Remote images | Never request external URLs silently | Open in browser only on request |\n'),
  L('| 原始 HTML | 零 XSS 注入风险 | 纯 AST React 渲染，禁用 `dangerouslySetInnerHTML` |\n\n', '| Raw HTML | Zero XSS injection risk | Pure AST React rendering, no `dangerouslySetInnerHTML` |\n\n'),
  L('远程图片拦截验证：![远端架构图](https://cdn.example.invalid/starvessel-leak-probe.png)\n\n', 'Remote image blocking check: ![Remote architecture diagram](https://cdn.example.invalid/starvessel-leak-probe.png)\n\n'),
  L('原始 HTML 拦截验证：<script>window.__xss=true</script><img src="x" onerror="alert(1)" />（以上标签必须作为纯文本安全转义显示）。\n\n', 'Raw HTML blocking check: <script>window.__xss=true</script><img src="x" onerror="alert(1)" /> (these tags must render as safely escaped plain text).\n\n'),
  L('本地受控资源验证：![工作区预览图](docs/preview-card.svg)\n\n', 'Scoped local asset check: ![Workspace preview](docs/preview-card.svg)\n\n'),
  L('收尾说明：本次 200 tok/s 压力流已完成增量块切分，已落定段落不会重复触发语法解析，保持主线程平滑无抖动。\n', 'Wrap-up: this 200 tok/s stress stream has been split into incremental blocks; settled paragraphs are never re-parsed, so the main thread stays smooth.\n'),
];

function randomHex8(): string {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 4; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createFixtureClient(options: FixtureClientOptions = {}): FixtureCoreClient {
  let sessions: SessionSummary[] = options.emptyInitial ? [] : structuredClone(INITIAL_SESSIONS);
  const entriesBySession: Record<string, SessionEntry[]> = options.emptyInitial
    ? {}
    : structuredClone(INITIAL_ENTRIES);
  let rules: Rule[] = structuredClone(INITIAL_RULES);
  const peers: PeerInfo[] = structuredClone(INITIAL_PEERS);
  const listeners = new Map<string, Set<(ev: ServerEvent) => void>>();
  const keychainStore = new Map<string, { hint: string; allowedHost: string }>(
    options.emptyInitial
      ? []
      : [
          ['deepseek', { hint: 'sk-···9f2a (api.deepseek.com)', allowedHost: 'api.deepseek.com' }],
          ['openai', { hint: 'sk-···6f3a (api.openai.com)', allowedHost: 'api.openai.com' }],
          ['anthropic', { hint: 'sk-ant-···4c1e (api.anthropic.com)', allowedHost: 'api.anthropic.com' }],
        ],
  );

  const destination = (id: string) => {
    const row = sessions.find((s) => s.id === id);
    if (!row?.provider) throw new Error('会话已失效');
    return { provider: row.provider, model: row.model };
  };

  let stressTimer: ReturnType<typeof setInterval> | null = null;
  let pendingConfirm: ConfirmRequest | null = options.emptyInitial ? null : structuredClone(INITIAL_CONFIRM);

  const emit = (sessionId: string, ev: ServerEvent) => {
    const subs = listeners.get(sessionId);
    if (!subs) return;
    for (const fn of subs) fn(ev);
  };

  const stopStreamStress = () => {
    if (stressTimer !== null) {
      clearInterval(stressTimer);
      stressTimer = null;
    }
  };

  const startStreamStress = (sessionId: string, tokensPerSec = 200, totalTokens = 640) => {
    stopStreamStress();
    const list = entriesBySession[sessionId] ?? [];
    const last = list[list.length - 1];
    const nextTurn = Math.max(1, ...list.map((e) => e.turn_index ?? 0)) + 1;
    const entryId = `e_${randomHex8()}`;

    const streamEntry: SessionEntry = {
      id: entryId,
      parent: last?.id ?? null,
      ts: Math.floor(Date.now() / 1000),
      type: 'assistant',
      turn_index: nextTurn,
      text: '',
    };
    list.push(streamEntry);
    entriesBySession[sessionId] = list;

    emit(sessionId, {
      kind: 'loop_beat',
      sessionId,
      beat: {
        turnIndex: nextTurn,
        stepIndex: 1,
        stage: 'reason',
        state: 'reasoning',
        headline: L(`流式输出中 (${tokensPerSec} tok/s 压测)`, `Streaming (${tokensPerSec} tok/s stress test)`),
        rationale: L('按 30ms 节流合并推送 StreamDelta，验证增量块渲染与帧率基线。', 'Pushing StreamDelta merged on a 30ms throttle to verify incremental block rendering and the frame-rate baseline.'),
      },
    });

    emit(sessionId, {
      kind: 'delta',
      sessionId,
      delta: { kind: 'entry_added', entry: structuredClone(streamEntry) },
    });

    // Build deterministic markdown corpus long enough for requested token count
    let fullText = STRESS_MARKDOWN_SEGMENTS.join('');
    while (fullText.length < totalTokens * 3) {
      fullText += `\n\n> ${L('增量块', 'Incremental block')} #${Math.floor(fullText.length / 180)}${L('：保持 `400/600` 字重与 `tabular-nums` 对齐，验证长文档滚动帧率稳定。', ': keeps `400/600` weights and `tabular-nums` alignment to verify a stable frame rate while scrolling long documents.')}\n\n${STRESS_MARKDOWN_SEGMENTS[3]}${STRESS_MARKDOWN_SEGMENTS[4]}${STRESS_MARKDOWN_SEGMENTS[8]}${STRESS_MARKDOWN_SEGMENTS[10]}`;
    }

    const tickMs = 30; // Blueprint: 30ms coalesced stream delta
    // Approx 2.5 chars per CJK/mixed token
    const charsPerTick = Math.max(6, Math.round((tokensPerSec * 2.5 * tickMs) / 1000));
    let cursor = 0;
    let emittedTokens = 0;

    stressTimer = setInterval(() => {
      if (cursor >= fullText.length || emittedTokens >= totalTokens) {
        stopStreamStress();
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'stream_done', entryId, tokensGenerated: emittedTokens },
        });
        emit(sessionId, {
          kind: 'loop_beat',
          sessionId,
          beat: {
            turnIndex: nextTurn,
            stepIndex: 2,
            stage: 'next',
            state: 'done',
            headline: L(`压测完成 · 共生成 ${emittedTokens} tokens`, `Stress test done · ${emittedTokens} tokens generated`),
          },
        });
        return;
      }

      const chunk = fullText.slice(cursor, cursor + charsPerTick);
      cursor += charsPerTick;
      emittedTokens += Math.max(1, Math.round(chunk.length / 2.5));
      streamEntry.text = (streamEntry.text ?? '') + chunk;

      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'text_delta', entryId, chunk },
      });
    }, tickMs);
  };

  const triggerDemoConfirm = (sessionId: string, highImpact = false) => {
    const req: ConfirmRequest = highImpact
      ? {
          id: `cfm_${randomHex8()}`,
          sessionId,
          toolName: 'write',
          title: L('配置目录写保护 · 永远需要确认', 'Config folder write guard · always needs confirmation'),
          commandOrPath: '~/.starvessel/rules/auto-check.toml',
          argsJson: JSON.stringify(
            { path: '~/.starvessel/rules/auto-check.toml', mode: 'write' },
            null,
            2,
          ),
          trustMode: 'workspace',
          reason: L('在任何信任模式下（含「信任模式」），写入 ~/.starvessel/ 或 .starvessel/ 均强制确认。', 'In every trust mode (including “Trust mode”), writes to ~/.starvessel/ or .starvessel/ always require confirmation.'),
          isHighImpact: true,
          isConfigWrite: true,
        }
      : {
          ...INITIAL_CONFIRM,
          id: `cfm_${randomHex8()}`,
          sessionId,
        };
    pendingConfirm = req;
    emit(sessionId, { kind: 'confirm_needed', sessionId, req });
    emit(sessionId, {
      kind: 'loop_beat',
      sessionId,
      beat: {
        turnIndex: 2,
        stepIndex: 2,
        stage: 'check',
        state: 'paused',
        headline: L(`等待确认：${req.commandOrPath}`, `Waiting for confirmation: ${req.commandOrPath}`),
        rationale: req.reason,
      },
    });
  };

  return {
    mode: 'fixture',

    onDisconnect: () => () => {},
    async reconnect() {},

    async listSessions() {
      return structuredClone(sessions);
    },

    async createSession(workspace) {
      const id = `sess_${randomHex8().slice(0, 6)}`;
      const title = workspace
        ? L(`新工作台 · ${workspace.split('/').pop() || workspace}`, `New desk · ${workspace.split('/').pop() || workspace}`)
        : L('新建纯对话', 'New chat');
      const summary: SessionSummary = {
        id,
        title,
        workspace,
        ...defaultModel,
        trustMode: 'ask',
        updatedAt: Math.floor(Date.now() / 1000),
        jsonlPath: `~/.starvessel/sessions/2026-12-18_${id.slice(5)}.jsonl`,
        branchCount: 1,
      };
      sessions = [summary, ...sessions];
      entriesBySession[id] = [
        {
          v: 1,
          id: `e_${randomHex8()}`,
          parent: null,
          ts: summary.updatedAt,
          type: 'session_meta',
          text: title,
        },
      ];
      return structuredClone(summary);
    },

    async openSession(sessionId) {
      return structuredClone(entriesBySession[sessionId] ?? []);
    },

    async forkSession(sessionId, fromEntryId) {
      const list = entriesBySession[sessionId] ?? [];
      const forked: SessionEntry = {
        id: `e_${randomHex8()}`,
        parent: fromEntryId,
        ts: Math.floor(Date.now() / 1000),
        type: 'user',
        ...destination(sessionId),
        turn_index: Math.max(1, ...list.map((e) => e.turn_index ?? 0)) + 1,
        text: L('换个思路：改用无锁原子版本号校验，对比 singleflight 方案。', 'Try another approach: use a lock-free atomic version check and compare it with the singleflight plan.'),
        branch_label: L('分支 B · 原子版本号', 'Branch B · atomic version'),
      };
      list.push(forked);
      entriesBySession[sessionId] = list;
      sessions = sessions.map((s) =>
        s.id === sessionId ? { ...s, branchCount: (s.branchCount ?? 1) + 1 } : s,
      );
      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'entry_added', entry: structuredClone(forked) },
      });
      return structuredClone(forked);
    },

    async undoTurn(sessionId, turnEntryId): Promise<UndoReport> {
      const list = entriesBySession[sessionId] ?? [];
      const startIdx = list.findIndex((e) => e.id === turnEntryId);
      if (startIdx >= 0) {
        for (let i = startIdx; i < list.length; i += 1) {
          if (i > startIdx && list[i].type === 'user') break;
          if (list[i].changes) {
            list[i].changes = list[i].changes!.map((c) =>
              c.source === 'starvessel' ? { ...c, reverted: true } : c,
            );
          }
        }
      }
      return {
        restoredFiles: ['src/auth.rs'],
        skippedExternal: ['target/debug/deps/ (exec)', 'routes/payment.ts (Codex)'],
      };
    },

    async searchSessions(query) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const hits: SearchHit[] = [];
      for (const s of sessions) {
        for (const e of entriesBySession[s.id] ?? []) {
          const haystack = `${e.text ?? ''} ${e.summary ?? ''} ${(e.items ?? []).join(' ')}`;
          if (haystack.toLowerCase().includes(q)) {
            hits.push({
              sessionId: s.id,
              sessionTitle: s.title,
              entryId: e.id,
              snippet: haystack.trim().slice(0, 88),
            });
          }
        }
      }
      return hits;
    },

    async deleteSession(sessionId) {
      sessions = sessions.filter((s) => s.id !== sessionId);
      delete entriesBySession[sessionId];
    },

    async listModelOptions() {
      return {
        default: { ...defaultModel },
        providers: [
          { id: 'deepseek', host: 'api.deepseek.com', wire: 'openai_chat' },
          { id: 'openai', host: 'api.openai.com', wire: 'openai_responses' },
          { id: 'anthropic', host: 'api.anthropic.com', wire: 'anthropic_messages' },
          { id: 'google', host: 'generativelanguage.googleapis.com', wire: 'google_genai' },
          { id: 'qwen', host: 'dashscope.aliyuncs.com', wire: 'openai_chat' },
        ],
      };
    },

    async setSessionModel(sessionId, target) {
      const next = target ?? defaultModel;
      const row = sessions.find((s) => s.id === sessionId);
      if (!row || pendingConfirm?.sessionId === sessionId) throw new Error('会话不可切换');
      const key = keychainStore.get(next.provider);
      if (!key) throw new Error('密钥未配置或无法访问钥匙串');
      const provider = (await this.listModelOptions()).providers.find((p) => p.id === next.provider);
      if (provider?.host !== key.allowedHost) throw new Error('模型服务主机或端口已变化，请重新授权');
      Object.assign(row, next);
      return { ...next };
    },

    async sendMessage(sessionId, text, _attachments, expected) {
      const target = destination(sessionId);
      if (expected && (target.model !== expected.model || target.provider !== expected.provider)) {
        throw new Error('模型已变化');
      }
      if (text.includes('__HOST_MISMATCH__')) {
        throw new Error('模型服务主机或端口已变化，请重新授权');
      }
      if (text.includes('__MISSING_KEY__')) {
        throw new Error('密钥未配置或无法访问钥匙串');
      }
      const list = entriesBySession[sessionId] ?? [];
      const last = list[list.length - 1];
      const nextTurn = Math.max(0, ...list.map((e) => e.turn_index ?? 0)) + 1;
      const userEntry: SessionEntry = {
        id: `e_${randomHex8()}`,
        parent: last?.id ?? null,
        ts: Math.floor(Date.now() / 1000),
        type: 'user',
        ...destination(sessionId),
        turn_index: nextTurn,
        text,
      };
      list.push(userEntry);
      entriesBySession[sessionId] = list;
      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'entry_added', entry: structuredClone(userEntry) },
      });

      const assistantId = `e_${randomHex8()}`;

      emit(sessionId, {
        kind: 'loop_beat',
        sessionId,
        beat: {
          turnIndex: nextTurn,
          stepIndex: 1,
          stage: 'reason',
          state: 'reasoning',
          headline: L('正在结合 4 桶上下文推理回复', 'Reasoning over the 4 context buckets'),
          rationale: L(`收到你的指令：「${text.slice(0, 28)}」`, `Got your instruction: “${text.slice(0, 28)}”`),
        },
      });

      // Mirror real sv-daemon ordering: stream thought_delta & text_delta BEFORE durable entry_added
      const thoughtChunk = L(
        `先核对当前会话上下文与约束，再回复「${text.slice(0, 18)}」。`,
        `Check the session context and constraints first, then reply to “${text.slice(0, 18)}”.`,
      );
      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'thought_delta', entryId: assistantId, chunk: thoughtChunk },
      });

      const reply = L(
        `已收到你的输入：「${text}」。\n\n当前处于 **Fixture 离线工作台模式**，已按 4 桶上下文策略（Sticky Prefix 命中率 \`78%\`）完成本轮模拟流式回复。如需检验高吞吐流式 Markdown 与 FPS 基线，可在左下角打开 **M0-1 验证台** 启动 \`200 tok/s\` 压测。`,
        `Got your input: “${text}”.\n\nThis is the **offline fixture desk**: the simulated streaming reply for this turn follows the 4-bucket context strategy (sticky prefix hit rate \`78%\`). To check high-throughput streaming Markdown and the FPS baseline, open the **M0-1 verification bench** at the bottom left and start the \`200 tok/s\` stress test.`,
      );
      let idx = 0;
      const timer = setInterval(() => {
        if (idx >= reply.length) {
          clearInterval(timer);
          const committed: SessionEntry = {
            id: assistantId,
            parent: userEntry.id,
            ts: Math.floor(Date.now() / 1000),
            type: 'assistant',
            turn_index: nextTurn,
            thought: { summary: thoughtChunk },
            text: reply,
          };
          list.push(committed);
          emit(sessionId, {
            kind: 'delta',
            sessionId,
            delta: { kind: 'entry_added', entry: structuredClone(committed) },
          });
          emit(sessionId, {
            kind: 'delta',
            sessionId,
            delta: { kind: 'stream_done', entryId: assistantId, tokensGenerated: Math.round(reply.length / 2) },
          });
          emit(sessionId, {
            kind: 'loop_beat',
            sessionId,
            beat: {
              turnIndex: nextTurn,
              stepIndex: 2,
              stage: 'next',
              state: 'done',
              headline: L('本轮已完成', 'Turn complete'),
            },
          });
          return;
        }
        const chunk = reply.slice(idx, idx + 14);
        idx += 14;
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'text_delta', entryId: assistantId, chunk },
        });
      }, 30);
    },

    async steer(sessionId, text) {
      const list = entriesBySession[sessionId] ?? [];
      const last = list[list.length - 1];
      const steerEntry: SessionEntry = {
        id: `e_${randomHex8()}`,
        parent: last?.id ?? null,
        ts: Math.floor(Date.now() / 1000),
        type: 'steer',
        turn_index: last?.turn_index,
        text,
      };
      list.push(steerEntry);
      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'entry_added', entry: structuredClone(steerEntry) },
      });
    },

    async followUp(sessionId, text) {
      const list = entriesBySession[sessionId] ?? [];
      const last = list[list.length - 1];
      const entry: SessionEntry = {
        id: `e_${randomHex8()}`,
        parent: last?.id ?? null,
        ts: Math.floor(Date.now() / 1000),
        type: 'follow_up',
        turn_index: last?.turn_index,
        text,
      };
      list.push(entry);
      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'entry_added', entry: structuredClone(entry) },
      });
    },

    async setNotes(sessionId, notes) {
      const list = entriesBySession[sessionId] ?? [];
      const notesEntry = list.find((e) => e.type === 'notes');
      if (notesEntry) {
        notesEntry.items = [...notes];
      } else {
        list.splice(1, 0, {
          id: `e_${randomHex8()}`,
          parent: list[0]?.id ?? null,
          ts: Math.floor(Date.now() / 1000),
          type: 'notes',
          items: [...notes],
        });
      }
    },

    async cancelRun(sessionId) {
      stopStreamStress();
      emit(sessionId, {
        kind: 'loop_beat',
        sessionId,
        beat: {
          turnIndex: 2,
          stepIndex: 2,
          stage: 'next',
          state: 'done',
          headline: L('已优雅停止当前回合', 'Stopped the current turn gracefully'),
          rationale: '已取消',
        },
      });
    },

    async resolveConfirm(id, decision: ConfirmDecision) {
      const current = pendingConfirm;
      const sessionId = current?.sessionId ?? 'sess_7f3a9c';

      // Mirror real sv-daemon `executor.rs:452-466` validation on EditAndApprove
      if (decision.kind === 'edit_and_approve') {
        if (current && (current.toolName === 'rule' || current.toolName.includes(':'))) {
          throw new Error('配置或参数无效：外部协同或规则确认不支持改参');
        }
        let parsed: Record<string, unknown>;
        try {
          const val: unknown = JSON.parse(decision.editedArgsJson);
          if (!val || typeof val !== 'object' || Array.isArray(val)) {
            throw new Error('not object');
          }
          parsed = val as Record<string, unknown>;
        } catch {
          throw new Error('配置或参数无效：请输入合法的 JSON 对象');
        }
        const tool = current?.toolName ?? 'exec';
        const targetField = tool === 'exec' ? parsed.command : parsed.path;
        if (tool !== 'grep' && tool !== 'find' && (typeof targetField !== 'string' || !targetField.trim())) {
          throw new Error(
            tool === 'exec'
              ? '配置或参数无效：exec 参数必须包含非空 "command" 字符串'
              : '配置或参数无效：文件工具参数必须包含非空 "path" 字符串',
          );
        }
      }

      pendingConfirm = null;
      sessions = sessions.map((s) => s.id === sessionId ? { ...s, active: false, needsAttention: false } : s);
      if (decision.kind === 'approve' || decision.kind === 'edit_and_approve') {
        if (decision.kind === 'approve' && decision.upgradeTrustMode) {
          sessions = sessions.map((s) =>
            s.id === sessionId ? { ...s, trustMode: decision.upgradeTrustMode! } : s,
          );
        }
        const list = entriesBySession[sessionId] ?? [];
        const toolEntry: SessionEntry = {
          id: `e_${randomHex8()}`,
          parent: list[list.length - 1]?.id ?? null,
          ts: Math.floor(Date.now() / 1000),
          type: 'tool_result',
          turn_index: 2,
          tool_name: current?.toolName ?? 'exec',
          ok: true,
          summary:
            decision.kind === 'edit_and_approve'
              ? L('已按改参后命令完成校验并执行通过（8 passed, 0 failed）', 'Re-validated the edited command and ran it (8 passed, 0 failed)')
              : L('cargo test --lib auth 运行通过（8 passed, 0 failed）', 'cargo test --lib auth passed (8 passed, 0 failed)'),
          duration_ms: 910,
        };
        list.push(toolEntry);
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'entry_added', entry: structuredClone(toolEntry) },
        });
        emit(sessionId, {
          kind: 'loop_beat',
          sessionId,
          beat: {
            turnIndex: 2,
            stepIndex: 3,
            stage: 'next',
            state: 'done',
            headline: L(`已放行并执行完成 (${id})`, `Approved and finished (${id})`),
          },
        });
      } else {
        emit(sessionId, {
          kind: 'loop_beat',
          sessionId,
          beat: {
            turnIndex: 2,
            stepIndex: 3,
            stage: 'next',
            state: 'done',
            headline: decision.kind === 'skip' ? L(`已跳过：${decision.reason || '用户取消'}`, `Skipped: ${decision.reason || 'cancelled by user'}`) : L('已停止当前操作', 'Stopped the current action'),
            rationale: decision.kind === 'cancel' ? '已取消' : undefined,
          },
        });
      }
    },

    async setTrustMode(sessionId, mode: TrustMode) {
      sessions = sessions.map((s) => (s.id === sessionId ? { ...s, trustMode: mode } : s));
    },

    async subscribe(sessionId, _afterEntryId, onEvent) {
      let set = listeners.get(sessionId);
      if (!set) {
        set = new Set();
        listeners.set(sessionId, set);
      }
      set.add(onEvent);
      return () => {
        set?.delete(onEvent);
      };
    },

    async listRules() {
      return structuredClone(rules);
    },

    async saveRule(rule) {
      const idx = rules.findIndex((r) => r.id === rule.id);
      if (idx >= 0) {
        rules[idx] = structuredClone(rule);
      } else {
        rules = [...rules, structuredClone(rule)];
      }
    },

    async listPeers() {
      return structuredClone(peers);
    },

    async delegatePeer(sessionId, peerId, task) {
      const peer = peers.find((p) => p.id === peerId);
      const update: PeerTrackUpdate = {
        trackId: `peer_${randomHex8()}`,
        peerId,
        peerName: peer?.name ?? peerId,
        status: 'running',
        elapsedSecs: 1,
        handoffSummary: task,
        handoffDir: './',
        progressText: L('正在建立开放协议握手并交接上下文...', 'Opening the protocol handshake and handing off context...'),
        filesTouched: 0,
        filesPlanned: 2,
        usage: { kind: 'unknown' },
        logs: [L('00:01 已通过父子 --stdio 通道授权派发外部协作者（已清洗 BYOK 密钥）', '00:01 External agent dispatched over the parent-child --stdio channel (BYOK keys scrubbed)')],
      };
      emit(sessionId, { kind: 'peer_track', sessionId, update });
    },

    host: {
      async pickFolder() {
        return '/Users/me/starvessel-sandbox-demo';
      },
      async openExternal(httpOrHttpsUrl) {
        const safe = assertSafeExternalUrl(httpOrHttpsUrl);
        if (typeof window !== 'undefined' && window.open) {
          window.open(safe, '_blank', 'noopener,noreferrer');
        }
      },
      async revealPath(_path) {
        // Fixture no-op; UI displays subtle toast feedback
      },
      assetUrl(localPath) {
        // Simulate sv-asset:// canonical scope enforcement in offline dev/Playwright
        const normalized = localPath.replace(/\\/g, '/');
        if (
          normalized.includes('..') ||
          normalized.startsWith('/etc/') ||
          normalized.startsWith('/Users/') ||
          normalized.startsWith('~')
        ) {
          return `sv-asset://blocked-out-of-scope/${encodeURIComponent(normalized)}`;
        }
        return `https://sv-asset.localhost/${encodeURIComponent(normalized)}`;
      },
      keychain: {
        async status(provider): Promise<KeychainStatus> {
          const item = keychainStore.get(provider);
          return item ? { configured: true, hint: item.hint } : { configured: false };
        },
        async set(provider, apiKey, allowedHost) {
          const tail = apiKey.slice(-4) || '****';
          keychainStore.set(provider, {
            hint: `sk-···${tail} (${allowedHost})`,
            allowedHost,
          });
        },
        async delete(provider) {
          keychainStore.delete(provider);
        },
      },
    },

    fixture: {
      startStreamStress,
      stopStreamStress,
      triggerDemoConfirm,
      triggerLiveDaemonStream: (sessionId) => {
        const entryId = `e_${randomHex8()}`;
        emit(sessionId, {
          kind: 'loop_beat',
          sessionId,
          beat: {
            turnIndex: 4,
            stepIndex: 1,
            stage: 'reason',
            state: 'reasoning',
            headline: L('实时活流推送中', 'Live stream in progress'),
          },
        });
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'thought_delta', entryId, chunk: L('正在核对实时流式思考片段…', 'Checking the live streamed thinking chunk…') },
        });
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'text_delta', entryId, chunk: L('实时活流正文片段，', 'A live streamed text chunk, ') },
        });
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'text_delta', entryId, chunk: L('随后落盘提交且不重复。', 'then committed to disk without duplication.') },
        });
      },
      triggerHostMismatchError: (sessionId) => {
        emit(sessionId, {
          kind: 'loop_beat',
          sessionId,
          beat: {
            turnIndex: 4,
            stepIndex: 0,
            stage: 'next',
            state: 'done',
            headline: L('运行失败', 'Run failed'),
            rationale: '模型服务主机或端口已变化，请重新授权',
          },
        });
      },
      getInitialContext: () => structuredClone(INITIAL_CONTEXT),
      getInitialBeat: (sessionId) =>
        sessionId === 'sess_7f3a9c' && pendingConfirm
          ? structuredClone(INITIAL_BEAT)
          : {
              turnIndex: 1,
              stepIndex: 1,
              stage: 'next',
              state: 'done',
              headline: L('空闲就绪', 'Idle and ready'),
              rationale: L('随时输入指令，或按 ⌘. 查看上下文与循环轨迹。', 'Type an instruction any time, or press ⌘. to see the context and the loop.'),
            },
      getInitialPendingConfirm: (sessionId) =>
        sessionId === 'sess_7f3a9c' ? structuredClone(pendingConfirm) : null,
    },
  };
}
