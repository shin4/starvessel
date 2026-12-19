import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LoopKineticStage, deriveKineticLoopModel } from '../components/LoopKineticStage';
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
    expect(pureChatModel.nodes[2].centerBig).toBe('DIRECT');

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
    expect(toolModel.nodes[2].centerBig).toBe('2 TOOLS');
    expect(toolModel.nodes[2].caption).toContain('src/auth.rs');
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
    expect(playBtn).toHaveTextContent('演示本轮');

    // Start 4-beat playback
    fireEvent.click(playBtn);
    expect(playBtn).toHaveTextContent('停止演示');
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '1');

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

    // Settles cleanly after beat 4 (zero infinite looping)
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(playBtn).toHaveTextContent('演示本轮');
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', 'settled');

    // Clicking node 03 freezes inspection and highlights 03 文件与工具
    fireEvent.click(screen.getByTestId('loop-node-tools'));
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '3');
    expect(screen.getByTestId('ctx-bucket-files_and_tools')).toHaveAttribute('data-focused', 'true');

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
    expect(screen.getByTestId('lens-cache-chip')).toHaveTextContent('78% 命中缓存');
    expect(screen.getByTestId('tape-cached-seg')).toBeInTheDocument();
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
