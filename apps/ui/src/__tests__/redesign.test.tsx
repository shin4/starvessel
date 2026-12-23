import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { diffContentLines, extractContextFilePath, splitContextWindow } from '../components/context-ruler';
import { handleTabListKeyDown } from '../components/tablist-keys';
import { LoopKineticStage, deriveKineticLoopModel } from '../components/LoopKineticStage';
import { PortholeDrawer } from '../components/PortholeDrawer';
import { PeerLog } from '../core/peer-log';
import { TurnStream } from '../components/TurnStream';
import { createFixtureClient } from '../core/fixture-client';
import { formatSessionTime, isNearBottom, shouldUnpinAutoFollow } from '../core/stream-reducer';
import type { ContextSnapshot, LoopBeat, Rule, SessionEntry, SessionSummary } from '../core/client';

const BASE_SESSION: SessionSummary = {
  id: 'sess_test',
  title: '重构鉴权刷新',
  workspace: '/Users/me/api-srv',
  model: 'deepseek-flash',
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
      label: '规则与记住',
      tokens: 700,
      detailCount: 3,
      preview: ['让 AI 记住：不引入新 crate', 'cargo check'],
    },
    { key: 'files_and_tools', label: '文件与工具', tokens: 5400, preview: ['read src/auth.rs (214L)'] },
    { key: 'conversation', label: '对话', tokens: 17700, preview: ['2 轮对话'] },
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

describe('Porthole drawer, loop stage, and single context bar', () => {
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
        totalTurns={2}
        isRunning={false}
        pendingConfirm={null}
      />,
    );

    const playBtn = screen.getByTestId('kinetic-play-btn');
    expect(playBtn).not.toHaveAttribute('aria-pressed');
    expect(playBtn).toHaveTextContent('演示');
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
    expect(screen.getByTestId('ctx-bucket-files_and_tools')).toHaveAttribute('data-focused', 'true');

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(screen.getByTestId('loop-kinetic-stage')).toHaveAttribute('data-active-beat', '4');

    // Settles cleanly after beat 4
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

  it('shows two tabs (Inspect | Rules) by default, reveals Branches only when forked, and keeps rules in plain language', () => {
    const onRevealPath = vi.fn();
    const onSaveRule = vi.fn();
    const linearEntries: SessionEntry[] = [
      { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: 't1' },
      { id: 'a1', parent: 'u1', ts: 2, type: 'assistant', turn_index: 1, text: 'ok' },
      { id: 'n2', parent: 'a1', ts: 3, type: 'notes', items: ['保留类型签名'] },
    ];

    const { rerender } = render(
      <PortholeDrawer
        session={BASE_SESSION}
        entries={linearEntries}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
        rules={[
          {
            id: 'r1',
            name: '改配置前先问我',
            slot: 'before_tool',
            scope: 'global',
            enabled: true,
            actionKind: 'ask',
            description: '停下来问我',
          },
        ]}
        selectedTurnIndex={1}
        activeTab="inspect"
        onChangeTab={vi.fn()}
        onClose={vi.fn()}
        onRevealJsonl={vi.fn()}
        onRevealPath={onRevealPath}
        onForkCurrent={vi.fn()}
        onJumpToEntry={vi.fn()}
        onSaveRule={onSaveRule}
      />,
    );

    // Default two tabs only: Branches hidden when no fork exists
    expect(screen.getByTestId('porthole-tab-inspect')).toBeInTheDocument();
    expect(screen.getByTestId('porthole-tab-rules')).toBeInTheDocument();
    expect(screen.queryByTestId('porthole-tab-branches')).toBeNull();

    // Single unified tape carries zero text inside
    expect(screen.getByTestId('cache-tape-strip').textContent).toBe('');
    expect(screen.getByTestId('porthole-cache-chip')).toHaveTextContent('78% 缓存');
    expect(screen.getByTestId('tape-cached-seg')).toBeInTheDocument();
    expect(screen.getByTestId('tape-new-seg')).toBeInTheDocument();

    // Mid-session note explanation appears quietly inside the expanded Rules & notes bucket
    fireEvent.click(screen.getByTestId('ctx-bucket-rules_and_notes'));
    expect(screen.getByTestId('ctx-bucket-detail-rules_and_notes')).toHaveTextContent('追加在末尾，不重算前文缓存');

    // Files & tools bucket drill-down supports one-click file reveal
    fireEvent.click(screen.getByTestId('ctx-bucket-files_and_tools'));
    fireEvent.click(screen.getByRole('button', { name: '在文件管理器定位 src/auth.rs' }));
    expect(onRevealPath).toHaveBeenCalledWith('src/auth.rs');

    // Switching to Rules tab shows plain-language labels with zero internal snake_case enum leaks
    rerender(
      <PortholeDrawer
        session={BASE_SESSION}
        entries={[
          ...linearEntries,
          { id: 'u2', parent: 'u1', ts: 4, type: 'user', turn_index: 2, text: '换个思路', branch_label: '分支 B' },
        ]}
        beat={BASE_BEAT}
        context={WORKSPACE_CONTEXT}
        rules={[
          {
            id: 'r1',
            name: '改配置前先问我',
            slot: 'before_tool',
            scope: 'global',
            enabled: true,
            actionKind: 'ask',
            description: '停下来问我',
          },
        ]}
        selectedTurnIndex={1}
        activeTab="rules"
        onChangeTab={vi.fn()}
        onClose={vi.fn()}
        onRevealJsonl={vi.fn()}
        onForkCurrent={vi.fn()}
        onJumpToEntry={vi.fn()}
        onSaveRule={onSaveRule}
      />,
    );

    // Branches tab now appears on demand because a fork exists
    expect(screen.getByTestId('porthole-tab-branches')).toHaveTextContent('分支 · 2');
    const panel = screen.getByTestId('porthole-panel');
    expect(panel).toHaveTextContent('先问我');
    expect(panel).not.toHaveTextContent('before_tool');
    expect(panel).not.toHaveTextContent('add_context');
  });

  it('splits context window honestly and extracts file paths / diff body lines', () => {
    const shares = splitContextWindow(WORKSPACE_CONTEXT);
    expect(shares.usedPct).toBe(19);
    expect(shares.cachePct).toBe(78);
    expect(shares.cachedTokens).toBe(19188);
    expect(shares.freshTokens).toBe(5412);
    expect(shares.cachedLimitPct).toBeGreaterThan(14);
    expect(shares.freshLimitPct).toBeGreaterThan(4);

    expect(extractContextFilePath('read src/auth.rs (214L)')).toBe('src/auth.rs');
    expect(extractContextFilePath('edit src\\auth.rs (+42 -18)')).toBe('src\\auth.rs');
    expect(extractContextFilePath('cargo check --quiet (exit 0 · 1.2s)')).toBeNull();

    const diff = '--- a/src/auth.rs\n+++ b/src/auth.rs\n@@ -1,2 +1,2 @@\n-let a = 1;\n+let a = 2;\n context';
    expect(diffContentLines(diff)).toEqual(['-let a = 1;', '+let a = 2;']);
  });

  it('folds settled routine steps into one quiet disclosure line while keeping changes and failures expanded', () => {
    const client = createFixtureClient();
    const entries: SessionEntry[] = [
      { id: 'u1', parent: null, ts: 1, type: 'user', turn_index: 1, text: '重构鉴权' },
      {
        id: 'a1',
        parent: 'u1',
        ts: 2,
        type: 'assistant',
        turn_index: 1,
        thought: { summary: '先读锁实现再改成单飞' },
        text: '已完成重构。',
        hook_applied: [
          {
            ruleId: 'ask-cfg',
            ruleName: '改配置前先问我',
            slot: 'before_tool',
            kind: 'hint',
            summary: '改配置前先问我（本轮未触及配置文件）',
          },
        ],
        changes: [{ path: 'src/auth.rs', added: 10, removed: 2, source: 'starvessel' }],
      },
    ];

    render(
      <TurnStream
        sessionId="sess_test"
        entries={entries}
        sessionJsonlPath="~/.starvessel/sessions/test.jsonl"
        streamingEntryId={null}
        isRunning={false}
        selectedTurnIndex={1}
        lastUndoReport={null}
        onDismissUndoReport={vi.fn()}
        onSelectTurn={vi.fn()}
        onForkFromEntry={vi.fn()}
        onUndoTurn={vi.fn()}
        onSaveSteerAsRule={vi.fn()}
        onOpenDiff={vi.fn()}
        onUpdateNotes={vi.fn()}
        onPeerAction={vi.fn()}
        client={client}
        onNotify={vi.fn()}
      />,
    );

    // Routine process collapsed by default; answer and file change card are immediately visible
    const toggle = screen.getByTestId('process-summary-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('思考 · 1 条规则提醒');
    expect(screen.queryByText('先读锁实现再改成单飞')).toBeNull();
    expect(screen.getByTestId('starvessel-change-card')).toHaveTextContent('src/auth.rs');

    // Expanding reveals thought & deduplicated plain-language hook row (no `before_tool` leak)
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('先读锁实现再改成单飞')).toBeInTheDocument();
    const hookRow = screen.getByTestId('hook-applied-row');
    expect(hookRow).toHaveTextContent('调工具前');
    expect(hookRow).not.toHaveTextContent('before_tool');
    expect(hookRow.textContent).not.toContain('改配置前先问我　改配置前先问我');
  });

  it('roves tablist focus with ←/→/Home/End and stops propagation', () => {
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

it('recovers canceled text manually and appends peer fragments once across resubscription', () => {
  const client = createFixtureClient();
  const recover = vi.fn();
  const log = new PeerLog();
  log.snapshot('p', ['起']);
  const entries: SessionEntry[] = [
    { id: 'u', parent: null, ts: 1, type: 'user', text: '检查' },
    { id: 'm', parent: 'u', ts: 2, type: 'meta', queued_kind: 'follow_up', interrupted: false, text: '下次再做' },
    { id: 'f', parent: 'u', ts: 3, type: 'feedback', text: '工具格式有误' },
    { id: 'p', parent: 'f', ts: 4, type: 'assistant', peer_track: {
      trackId: 'p', peerId: 'test', peerName: 'Test', status: 'running', logs: [],
      filesTouched: 0, filesPlanned: 0, elapsedSecs: 1, progressText: '检查中',
      handoffDir: '.', handoffSummary: '检查', usage: { kind: 'unknown' },
    } },
  ];
  render(
    <TurnStream
      sessionId="sess_test"
      entries={entries}
      onRecoverInput={recover}
      peerLog={log}
      sessionJsonlPath="~/.starvessel/sessions/test.jsonl"
      streamingEntryId={null}
      isRunning={false}
      selectedTurnIndex={1}
      lastUndoReport={null}
      onDismissUndoReport={vi.fn()}
      onSelectTurn={vi.fn()}
      onForkFromEntry={vi.fn()}
      onUndoTurn={vi.fn()}
      onSaveSteerAsRule={vi.fn()}
      onOpenDiff={vi.fn()}
      onUpdateNotes={vi.fn()}
      onPeerAction={vi.fn()}
      client={client}
      onNotify={vi.fn()}
    />,
  );
  expect(screen.getByText('已取消')).toBeVisible();
  expect(screen.getByText('工具格式有误')).toBeVisible();
  expect(recover).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('放回输入框'));
  expect(recover).toHaveBeenCalledWith('下次再做');
  fireEvent.click(screen.getByText('展开'));
  log.append('p', 1, '中');
  log.snapshot('p', ['起', '中', '止']);
  log.append('p', 2, '止');
  log.append('other', 3, '串线');
  expect(screen.getByTestId('peer-subtrack-card').querySelector('ul')?.textContent).toBe('起中止');
});
