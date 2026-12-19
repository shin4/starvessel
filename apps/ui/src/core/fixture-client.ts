/**
 * Rich realistic developer session fixture implementing CoreClient.
 * Used for offline Vite dev, unit tests, and Playwright Chromium/WebKit E2E.
 */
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

const INITIAL_SESSIONS: SessionSummary[] = [
  {
    id: 'sess_7f3a9c',
    title: '重构 JWT 刷新逻辑',
    workspace: '/Users/me/api-srv',
    model: 'deepseek-reasoner',
    trustMode: 'workspace',
    updatedAt: 1766041320,
    jsonlPath: '~/.starvessel/sessions/2026-12-18_7f3a9c.jsonl',
    active: true,
    needsAttention: true,
    branchCount: 2,
  },
  {
    id: 'sess_2b9e41',
    title: '排查 WebView2 中文输入法候选窗',
    workspace: '/Users/me/starvessel-v2',
    model: 'claude-sonnet-4',
    trustMode: 'ask',
    updatedAt: 1766039100,
    jsonlPath: '~/.starvessel/sessions/2026-12-18_2b9e41.jsonl',
    branchCount: 1,
  },
  {
    id: 'sess_9d11f0',
    title: '梳理 Rust Sans-I/O 边界清单',
    workspace: null,
    model: 'deepseek-chat',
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
+        // Singleflight 合并并发刷新，保留既有 AuthError::Expired 错误码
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
      text: '重构 JWT 刷新逻辑',
    },
    {
      id: 'e_4b81d0a3',
      parent: 'e_7f3a9c12',
      ts: 1766041205,
      type: 'notes',
      items: ['不引入新 crate', '保持现有错误码兼容'],
    },
    {
      id: 'e_91c20e44',
      parent: 'e_4b81d0a3',
      ts: 1766041210,
      type: 'user',
      turn_index: 1,
      text: '排查 src/auth.rs 并发刷新 token 时的竞态并重构，顺便把刷新锁改成单飞 (singleflight) 避免雪崩。',
    },
    {
      id: 'e_a305f819',
      parent: 'e_91c20e44',
      ts: 1766041226,
      type: 'assistant',
      turn_index: 1,
      thought: {
        summary: '已核对锁粒度与过期窗口：原 Mutex 仅串行化请求，未合并并发刷新导致重复命中上游鉴权接口。改用单飞通知器且不新增外部依赖。',
        opaque: {
          wire: 'openai_chat:deepseek',
          kind: 'reasoning_content',
          payload: '[opaque-encrypted-reasoning-preserved-for-same-wire]',
        },
      },
      text: `已完成 \`src/auth.rs\` 的并发竞态定位与单飞（singleflight）重构：

1. **根因定位**：原实现使用粗粒度 \`Mutex<()>\` 串行化 \`refresh_if_expired\`，但在释放锁前未检查新签发的过期窗口，导致并发队列中的后续请求重复刷新 token。
2. **改造方案**：仅使用标准库与现有 \`tokio::sync::Notify\` 实现单飞等待队列，**零新增 crate**，并完整保留 \`AuthError::Expired\` / \`AuthError::UpstreamTimeout\` 错误码契约。
3. **验证结果**：触发确定性收尾规则执行 \`cargo check --quiet\`，已通过编译检查。`,
      hook_applied: [
        {
          ruleId: 'rust-cargo-check',
          ruleName: 'Rust 修改后自动运行 cargo check',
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
      turn_index: 2,
      text: '补齐并发单测并验证错误码兼容。',
    },
    {
      id: 'e_d04e662a',
      parent: 'e_c7192b01',
      ts: 1766041275,
      type: 'assistant',
      turn_index: 2,
      thought: {
        summary: '先读取 tests/auth_test.rs 的现有夹具，再补充 16 并发 singleflight 用例并运行定向单测。',
      },
      text: '我先读取了 `tests/auth_test.rs`（214 行，耗时 `14ms`），准备运行 `cargo test --lib auth` 验证单飞锁与错误码兼容性。',
      hook_applied: [
        {
          ruleId: 'ask-before-config-write',
          ruleName: '改配置前先问我',
          slot: 'before_tool',
          kind: 'hint',
          summary: '改配置前先问我（本轮未触及配置文件）',
        },
      ],
    },
    {
      id: 'e_f82b119c',
      parent: 'e_d04e662a',
      ts: 1766041300,
      type: 'user',
      turn_index: 3,
      text: '接口契约确认好了，让 @Codex 按第 3 节方案把支付路由一起重构吧。',
    },
    {
      id: 'e_9b44a102',
      parent: 'e_f82b119c',
      ts: 1766041318,
      type: 'assistant',
      turn_index: 3,
      text: '已将第 3 节方案与目录交给 Codex 协同处理（完成后自动扫描改动文件）：',
      peer_track: {
        trackId: 'peer_codex_01',
        peerId: 'codex-cli',
        peerName: 'Codex',
        status: 'needs_confirm',
        elapsedSecs: 36,
        handoffSummary: '「第 3 节接口设计摘要」 + 目录 ./server/api',
        handoffDir: './server/api',
        progressText: '正在修改 routes/payment.ts (已改 2/3 个文件)',
        filesTouched: 2,
        filesPlanned: 3,
        pendingConfirmLabel: 'Codex 想运行 npm test 验证改动',
        usage: { kind: 'unknown' },
        logs: [
          '00:02 已建立 codex app-server --stdio 握手（已清洗 STARVESSEL_* 与 BYOK 密钥）',
          '00:14 修改 routes/checkout.ts (+28 -11)',
          '00:29 修改 routes/payment.ts (+51 -24)',
          '00:36 等待主工作台确认：npm test -- payment',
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
      text: '排查 WebView2 中文输入法候选窗',
    },
    {
      id: 'e_2b9e4101',
      parent: 'e_2b9e4100',
      ts: 1766039020,
      type: 'user',
      turn_index: 1,
      text: '检查 Windows 搜狗拼音在无边框窗口下候选窗定位是否漂移。',
    },
    {
      id: 'e_2b9e4102',
      parent: 'e_2b9e4101',
      ts: 1766039060,
      type: 'assistant',
      turn_index: 1,
      text: `已确认 3 条 M0-1 护栏必须同时满足：

- 主输入框仅使用原生 \`<textarea>\`，绝不引入 \`contenteditable\`。
- Windows 窗口禁用 \`transparent: true\`，保留标准 DWM 边框以稳定搜狗/微软拼音候选窗坐标。
- 组字期（\`isComposing\` / \`keyCode === 229\` / \`50ms\` 防抖）严禁抢焦，待处理确认卡自动降级为输入框上方 40px 暖琥珀轻条。`,
    },
  ],
  sess_9d11f0: [
    {
      v: 1,
      id: 'e_9d11f000',
      parent: null,
      ts: 1766034100,
      type: 'session_meta',
      text: '梳理 Rust Sans-I/O 边界清单',
    },
    {
      id: 'e_9d11f001',
      parent: 'e_9d11f000',
      ts: 1766034150,
      type: 'user',
      turn_index: 1,
      text: '当前没有绑定工作区目录，帮我列一下 sv-core 绝对不能引入的依赖。',
    },
    {
      id: 'e_9d11f002',
      parent: 'e_9d11f001',
      ts: 1766034190,
      type: 'assistant',
      turn_index: 1,
      text: `当前为**纯对话模式**（未绑定本地目录，不暴露本地写与 \`exec\` 工具）。

\`cargo tree -p sv-core\` 硬门禁严禁出现以下 6 项依赖：
- \`tokio\`
- \`reqwest\`
- \`libc\`
- \`windows-sys\`
- \`keyring\`
- \`tauri\`

所有纯同步单测应在 \`1.5s\` 内确定性跑完。`,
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
      label: '系统设定',
      tokens: 800,
      preview: ['StarVessel v2 不可变内核基础协议（Sticky Prefix 已锁定）', '6 核内置工具声明（read / write / edit / grep / find / exec）'],
    },
    {
      key: 'rules_and_notes',
      label: '我的常驻与规则',
      tokens: 700,
      detailCount: 3,
      preview: ['让 AI 记住：不引入新 crate · 保持现有错误码兼容', '全局规则：改配置前先问我 (before_tool · ask)', '项目规则：Rust 修改后自动运行 cargo check (before_stop · run)'],
    },
    {
      key: 'files_and_tools',
      label: '读过的文件与工具',
      tokens: 5400,
      preview: ['src/auth.rs (214 行 · +1.9k)', 'tests/auth_test.rs (214 行 · 14ms)', 'cargo check --quiet (exit 0 · 1.2s)'],
    },
    {
      key: 'conversation',
      label: '对话与执行记录',
      tokens: 17700,
      preview: ['第 01 轮：排查并发刷新竞态并完成 singleflight 改造', '第 02 轮：补齐并发单测并等待确认执行 cargo test', '第 03 轮：已派发 @Codex 协同重构支付路由'],
    },
  ],
  turnDeltas: [
    { tokensDelta: 1900, label: '读了 src/auth.rs (214 行)' },
    { tokensDelta: 100, label: '插话：用 singleflight 锁' },
  ],
};

const INITIAL_BEAT: LoopBeat = {
  turnIndex: 2,
  stepIndex: 2,
  stage: 'check',
  state: 'paused',
  headline: '准备运行 cargo test --lib auth',
  rationale: '刚完成 singleflight 锁改造，运行定向单测验证并发刷新竞态与既有错误码兼容。',
};

const INITIAL_CONFIRM: ConfirmRequest = {
  id: 'cfm_auth_test_01',
  sessionId: 'sess_7f3a9c',
  toolName: 'exec',
  title: '先问你一声 · 本目录放行 (exec 无沙箱)',
  commandOrPath: 'cargo test --lib auth',
  argsJson: JSON.stringify({ command: 'cargo test --lib auth' }, null, 2),
  trustMode: 'workspace',
  reason: '本地命令以当前用户权限运行（零 OS 沙箱），已配置进程树清理与高危命令提醒。',
  isHighImpact: false,
  canUpgradeToWorkspace: false,
};

const INITIAL_RULES: Rule[] = [
  {
    id: 'coding-style',
    name: '编码规范与简洁中文注释',
    slot: 'before_prompt',
    scope: 'global',
    enabled: true,
    actionKind: 'add_context',
    description: '追加至「我的常驻与规则」桶，不覆写内核基础系统提示。',
  },
  {
    id: 'ask-before-push',
    name: 'git push 与改配置前先问我',
    slot: 'before_tool',
    scope: 'global',
    enabled: true,
    actionKind: 'ask',
    description: '对 git push 及配置文件改动弹出暖琥珀确认卡。',
  },
  {
    id: 'rust-fmt-after-edit',
    name: 'Rust 保存后检查格式',
    slot: 'after_tool',
    scope: 'project',
    enabled: true,
    actionKind: 'run',
    argv: ['cargo', 'fmt', '--check'],
    modifiedGlob: '**/*.rs',
    timeoutSecs: 30,
    maxTriggersPerRun: 2,
    hashConfirmed: true,
    description: '项目级静态 argv 规则（已通过 SHA-256 哈希确认，零 Shell 拼接）。',
  },
  {
    id: 'on-stuck-pivot',
    name: '连续两次失败先退一步核对日志',
    slot: 'on_stuck',
    scope: 'global',
    enabled: true,
    actionKind: 'continue_with_hint',
    description: '单轮最多介入 2 次，防止模型陷入无意义重试。',
  },
  {
    id: 'rust-cargo-check',
    name: 'Rust 修改后自动运行 cargo check',
    slot: 'before_stop',
    scope: 'project',
    enabled: true,
    actionKind: 'run',
    argv: ['cargo', 'check', '--quiet'],
    modifiedGlob: '**/*.rs',
    timeoutSecs: 30,
    maxTriggersPerRun: 2,
    hashConfirmed: true,
    description: '非零退出时截断 stderr 回喂模型自修，严格限制每轮最多 2 次。',
  },
];

const INITIAL_PEERS: PeerInfo[] = [
  { id: 'codex-cli', name: 'Codex', driver: 'codex', available: true, version: '0.177.1' },
  { id: 'acp-opencode', name: 'ACP · OpenCode / DSH', driver: 'acp', available: true, version: 'ACP v1' },
];

const STRESS_MARKDOWN_SEGMENTS = [
  '### 流式渲染压力验证（200 tok/s · 增量块渲染）\n\n',
  '正在按 `30ms` 节流窗口模拟高吞吐流式 Markdown 输出，混合中英文排版、等宽代码、表格与安全基线检查。\n\n',
  '#### 1. Sans-I/O 确定性状态机片段\n\n',
  '```rust\n',
  'pub fn step(state: LoopState, input: LoopInput) -> (LoopState, Vec<Effect>, Vec<LoopEvent>) {\n',
  '    match (state, input) {\n',
  '        (LoopState::Reasoning, LoopInput::ToolProposed { calls, facts }) => {\n',
  '            // 严格消费预解析 PathFacts，阻止 symlink 越界\n',
  '            evaluate_before_tool(calls, facts)\n',
  '        }\n',
  '        (s, _) => (s, Vec::new(), Vec::new()),\n',
  '    }\n',
  '}\n',
  '```\n\n',
  '#### 2. 性能与安全基线对照\n\n',
  '| 检查项 | 目标基线 | 当前策略 |\n',
  '| :--- | :--- | :--- |\n',
  '| 渲染帧率 | ≥ 60fps（目标 120fps） | 已落定块 `React.memo` + `content-visibility: auto` |\n',
  '| 远程图片 | 严禁静默发起外链请求 | 默认渲染「点击加载远程图片」占位卡 |\n',
  '| 原始 HTML | 零 XSS 注入风险 | 纯 AST React 渲染，禁用 `dangerouslySetInnerHTML` |\n\n',
  '远程图片拦截验证：![远端架构图](https://cdn.example.invalid/starvessel-leak-probe.png)\n\n',
  '原始 HTML 拦截验证：<script>window.__xss=true</script><img src="x" onerror="alert(1)" />（以上标签必须作为纯文本安全转义显示）。\n\n',
  '本地受控资源验证：![工作区预览图](docs/preview-card.svg)\n\n',
  '收尾说明：本次 200 tok/s 压力流已完成增量块切分，已落定段落不会重复触发语法解析，保持主线程平滑无抖动。\n',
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
          ['anthropic', { hint: 'sk-ant-···4c1e (api.anthropic.com)', allowedHost: 'api.anthropic.com' }],
        ],
  );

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
        headline: `流式输出中 (${tokensPerSec} tok/s 压测)`,
        rationale: '按 30ms 节流合并推送 StreamDelta，验证增量块渲染与帧率基线。',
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
      fullText += `\n\n> 增量块 #${Math.floor(fullText.length / 180)}：保持 \`400/600\` 字重与 \`tabular-nums\` 对齐，验证长文档滚动帧率稳定。\n\n${STRESS_MARKDOWN_SEGMENTS[3]}${STRESS_MARKDOWN_SEGMENTS[4]}${STRESS_MARKDOWN_SEGMENTS[8]}${STRESS_MARKDOWN_SEGMENTS[10]}`;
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
            headline: `压测完成 · 共生成 ${emittedTokens} tokens`,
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
          title: '配置目录写保护 · 永远需要确认',
          commandOrPath: '~/.starvessel/rules/auto-check.toml',
          argsJson: JSON.stringify(
            { path: '~/.starvessel/rules/auto-check.toml', mode: 'write' },
            null,
            2,
          ),
          trustMode: 'workspace',
          reason: '在任何信任模式下（含「信任模式」），写入 ~/.starvessel/ 或 .starvessel/ 均强制确认。',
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
        headline: `等待确认：${req.commandOrPath}`,
        rationale: req.reason,
      },
    });
  };

  return {
    mode: 'fixture',

    async listSessions() {
      return structuredClone(sessions);
    },

    async createSession(workspace) {
      const id = `sess_${randomHex8().slice(0, 6)}`;
      const title = workspace ? `新工作台 · ${workspace.split('/').pop() || workspace}` : '新建纯对话';
      const summary: SessionSummary = {
        id,
        title,
        workspace,
        model: 'deepseek-reasoner',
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
        turn_index: Math.max(1, ...list.map((e) => e.turn_index ?? 0)) + 1,
        text: '换个思路：改用无锁原子版本号校验，对比 singleflight 方案。',
        branch_label: '分支 B · 原子版本号',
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

    async sendMessage(sessionId, text) {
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
          headline: '正在结合 4 桶上下文推理回复',
          rationale: `收到你的指令：「${text.slice(0, 28)}」`,
        },
      });

      // Mirror real sv-daemon ordering: stream thought_delta & text_delta BEFORE durable entry_added
      const thoughtChunk = `先核对当前会话上下文与约束，再回复「${text.slice(0, 18)}」。`;
      emit(sessionId, {
        kind: 'delta',
        sessionId,
        delta: { kind: 'thought_delta', entryId: assistantId, chunk: thoughtChunk },
      });

      const reply = `已收到你的输入：「${text}」。\n\n当前处于 **Fixture 离线工作台模式**，已按 4 桶上下文策略（Sticky Prefix 命中率 \`78%\`）完成本轮模拟流式回复。如需检验高吞吐流式 Markdown 与 FPS 基线，可在左下角打开 **M0-1 验证台** 启动 \`200 tok/s\` 压测。`;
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
              headline: '本轮已完成',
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
          headline: '已优雅停止当前回合',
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
              ? '已按改参后命令完成校验并执行通过（8 passed, 0 failed）'
              : 'cargo test --lib auth 运行通过（8 passed, 0 failed）',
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
            headline: `已放行并执行完成 (${id})`,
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
            headline: decision.kind === 'skip' ? `已跳过：${decision.reason || '用户取消'}` : '已停止当前操作',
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
        progressText: '正在建立开放协议握手并交接上下文...',
        filesTouched: 0,
        filesPlanned: 2,
        usage: { kind: 'unknown' },
        logs: ['00:01 已通过父子 --stdio 通道授权派发外部协作者（已清洗 BYOK 密钥）'],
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
            headline: '实时活流推送中',
          },
        });
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'thought_delta', entryId, chunk: '正在核对实时流式思考片段…' },
        });
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'text_delta', entryId, chunk: '实时活流正文片段，' },
        });
        emit(sessionId, {
          kind: 'delta',
          sessionId,
          delta: { kind: 'text_delta', entryId, chunk: '随后落盘提交且不重复。' },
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
            headline: '运行失败',
            rationale: '模型服务主机或端口已变化，请重新授权',
          },
        });
      },
      getInitialContext: () => structuredClone(INITIAL_CONTEXT),
      getInitialBeat: (sessionId) =>
        sessionId === 'sess_7f3a9c'
          ? structuredClone(INITIAL_BEAT)
          : {
              turnIndex: 1,
              stepIndex: 1,
              stage: 'next',
              state: 'done',
              headline: '空闲就绪',
              rationale: '随时输入指令，或按 ⌘. 查看上下文与循环轨迹。',
            },
      getInitialPendingConfirm: (sessionId) =>
        sessionId === 'sess_7f3a9c' ? structuredClone(pendingConfirm) : null,
    },
  };
}
