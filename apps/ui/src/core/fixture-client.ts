/**
 * Rich realistic developer session fixture implementing CoreClient.
 * Used for offline Vite dev, unit tests, and Playwright Chromium/WebKit E2E.
 */
import { emptySession, indexTurns, sessionReducer } from './stream-reducer';
import { inspectEndpoint } from './provider-endpoint';
import { getLocale } from '../i18n';
import { assertSafeExternalUrl, type CoreClient, type KeychainStatus } from './client';
import type {
  ConfirmDecision,
  ConfirmRequest,
  EntryContext,
  LoopBeat,
  ModelProvider,
  Rule,
  SearchHit,
  ServerEvent,
  StreamDelta,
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
}

export type FixtureCoreClient = CoreClient & { mode: 'fixture'; fixture: FixtureClientExtras };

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
    trustMode: 'ask',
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

function measurement(files: number, conversation: number, cached: number, out: number) {
  const context: EntryContext = {
    buckets: [800, 700, files, conversation], cached_tokens: cached, limit_tokens: 128000,
    system_preview: L('在授权工作区内检查代码并验证修改。', 'Inspect code and verify edits in the authorized workspace.'),
    rules_preview: [L('不引入新 crate', 'No new crates'), L('保持现有错误码兼容', 'Keep existing error codes compatible')],
  };
  return { context, usage: { in: context.buckets.reduce((sum, n) => sum + n), out, cached_read: cached } };
}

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
      ...measurement(0, 10600, 0, 630),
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
          argv: ['cargo', 'check', '--quiet'],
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
      id: 'e_73cf511a',
      parent: 'e_c7192b01',
      ts: 1766041268,
      type: 'assistant',
      turn_index: 2,
      ...measurement(0, 15100, 10240, 72),
      thought: {
        summary: L('用 16 个并发请求检查刷新是否只触发一次，再核对返回的错误码。', 'Check that 16 concurrent requests trigger just one refresh, then verify the error code.'),
      },
      tool_calls: [{ id: 'concurrency', name: 'exec', args: { command: 'cargo test --lib auth::concurrent' } }],
    },
    {
      id: 'e_5b0186aa',
      parent: 'e_73cf511a',
      ts: 1766041270,
      type: 'tool_result',
      call_id: 'concurrency', tool_name: 'exec', ok: true, skipped: false, duration_ms: 850,
      summary: L('并发用例通过', 'Concurrency test passed'),
      output: 'test auth::concurrent ... ok\ntest result: ok. 1 passed; 0 failed',
    },
    {
      id: 'e_d04e662a',
      parent: 'e_5b0186aa',
      ts: 1766041275,
      type: 'assistant',
      turn_index: 2,
      ...measurement(3500, 15900, 15360, 96),
      text: L('并发测试通过。16 个请求只触发一次刷新，已有错误码保持不变。', 'The concurrency test passed. All 16 requests shared one refresh and kept the existing error codes.'),
    },
    {
      id: 'e_f82b119c',
      parent: 'e_d04e662a',
      ts: 1766041300,
      type: 'user',
      ...defaultModel,
      turn_index: 3,
      text: L('再检查一下刷新失败时，等待的请求会收到什么？', 'What happens to the waiting requests if the refresh fails?'),
    },
    {
      id: 'e_6d748c01',
      parent: 'e_f82b119c',
      ts: 1766041304,
      type: 'assistant',
      turn_index: 3,
      ...measurement(3500, 17600, 16384, 60),
      tool_calls: [{ id: 'read-tests', name: 'read', args: { path: 'tests/auth_test.rs' } }],
    },
    {
      id: 'e_5849bb06',
      parent: 'e_6d748c01',
      ts: 1766041305,
      type: 'tool_result',
      call_id: 'read-tests', tool_name: 'read', ok: true, skipped: false, duration_ms: 14,
      summary: L('读取 tests/auth_test.rs', 'Read tests/auth_test.rs'),
      output: 'async fn refresh_timeout() {\n    let results = refresh_concurrently(16).await;\n    assert!(results.iter().all(|r| matches!(r, Err(AuthError::Expired))));\n}',
    },
    {
      id: 'e_9b44a102',
      parent: 'e_5849bb06',
      ts: 1766041318,
      type: 'assistant',
      turn_index: 3,
      ...measurement(5400, 17700, 19188, 110),
      tool_calls: [{ id: 'test-auth', name: 'exec', args: { command: 'cargo test --lib auth' } }],
      text: L('超时用例要求所有等待的请求收到同一个错误。我会把它和并发用例一起跑。', 'The timeout test expects every waiting request to receive the same error. I’ll run it with the concurrency tests.'),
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

const INITIAL_BEAT: LoopBeat = {
  turnIndex: 3,
  stepIndex: 2,
  stage: 'check',
  state: 'paused',
  headline: L('准备运行 cargo test --lib auth', 'About to run cargo test --lib auth'),
  rationale: L('刚完成 singleflight 锁改造，运行定向单测验证并发刷新竞态与既有错误码兼容。', 'The singleflight lock refactor just landed; running targeted unit tests to verify the concurrent refresh race and existing error-code compatibility.'),
};

const INITIAL_CONFIRM: ConfirmRequest = {
  id: 'cfm_auth_test_01',
  callId: 'test-auth',
  sessionId: 'sess_7f3a9c',
  toolName: 'exec',
  title: L('exec 命令确认', 'Confirm command'),
  commandOrPath: 'cargo test --lib auth',
  argsJson: JSON.stringify({ command: 'cargo test --lib auth' }, null, 2),
  trustMode: 'ask',
  reason: '需要确认本次操作',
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
    description: L('发给模型时，附上编码规范和中文注释要求。', 'Include the coding conventions and Chinese comment guidelines in the model input.'),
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
  const listeners = new Map<string, Set<(ev: ServerEvent) => void>>();
  const provider = (id: string, base_url: string, wire: ModelProvider['wire'] = 'openai_chat'): ModelProvider =>
    ({ id, base_url, wire, host: new URL(base_url).host, allow_insecure_lan_http: false });
  const providers = [
    provider('deepseek', 'https://api.deepseek.com/v1'),
    provider('openai', 'https://api.openai.com/v1', 'openai_responses'),
    provider('anthropic', 'https://api.anthropic.com', 'anthropic_messages'),
    provider('google', 'https://generativelanguage.googleapis.com/v1beta', 'google_genai'),
    provider('local-magpie', 'http://[fc00::]:3425', 'anthropic_messages'),
    provider('qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
    provider('ollama', 'http://127.0.0.1:11434/v1'),
    provider('vllm', 'http://127.0.0.1:8000/v1'),
  ];
  const keychainStore = new Map<string, { hint: string; allowedHost: string }>(
    options.emptyInitial
      ? []
      : [
          ['deepseek', { hint: 'sk-···9f2a', allowedHost: 'api.deepseek.com' }],
          ['openai', { hint: 'sk-···6f3a', allowedHost: 'api.openai.com' }],
          ['anthropic', { hint: 'sk-ant-···4c1e', allowedHost: 'api.anthropic.com' }],
        ],
  );

  const destination = (id: string) => {
    const row = sessions.find((s) => s.id === id);
    if (!row?.provider) throw new Error('会话已失效');
    return { provider: row.provider, model: row.model };
  };

  const timers = new Map<string, ReturnType<typeof setInterval>>();
  let pendingConfirm: ConfirmRequest | null = options.emptyInitial ? null : structuredClone(INITIAL_CONFIRM);

  const emit = (sessionId: string, ev: ServerEvent) => {
    const subs = listeners.get(sessionId);
    if (!subs) return;
    for (const fn of subs) fn(ev);
  };

  const append = (sessionId: string, data: Pick<SessionEntry, 'type'> & Partial<SessionEntry>) => {
    const list = entriesBySession[sessionId];
    const entry = { id: 'e_' + randomHex8(), parent: list.at(-1)?.id ?? null,
      ts: Math.floor(Date.now() / 1000), ...data };
    list.push(entry);
    emit(sessionId, { kind: 'delta', sessionId, delta: { kind: 'entry_added', entry: structuredClone(entry) } });
    return entry;
  };

  const stop = (sessionId: string) => {
    clearInterval(timers.get(sessionId));
    timers.delete(sessionId);
  };

  // Both demo paths replay the daemon order: chunks, durable entry, then stream_done.
  const stream = (sessionId: string, text: string, chunkSize: number, summary?: string) => {
    stop(sessionId);
    const entryId = 'e_' + randomHex8();
    const turnIndex = indexTurns(entriesBySession[sessionId]).current.number || 1;
    const delta = (delta: StreamDelta) => emit(sessionId, { kind: 'delta', sessionId, delta });
    emit(sessionId, { kind: 'loop_beat', sessionId, beat: {
      turnIndex, stepIndex: 1, stage: 'reason', state: 'reasoning', headline: L('推理中', 'Reasoning'),
    } });
    if (summary) delta({ kind: 'thought_delta', entryId, chunk: summary });
    let cursor = 0;
    timers.set(sessionId, setInterval(() => {
      delta({ kind: 'text_delta', entryId, chunk: text.slice(cursor, cursor + chunkSize) });
      cursor += chunkSize;
      if (cursor < text.length) return;
      stop(sessionId);
      append(sessionId, { id: entryId, type: 'assistant', turn_index: turnIndex, text,
        thought: summary ? { summary } : undefined });
      delta({ kind: 'stream_done', entryId, tokensGenerated: Math.round(text.length / 2.5) });
      emit(sessionId, { kind: 'loop_beat', sessionId, beat: {
        turnIndex, stepIndex: 2, stage: 'next', state: 'done', headline: L('本轮已完成', 'Turn complete'),
      } });
    }, 30));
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
      return append(sessionId, {
        type: 'notes', parent: fromEntryId, branch_label: L('分支 B · 原子版本号', 'Branch B · atomic version'),
      });
    },

    async undoTurn(sessionId, userId): Promise<UndoReport> {
      const report = { restoredFiles: ['src/auth.rs'], skippedExternal: ['target/debug/deps/ (exec)'] };
      entriesBySession[sessionId] = sessionReducer(
        { ...emptySession, id: sessionId, entries: entriesBySession[sessionId] },
        { kind: 'undo', sessionId, userId, report },
      ).entries;
      return report;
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
      stop(sessionId);
      delete entriesBySession[sessionId];
    },

    async listModelOptions() {
      return { default: { ...defaultModel }, providers: structuredClone(providers) };
    },

    async setProviderEndpoint(expected, baseUrl, allowLan) {
      const current = providers.find((p) => p.id === expected.id);
      const endpoint = inspectEndpoint(baseUrl);
      if (!current || current.base_url !== expected.base_url || current.allow_insecure_lan_http !== expected.allow_insecure_lan_http
        || !endpoint || endpoint.mode === 'blocked' || (allowLan && endpoint.mode !== 'lan')) {
        throw new Error('配置或参数无效');
      }
      Object.assign(current, { base_url: endpoint.baseUrl, host: endpoint.host, allow_insecure_lan_http: allowLan });
      return { ...current };
    },

    async setSessionModel(sessionId, target) {
      const next = target ?? defaultModel;
      const row = sessions.find((s) => s.id === sessionId);
      if (!row || pendingConfirm?.sessionId === sessionId) throw new Error('会话不可切换');
      const key = keychainStore.get(next.provider);
      if (!key) throw new Error('密钥未配置或无法访问钥匙串');
      const provider = (await this.listModelOptions()).providers.find((p) => p.id === next.provider);
      if (!provider || (provider.host !== key.allowedHost && inspectEndpoint(provider.base_url)?.binding !== key.allowedHost)) {
        throw new Error('模型服务主机或端口已变化，请重新授权');
      }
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
      const turn_index = indexTurns(entriesBySession[sessionId]).total + 1;
      append(sessionId, { type: 'user', ...target, turn_index, text });
      const thoughtChunk = L(
        `先核对当前会话上下文与约束，再回复「${text.slice(0, 18)}」。`,
        `Check the session context and constraints first, then reply to “${text.slice(0, 18)}”.`,
      );
      const reply = L(
        `已收到你的输入：「${text}」。\n\n当前处于 **Fixture 离线工作台模式**，已按 4 桶上下文策略（Sticky Prefix 命中率 \`78%\`）完成本轮模拟流式回复。`,
        `Got your input: “${text}”.\n\nThis is the **offline fixture desk**: the simulated streaming reply for this turn follows the 4-bucket context strategy (sticky prefix hit rate \`78%\`).`,
      );
      stream(sessionId, reply, 14, thoughtChunk);
    },

    async steer(sessionId, text) {
      append(sessionId, { type: 'steer', text });
    },

    async setNotes(sessionId, notes) {
      append(sessionId, { type: 'notes', items: [...notes] });
    },

    async cancelRun(sessionId) {
      stop(sessionId);
      if (pendingConfirm?.sessionId === sessionId) pendingConfirm = null;
      emit(sessionId, { kind: 'loop_beat', sessionId, beat: {
        turnIndex: indexTurns(entriesBySession[sessionId]).current.number, stepIndex: 2,
        stage: 'next', state: 'done', headline: L('本轮已停止', 'Turn stopped'), rationale: '已取消',
      } });
    },

    async resolveConfirm(id, decision: ConfirmDecision) {
      const current = pendingConfirm;
      if (!current || current.id !== id) throw new Error('确认请求已失效');
      const { sessionId, toolName } = current;

      let edited: SessionEntry['executed_call'];
      // Mirror real sv-daemon validation on EditAndApprove
      if (decision.kind === 'edit_and_approve') {
        if (toolName === 'rule') {
          throw new Error('配置或参数无效：规则确认不支持改参');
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
        edited = { id: current.callId!, name: toolName, args: parsed };
        const targetField = toolName === 'exec' ? parsed.command : parsed.path;
        if (toolName !== 'grep' && toolName !== 'find' && (typeof targetField !== 'string' || !targetField.trim())) {
          throw new Error(
            toolName === 'exec'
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
        append(sessionId, {
          type: 'tool_result',
          turn_index: INITIAL_BEAT.turnIndex,
          tool_name: toolName,
          call_id: current.callId,
          executed_call: edited,
          skipped: false,
          ok: true,
          output: 'test result: ok. 8 passed; 0 failed',
          summary:
            decision.kind === 'edit_and_approve'
              ? L('改参后校验通过，命令退出码 0', 'Edits validated. Exit code 0')
              : L('命令退出码 0', 'Exit code 0'),
          duration_ms: 910,
        });
      } else if (decision.kind === 'skip') {
        append(sessionId, { type: 'tool_result', tool_name: toolName, call_id: current.callId,
          ok: false, skipped: true, output: decision.reason || L('已跳过', 'Skipped') });
      }
      if (decision.kind !== 'cancel') {
        append(sessionId, { type: 'assistant', turn_index: INITIAL_BEAT.turnIndex,
          ...measurement(decision.kind === 'skip' ? 5420 : 5620, 17810, 23552, 54),
          text: decision.kind === 'skip' ? L('测试已跳过，结果尚未验证。', 'Tests were skipped. The result is unverified.')
            : L('8 个用例全部通过，等待中的请求都收到了同一个错误。', 'All eight tests passed. Every waiting request received the same error.') });
      }
      const headline = decision.kind === 'skip'
        ? L(`已跳过：${decision.reason || '用户取消'}`, `Skipped: ${decision.reason || 'cancelled by user'}`)
        : decision.kind === 'cancel' ? L('已停止当前操作', 'Stopped the current action')
        : L(`已放行并执行完成 (${id})`, `Approved and finished (${id})`);
      emit(sessionId, { kind: 'loop_beat', sessionId, beat: {
        turnIndex: INITIAL_BEAT.turnIndex, stepIndex: 3, stage: 'next', state: 'done', headline,
        rationale: decision.kind === 'cancel' ? '已取消' : undefined,
      } });
    },

    async setTrustMode(sessionId, mode: TrustMode) {
      sessions = sessions.map((s) => (s.id === sessionId ? { ...s, trustMode: mode } : s));
    },

    async subscribe(sessionId, afterEntryId, onEvent) {
      let set = listeners.get(sessionId);
      if (!set) {
        set = new Set();
        listeners.set(sessionId, set);
      }
      set.add(onEvent);
      const list = entriesBySession[sessionId] ?? [];
      const cursor = list.findIndex((entry) => entry.id === afterEntryId);
      for (const entry of list.slice(cursor + 1)) {
        onEvent({ kind: 'delta', sessionId, delta: { kind: 'entry_added', entry: structuredClone(entry) } });
      }
      if (sessionId === INITIAL_CONFIRM.sessionId) {
        if (pendingConfirm) {
          onEvent({ kind: 'loop_beat', sessionId, beat: structuredClone(INITIAL_BEAT) });
          onEvent({ kind: 'confirm_needed', sessionId, req: structuredClone(pendingConfirm) });
        }
      }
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
      keychain: {
        async status(provider): Promise<KeychainStatus> {
          const item = keychainStore.get(provider);
          return item ? { configured: true, hint: item.hint } : { configured: false };
        },
        async set(provider, apiKey, allowedHost) {
          const tail = apiKey.slice(-4) || '****';
          keychainStore.set(provider, {
            hint: `sk-···${tail}`,
            allowedHost,
          });
        },
        async delete(provider) {
          keychainStore.delete(provider);
        },
      },
    },

    fixture: {
      startStreamStress(sessionId, tokensPerSec = 200, totalTokens = 640) {
        const corpus = STRESS_MARKDOWN_SEGMENTS.join('');
        const size = Math.ceil(totalTokens * 2.5);
        stream(sessionId, corpus.repeat(Math.ceil(size / corpus.length)).slice(0, size),
          Math.max(6, Math.round(tokensPerSec * 2.5 * 0.03)));
      },
    },
  };
}
