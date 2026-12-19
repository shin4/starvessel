import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LuminousLens, deriveLoopPipeline } from '../components/LuminousLens';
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
  turnIndex: 1,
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
    { key: 'rules_and_notes', label: '我的常驻与规则', tokens: 700, detailCount: 2, preview: ['不引入新 crate', 'cargo check'] },
    { key: 'files_and_tools', label: '读过的文件与工具', tokens: 5400, preview: ['src/auth.rs (214 行)'] },
    { key: 'conversation', label: '对话与执行记录', tokens: 17700, preview: ['2 轮对话'] },
  ],
  turnDeltas: [{ label: '读了 src/auth.rs', tokensDelta: 1900 }],
};

describe('Redesign #1: Scroll pin & session timestamp helpers', () => {
  it('computes isNearBottom within threshold and handles non-overflowing containers', () => {
    expect(isNearBottom(0, 500, 400)).toBe(true);
    expect(isNearBottom(452, 500, 1000, 48)).toBe(true);
    expect(isNearBottom(451, 500, 1000, 48)).toBe(false);
    expect(isNearBottom(0, 500, 1200, 48)).toBe(false);
  });

  it('prevents false unpin when streaming expands scrollHeight >48px before queued scroll fires', () => {
    // Queued async scroll event after ResizeObserver scrolled to 620, while a tall table grew scrollHeight to 1300
    expect(
      shouldUnpinAutoFollow({
        scrollTop: 620,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('keep');

    // Downward scroll that has not yet reached bottom also keeps current state
    expect(
      shouldUnpinAutoFollow({
        scrollTop: 660,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('keep');

    // Genuine upward user scroll intent unpins immediately
    expect(
      shouldUnpinAutoFollow({
        scrollTop: 580,
        prevScrollTop: 620,
        clientHeight: 500,
        scrollHeight: 1300,
        isProgrammaticScroll: false,
      }),
    ).toBe('unpin');

    // Reaching bottom re-pins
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

describe('Redesign #3: LuminousLens 4-step pipeline & smart cache chip', () => {
  it('derives pure-chat streaming pipeline with muted step 3 and active step 4', () => {
    const entries: SessionEntry[] = [
      { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: '缓存是什么' },
      {
        id: 'a1',
        parent: 'u1',
        ts: 2,
        type: 'assistant',
        turn_index: 1,
        thought: { summary: '整理概念与层级表' },
        text: '缓存就是把高频数据放到更近的空间…',
      },
    ];
    const steps = deriveLoopPipeline({
      beat: { turnIndex: 1, stepIndex: 4, stage: 'next', state: 'acting', headline: '生成中' },
      context: { ...WORKSPACE_CONTEXT, totalTokens: 722, cacheHitRatio: 0, turnDeltas: [{ label: '回复', tokensDelta: 464 }] },
      entries,
      selectedTurnIndex: 1,
      workspace: null,
      rules: [],
      isRunning: true,
      pendingConfirm: null,
    });

    expect(steps[0].status).toBe('done');
    expect(steps[1].status).toBe('done');
    expect(steps[2].status).toBe('muted');
    expect(steps[2].desc).toContain('纯对话模式');
    expect(steps[2].metric).toBe('0');
    expect(steps[3].status).toBe('active');
    expect(steps[3].desc).toBe('实时流式输出中…');
  });

  it('derives completed workspace tool turn pipeline with amber gear step 3 and undoable reply step 4', () => {
    const entries: SessionEntry[] = [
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
    const steps = deriveLoopPipeline({
      beat: BASE_BEAT,
      context: WORKSPACE_CONTEXT,
      entries,
      selectedTurnIndex: 1,
      workspace: '/Users/me/api-srv',
      rules,
      isRunning: false,
      pendingConfirm: null,
    });

    expect(steps[2].status).toBe('tool');
    expect(steps[2].desc).toContain('src/auth.rs');
    expect(steps[2].desc).toContain('cargo check');
    expect(steps[3].status).toBe('done');
    expect(steps[3].desc).toContain('一键撤回');
  });

  it('renders smart cache chip ("首轮建缓存" at 0% vs "缓存复用 78%" when > 0%) and expands collapsed borderless rows on click', () => {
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

    // Zero cache hit MUST display calm "首轮建缓存", NEVER "已复用 0%" or "更快更省"
    const cacheChip = screen.getByTestId('lens-cache-chip');
    expect(cacheChip.textContent).toBe('首轮建缓存');
    expect(screen.queryByText(/已复用 0%/)).toBeNull();
    expect(screen.queryByText(/更快更省/)).toBeNull();

    // All 4 context rows start collapsed by default
    expect(screen.queryByTestId('ctx-bucket-detail-conversation')).toBeNull();

    // Clicking a non-empty row expands its details inline
    fireEvent.click(screen.getByTestId('ctx-bucket-conversation'));
    expect(screen.getByTestId('ctx-bucket-detail-conversation')).toHaveTextContent('2 轮对话');

    // Rerender with positive cache hit ratio -> green "缓存复用 78%"
    rerender(
      <LuminousLens
        session={BASE_SESSION}
        entries={[]}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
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
    expect(screen.getByTestId('lens-cache-chip').textContent).toContain('缓存复用 78%');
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
