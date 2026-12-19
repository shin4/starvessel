import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { diffContentLines, extractContextFilePath, parseContextFileMeta } from '../components/FullscreenLensBody';
import { handleTabListKeyDown } from '../components/tablist-keys';
import { LoopKineticStage, deriveCrossTurnCacheTrend, deriveKineticLoopModel } from '../components/LoopKineticStage';
import { LuminousLens } from '../components/LuminousLens';
import { RememberPrinciplePopover } from '../components/RememberPrinciplePopover';
import { formatSessionTime, isNearBottom, shouldUnpinAutoFollow } from '../core/stream-reducer';
import type { ContextSnapshot, LoopBeat, Rule, SessionEntry, SessionSummary } from '../core/client';

const BASE_SESSION: SessionSummary = {
  id: 'sess_test',
  title: '重构鉴权刷新',
  workspace: '/Users/me/api-srv',
  model: 'deepseek-v4.1-flash',
  trustMode: 'ask',
  updatedAt: 1766041320,
  jsonlPath: '~/.starvessel/sessions/test.jsonl',
};

const BASE_BEAT: LoopBeat = {
  turnIndex: 2,
  stepIndex: 4,
  stage: 'next',
  state: 'done',
  headline: '已完成',
};

const WORKSPACE_CONTEXT: ContextSnapshot = {
  totalTokens: 24600,
  limitTokens: 128000,
  cachedTokens: 19188,
  cacheHitRatio: 0.78,
  buckets: [
    { key: 'system', label: '系统设定', tokens: 800, preview: ['StarVessel 系统设定'] },
    {
      key: 'rules_and_notes',
      label: '我的常驻与规则',
      tokens: 700,
      detailCount: 3,
      preview: ['让 AI 记住：不引入新 crate', 'cargo check'],
    },
    { key: 'files_and_tools', label: '读过的文件与工具', tokens: 5400, preview: ['read src/auth.rs (214L)'] },
    { key: 'conversation', label: '对话与执行记录', tokens: 17700, preview: ['2 轮对话'] },
  ],
  turnDeltas: [{ label: '读了 src/auth.rs', tokensDelta: 1900 }],
};

describe('Scroll pin & session timestamp helpers', () => {
  it('computes isNearBottom within threshold and handles non-overflowing containers', () => {
    expect(isNearBottom(0, 500, 400)).toBe(true);
    expect(isNearBottom(452, 500, 1000, 48)).toBe(true);
    expect(isNearBottom(451, 500, 1000, 48)).toBe(false);
    expect(isNearBottom(0, 500, 1200, 48)).toBe(false);
  });

  it('prevents false unpin when streaming expands scrollHeight >48px before queued scroll fires', () => {
    expect(
      shouldUnpinAutoFollow({
        scrollTop: 620,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('keep');

    expect(
      shouldUnpinAutoFollow({
        scrollTop: 660,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('keep');

    expect(
      shouldUnpinAutoFollow({
        scrollTop: 580,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('unpin');

    expect(
      shouldUnpinAutoFollow({
        scrollTop: 760,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('pin');
  });

  it('formats recent and same-day timestamps concisely', () => {
    const nowMs = new Date(2026, 11, 19, 14, 30, 0).getTime();
    expect(formatSessionTime(Math.floor(nowMs / 1000) - 20, nowMs)).toBe('刚刚');
    expect(formatSessionTime(Math.floor(nowMs / 1000) - 600, nowMs)).toBe('10 分钟前');
    const earlierToday = Math.floor(new Date(2026, 11, 19, 10, 42, 0).getTime() / 1000);
    expect(formatSessionTime(earlierToday, nowMs)).toBe('10:42');
  });
});

describe('Avant-Garde Sculptural Closed-Loop Kinetic Stage & Swiss Ledger', () => {
  it('derives direct bypass for pure chat vs loopback for workspace tool turns', () => {
    const pureChatModel = deriveKineticLoopModel({
      beat: BASE_BEAT,
      context: { ...WORKSPACE_CONTEXT, totalTokens: 722, cacheHitRatio: 0 },
      entries: [
        { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: '缓存是什么' },
        { id: 'a1', parent: 'u1', ts: 2, type: 'assistant', turn_index: 1, text: '缓存就是…' },
      ],
      selectedTurnIndex: 1,
      workspace: null,
      rules: [],
      isRunning: false,
      pendingConfirm: null,
    });
    expect(pureChatModel.hasTools).toBe(false);
    expect(pureChatModel.nodes[2].dimmed).toBe(true);
    expect(pureChatModel.nodes[2].centerBig).toBe('直通');
    expect(pureChatModel.nodes[2].metric).toBe('跳过');

    const toolEntries: SessionEntry[] = [
      { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: '重构 auth.rs' },
      {
        id: 'a1',
        parent: 'u1',
        ts: 2,
        type: 'assistant',
        turn_index: 1,
        thought: { summary: '改用 singleflight 锁' },
        text: '已完成重构',
        changes: [{ path: 'src/auth.rs', added: 42, removed: 18, source: 'starvessel' }],
        hook_applied: [
          {
            ruleId: 'r1',
            ruleName: 'cargo check',
            slot: 'before_stop',
            kind: 'run',
            summary: 'cargo check --quiet',
            exitCode: 0,
          },
        ],
      },
    ];
    const rules: Rule[] = [
      { id: 'r1', name: 'cargo check', slot: 'before_stop', scope: 'global', enabled: true, actionKind: 'run', description: '' },
    ];
    const toolModel = deriveKineticLoopModel({
      beat: BASE_BEAT,
      context: WORKSPACE_CONTEXT,
      entries: toolEntries,
      selectedTurnIndex: 1,
      workspace: '/Users/me/api-srv',
      rules,
      isRunning: false,
      pendingConfirm: null,
    });
    expect(toolModel.hasTools).toBe(true);
    expect(toolModel.toolActivityCount).toBe(2);
    expect(toolModel.nodes[2].centerBig).toBe('↺ 回流');
    expect(toolModel.nodes[2].centerSub).toBe('2 步');
    expect(toolModel.nodes[2].telemetry).toBe('edit auth.rs → cargo check ✓');
    expect(toolModel.settledCenterBig).toBe('78%');
    expect(toolModel.settledCenterSub).toBe('缓存复用');
  });

  it('steps through 4 beats on click and settles cleanly without looping, plus node freeze & ledger link', () => {
    vi.useFakeTimers();
    const entries: SessionEntry[] = [
      { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 2, text: '重构 auth.rs' },
      {
        id: 'a1',
        parent: 'u1',
        ts: 2,
        type: 'assistant',
        turn_index: 2,
        text: '已完成重构',
        changes: [{ path: 'src/auth.rs', added: 42, removed: 18, source: 'starvessel' }],
      },
    ];

    render(
      <LoopKineticStage
        session={BASE_SESSION}
        entries={entries}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
        rules={[]}
        selectedTurnIndex={2}
        isRunning={false}
        pendingConfirm={null}
      />,
    );

    const playBtn = screen.getByTestId('kinetic-play-btn');
    // Per modern-web-guidance: toggling-label button does NOT set aria-pressed
    expect(playBtn).not.toHaveAttribute('aria-pressed');
    expect(playBtn).toHaveTextContent('演示');
    // Ultra-quiet compact loop: zero prose narration paragraph, 4-pip beat strip present, telemetry omitted when settled
    expect(screen.queryByTestId('kinetic-caption')).toBeNull();
    expect(screen.queryByTestId('kinetic-telemetry')).toBeNull();
    expect(screen.getByTestId('compact-pips')).toBeInTheDocument();

    // Start 4-beat playback
    fireEvent.click(playBtn);
    expect(playBtn).toHaveTextContent('停止');
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '1');
    expect(screen.getByTestId('compact-pip-1')).toHaveAttribute('data-state', 'active');
    expect(screen.getByTestId('kinetic-telemetry')).toHaveTextContent('78% 缓存复用');

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '2');

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '3');
    // Beat 3 cross-highlights 03 文件与工具 ledger row
    expect(screen.getByTestId('ctx-bucket-files_and_tools')).toHaveAttribute('data-focused', 'true');

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '4');

    // Settles cleanly after beat 4 (zero infinite looping) and hides telemetry again
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(playBtn).toHaveTextContent('演示');
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', 'settled');
    expect(screen.queryByTestId('kinetic-telemetry')).toBeNull();

    // Clicking pip 03 freezes inspection and highlights 03 文件与工具
    fireEvent.click(screen.getByTestId('compact-pip-3'));
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '3');
    expect(screen.getByTestId('ctx-bucket-files_and_tools')).toHaveAttribute('data-focused', 'true');
    expect(screen.getByTestId('kinetic-telemetry')).toHaveTextContent('edit auth.rs');

    vi.useRealTimers();
  });

  it('renders smart cache readout, hatched tape ratio, and borderless ledger drill-down', () => {
    const zeroCacheContext: ContextSnapshot = {
      ...WORKSPACE_CONTEXT,
      totalTokens: 722,
      cachedTokens: 0,
      cacheHitRatio: 0,
    };

    const { rerender } = render(
      <LuminousLens
        session={{ ...BASE_SESSION, workspace: null }}
        entries={[]}
        beat={BASE_BEAT}
        context={zeroCacheContext}
        rules={[]}
        selectedTurnIndex={1}
        activeTab="context"
        onChangeTab={vi.fn()}
        onClose={vi.fn()}
        onRevealJsonl={vi.fn()}
        onForkCurrent={vi.fn()}
        onJumpToEntry={vi.fn()}
        onSaveRule={vi.fn()}
      />,
    );

    expect(screen.getByTestId('lens-cache-chip')).toHaveTextContent('首轮建缓存');
    expect(screen.queryByTestId('tape-cached-seg')).toBeNull();
    expect(screen.getByTestId('tape-new-seg')).toBeInTheDocument();

    // Collapsed by default -> clicking opens hairline drill-down
    expect(screen.queryByTestId('ctx-bucket-detail-conversation')).toBeNull();
    fireEvent.click(screen.getByTestId('ctx-bucket-conversation'));
    expect(screen.getByTestId('ctx-bucket-detail-conversation')).toHaveTextContent('2 轮对话');

    rerender(
      <LuminousLens
        session={BASE_SESSION}
        entries={[]}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
        rules={[]}
        selectedTurnIndex={2}
        activeTab="context"
        onChangeTab={vi.fn()}
        onClose={vi.fn()}
        onRevealJsonl={vi.fn()}
        onForkCurrent={vi.fn()}
        onJumpToEntry={vi.fn()}
        onSaveRule={vi.fn()}
      />,
    );
    expect(screen.getByTestId('lens-cache-chip')).toHaveTextContent('78% 缓存');
    expect(screen.getByTestId('lens-cache-chip')).not.toHaveTextContent('前置字节零重算');
    expect(screen.getByTestId('tape-cached-seg')).toBeInTheDocument();
  });

  it('derives cross-turn cache trend and renders Fullscreen Observatory + 5-slot Kanban', () => {
    const trend = deriveCrossTurnCacheTrend(
      [
        { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: 't1' },
        { id: 'u2', parent: 'u1', ts: 2, type: 'user', turn_index: 2, text: 't2' },
        { id: 'u3', parent: 'u2', ts: 3, type: 'user', turn_index: 3, text: 't3' },
      ],
      WORKSPACE_CONTEXT,
      2,
    );
    expect(trend).toHaveLength(3);
    expect(trend[0].cachePct).toBe(0);
    expect(trend[1].cachePct).toBe(78);
    expect(trend[1].isCurrent).toBe(true);

    const onSaveRule = vi.fn();
    const onUpdateNotes = vi.fn();
    const { rerender } = render(
      <LuminousLens
        session={BASE_SESSION}
        entries={[
          { id: 'e_notes_1', parent: null, ts: 1, type: 'notes', items: ['不引入新 crate'] },
          { id: 'u1', parent: 'e_notes_1', ts: 2, type: 'user', turn_index: 1, text: 't1' },
          { id: 'a1', parent: 'u1', ts: 3, type: 'assistant', turn_index: 1, text: 'ok' },
          { id: 'e_notes_2', parent: 'a1', ts: 4, type: 'notes', items: ['不引入新 crate', '保持错误码兼容'] },
        ]}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
        rules={[
          {
            id: 'r1',
            name: 'Rust 修改跑 check',
            slot: 'before_stop',
            scope: 'global',
            enabled: true,
            actionKind: 'run',
            description: 'cargo check',
            argv: ['cargo', 'check', '--quiet'],
          },
        ]}
        selectedTurnIndex={2}
        expanded={true}
        activeTab="context"
        onChangeTab={vi.fn()}
        onToggleExpand={vi.fn()}
        onSelectTurn={vi.fn()}
        onClose={vi.fn()}
        onRevealJsonl={vi.fn()}
        onForkCurrent={vi.fn()}
        onJumpToEntry={vi.fn()}
        onSaveRule={onSaveRule}
        onUpdateNotes={onUpdateNotes}
      />,
    );

    expect(screen.getByTestId('fs-context-observatory')).toBeInTheDocument();
    expect(screen.getByTestId('fs-pips')).toBeInTheDocument();
    expect(screen.getByTestId('cross-turn-cache-trend')).toBeInTheDocument();
    // Ultra-quiet: verbose narration + 4-column text scrubber are gone
    expect(screen.queryByTestId('kinetic-caption')).toBeNull();
    expect(screen.queryByTestId('fs-scrubber')).toBeNull();
    // Pure graphic tape carries zero text inside the bar
    expect(screen.getByTestId('cache-tape-strip').textContent).toBe('');

    // Clicking bucket 「规则与记住」 syncs the right inspector to the single 「记住」 view
    fireEvent.click(screen.getByTestId('fs-bucket-rules_and_notes'));
    const inspector = screen.getByTestId('fs-live-inspector');
    expect(inspector).toHaveAttribute('data-view', 'notes');
    expect(inspector).toHaveTextContent('第 1 轮冻结前缀');
    expect(inspector).toHaveTextContent('尾部锚定追加');
    expect(screen.getByTestId('fs-view-notes')).toHaveAttribute('aria-selected', 'true');

    // Strictly one view at a time: JSONL tail is not rendered while 「记住」 is active
    expect(screen.queryByTestId('fs-jsonl-tail')).toBeNull();
    fireEvent.change(screen.getByTestId('fs-note-input'), { target: { value: '保留类型签名' } });
    fireEvent.keyDown(screen.getByTestId('fs-note-input'), { key: 'Enter' });
    expect(onUpdateNotes).toHaveBeenCalledWith(['不引入新 crate', '保持错误码兼容', '保留类型签名']);

    // Manual sub-pill switch is free and flips the indicator to 手动
    fireEvent.click(screen.getByTestId('fs-view-jsonl'));
    expect(inspector).toHaveAttribute('data-view', 'jsonl');
    expect(screen.getByTestId('fs-jsonl-tail')).toBeInTheDocument();
    expect(inspector).toHaveTextContent('手动');

    // Clicking a left bucket re-syncs
    fireEvent.click(screen.getByTestId('fs-bucket-files_and_tools'));
    expect(inspector).toHaveAttribute('data-view', 'files');
    expect(inspector).toHaveTextContent('联动');

    // Switch to Tab 3 Fullscreen 5-slot Kanban and add a static argv rule in after_tool
    rerender(
      <LuminousLens
        session={BASE_SESSION}
        entries={[]}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
        rules={[]}
        selectedTurnIndex={2}
        expanded={true}
        activeTab="rules"
        onChangeTab={vi.fn()}
        onToggleExpand={vi.fn()}
        onSelectTurn={vi.fn()}
        onClose={vi.fn()}
        onRevealJsonl={vi.fn()}
        onForkCurrent={vi.fn()}
        onJumpToEntry={vi.fn()}
        onSaveRule={onSaveRule}
      />,
    );

    expect(screen.getByTestId('fs-rules-kanban')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-slot-before_prompt')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-slot-before_stop')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('kanban-add-rule-before_stop'));
    fireEvent.change(screen.getByTestId('rule-name-input'), { target: { value: '交付前跑 fmt' } });
    fireEvent.click(screen.getByTestId('save-rule-submit'));
    expect(onSaveRule).toHaveBeenCalledWith(expect.objectContaining({ name: '交付前跑 fmt', slot: 'before_stop' }));
  });

  it('extracts relative file paths even when prefixed with read/edit/write tool verbs', () => {
    expect(extractContextFilePath('read src/auth.rs (214L)')).toBe('src/auth.rs');
    expect(extractContextFilePath('edit src\\auth.rs (+42 -18)')).toBe('src\\auth.rs');
    expect(extractContextFilePath('write apps/ui/src/App.tsx')).toBe('apps/ui/src/App.tsx');
    expect(extractContextFilePath('src/auth.rs (214 行 · +1.9k)')).toBe('src/auth.rs');
    expect(extractContextFilePath('cargo check --quiet (exit 0 · 1.2s)')).toBeNull();
    expect(parseContextFileMeta('src/auth.rs (214 行 · +1.9k)', 'src/auth.rs')).toEqual({ meta: '214 行', size: '+1.9k' });
    expect(parseContextFileMeta('tests/auth_test.rs (214 行 · 14ms)', 'tests/auth_test.rs')).toEqual({
      meta: '214 行 · 14ms',
      size: null,
    });
  });

  it('drops unified-diff +++/--- file headers from diff previews', () => {
    const diff = '--- a/src/auth.rs\n+++ b/src/auth.rs\n@@ -1,2 +1,2 @@\n-let a = 1;\n+let a = 2;\n context';
    expect(diffContentLines(diff)).toEqual(['-let a = 1;', '+let a = 2;']);
  });

  it('roves tablist focus with ←/→/Home/End and stops global turn navigation', () => {
    const onPick = vi.fn();
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    render(
      <div role="tablist" aria-label="t" onKeyDown={handleTabListKeyDown}>
        {['a', 'b', 'c'].map((id) => (
          <button key={id} type="button" role="tab" aria-selected={id === 'a'} onClick={() => onPick(id)}>
            {id}
          </button>
        ))}
      </div>,
    );
    const tabs = screen.getAllByRole('tab');
    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[1]);
    expect(onPick).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(tabs[1], { key: 'End' });
    expect(onPick).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(tabs[2], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[0]);
    expect(onWindowKey).not.toHaveBeenCalled();
    window.removeEventListener('keydown', onWindowKey);
  });
});

describe('RememberPrinciplePopover (让 AI 记住 · 原理与实现)', () => {
  it('renders native popover="hint" tooltip semantics with KV Cache principle and Safari fallback marker', () => {
    render(
      <RememberPrinciplePopover
        id="sv-remember-test-tip"
        testId="remember-test-popover"
        popoverRef={null}
        onPointerEnter={vi.fn()}
        onPointerLeave={vi.fn()}
      />,
    );

    const tip = screen.getByTestId('remember-test-popover');
    expect(tip).toHaveAttribute('popover', 'hint');
    expect(tip).toHaveAttribute('role', 'tooltip');
    expect(tip).toHaveAttribute('data-sv-toggletip');
    expect(tip).toHaveTextContent('让 AI 记住 · 原理与实现');
    expect(tip).toHaveTextContent('锚定追加在消息流尾部');
    expect(tip).toHaveTextContent('KV Cache');
    expect(tip.innerHTML).not.toContain('--sv-indigo');
  });
});
